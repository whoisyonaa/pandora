import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
import { request } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { openStore, validSnapshot } from "../store.mjs";
import { createServer } from "../http.mjs";

const cli = fileURLToPath(new URL("../server.mjs", import.meta.url));
function removeTestDirectory(dir) {
  const actual = realpathSync(dir);
  assert.equal(dirname(actual), realpathSync(tmpdir()));
  assert.match(basename(actual), /^pandora-(?:loopback|storage)-[0-9a-zA-Z]+$/);
  rmSync(actual, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
}
const b64 = (n) => randomBytes(n).toString("base64");
// Protocol fixtures only. Real encryption and decryption are exercised by the client E2E.
const snapshot = () => JSON.stringify({
  format: "pandora-vault", version: 2, kind: "sync",
  kdf: { alg: "argon2id", m: 65536, t: 3, p: 1, salt: b64(16) }, keyId: b64(9),
  wrappedKey: { iv: b64(12), ct: b64(48) }, wrapAt: new Date().toISOString(),
  payload: { iv: b64(12), ct: b64(64) }, updatedAt: new Date().toISOString(), deviceId: "synthetic-device",
});

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "pandora-loopback-"));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args, "--data", dir], { encoding: "utf8", windowsHide: true, stdio: ["ignore","pipe","pipe"] }).trim();
  run("init");
  const token = run("issue");
  const second = run("issue");
  const logs = [];
  let proc;
  let base;
  const stop = async () => {
    if (!proc || proc.exitCode !== null || proc.signalCode) return;
    const done = once(proc, "exit");
    proc.kill("SIGTERM");
    await done;
  };
  t.after(async () => { await stop(); removeTestDirectory(dir); });
  const start = async () => {
    proc = spawn(process.execPath, [cli, "serve", "--data", dir, "--port", "0", "--keep", "3"], { stdio: ["ignore", "pipe", "pipe"] });
    proc.stdout.on("data", (chunk) => logs.push(chunk.toString()));
    proc.stderr.on("data", (chunk) => logs.push(chunk.toString()));
    const [first] = await once(proc.stdout, "data", { signal: AbortSignal.timeout(8000) });
    const { host, port, event } = JSON.parse(first.toString().trim());
    assert.equal(event, "listening");
    assert.equal(host, "127.0.0.1");
    base = "http://" + host + ":" + port;
  };
  await start();
  const auth = (value = token) => ({ Authorization: "Bearer " + value });
  const put = (body, tag, value) => fetch(base + "/v1/vault", {
    method: "PUT", body, headers: { ...auth(value), "Content-Type": "application/octet-stream",
      ...(tag === undefined ? {} : tag === null ? { "If-None-Match": "*" } : { "If-Match": tag }) },
  });
  const get = (value) => fetch(base + "/v1/vault", { headers: auth(value) });
  return { run, dir, token, second, logs, stop, start, put, get, base, auth };
}

test("CLI, health, conditional writes, simultaneous clients, revocation and restart", async (t) => {
  const f = await fixture(t);
  const first = snapshot();
  assert.deepEqual(await fetch(f.base + "/healthz").then((r) => r.json()), { status: "ok", protocol: 1 });
  assert.equal((await f.get()).status, 404);
  assert.equal((await f.put(first)).status, 428);
  const created = await f.put(first, null);
  const tag = created.headers.get("etag");
  assert.equal(created.status, 201);
  assert.ok(tag);
  assert.equal(created.headers.get("x-pandora-revision"), "1");
  const one = snapshot(), two = snapshot();
  const [r1, r2] = await Promise.all([f.put(one, tag), f.put(two, tag, f.second)]);
  assert.deepEqual([r1.status, r2.status].sort(), [204, 412]);
  const winner = r1.status === 204 ? one : two;
  assert.equal(await (await f.get(f.second)).text(), winner);
  assert.equal((await f.put(first, null)).status, 412);
  const devices = JSON.parse(f.run("devices"));
  assert.equal(devices.length, 2);
  f.run("revoke", "--id", f.second.slice(5, 21));
  assert.equal((await f.get(f.second)).status, 401);
  await f.stop();
  await f.start();
  assert.equal(await (await f.get()).text(), winner);
  assert.equal((await f.get(f.second)).status, 401);
  assert.equal(f.logs.some((row) => [first, winner, f.token, f.second].some((item) => row.includes(item))), false);
  assert.equal(readFileSync(join(f.dir, "vault.sqlite3")).includes(f.token), false);
});

test("an interrupted PUT cannot publish a partial snapshot", async (t) => {
  const f = await fixture(t);
  const initial = snapshot();
  const created = await f.put(initial, null);
  const next = snapshot();
  const req = request(f.base + "/v1/vault", { method: "PUT", headers: {
    ...f.auth(), "If-Match": created.headers.get("etag"), "Content-Type": "application/octet-stream",
    "Content-Length": Buffer.byteLength(next),
  } });
  req.on("error", () => {});
  await new Promise((resolve) => req.write(next.slice(0, 160), resolve));
  await wait(25);
  req.destroy();
  await wait(35);
  const unchanged = await f.get();
  assert.equal(unchanged.headers.get("etag"), created.headers.get("etag"));
  assert.equal(await unchanged.text(), initial);
  assert.equal((await f.put(next, created.headers.get("etag"))).status, 204);
});

test("retention rotates only generated backups, not user files", async (t) => {
  const f = await fixture(t);
  let tag = null;
  const docs = [];
  for (let i = 0; i < 5; i++) {
    const body = snapshot();
    docs.push(body);
    const res = await f.put(body, tag);
    assert.ok(res.ok);
    tag = res.headers.get("etag");
  }
  assert.deepEqual(JSON.parse(f.run("revisions")).map((v) => v.revision), [5, 4, 3]);
  const target = join(f.dir, "backups");
  const archive = JSON.parse(f.run("backup", "--revision", "3", "--retain", "2"));
  assert.equal(readFileSync(join(target, archive.name), "utf8"), docs[2]);
  writeFileSync(join(target, "manual.pdv"), "unrelated");
  f.run("backup", "--retain", "2");
  const latest = JSON.parse(f.run("backup", "--retain", "2"));
  assert.equal(readFileSync(join(target, latest.name), "utf8"), docs[4]);
  assert.equal(readdirSync(target).length, 3);
  assert.equal(readFileSync(join(target, "manual.pdv"), "utf8"), "unrelated");
});

test("server boundary accepts only the public sync envelope and requires TLS off loopback", (t) => {
  const sync = JSON.parse(snapshot());
  const valid = (x) => validSnapshot(Buffer.from(JSON.stringify(x)));
  assert.ok(valid(sync));
  assert.equal(valid({ ...sync, kind: "local" }), false);
  assert.equal(valid({ ...sync, local: {} }), false);
  assert.equal(valid({ ...sync, payload: {} }), false);
  const dir = mkdtempSync(join(tmpdir(), "pandora-storage-"));
  const store = openStore(dir, { create: true });
  t.after(() => { store.close(); removeTestDirectory(dir); });
  assert.throws(() => createServer(store, { host: "192.0.2.1" }), /tls_required/);
});

test("backup retention is scoped to its own vault and never removes a modified copy", async t => {
  const first = await fixture(t);
  const second = await fixture(t);
  const shared = join(first.dir, "shared");
  const bodyA = snapshot(), bodyB = snapshot();
  assert.equal((await first.put(bodyA, null)).status, 201);
  assert.equal((await second.put(bodyB, null)).status, 201);
  const save = (f) => JSON.parse(f.run("backup", "--out", shared, "--retain", "1")).name;
  const one = save(first);
  const two = save(second);
  assert.equal(readFileSync(join(shared, one), "utf8"), bodyA);
  assert.equal(readFileSync(join(shared, two), "utf8"), bodyB);
  await first.stop();
  await first.start();
  const three = save(first);
  assert.deepEqual(readdirSync(shared).sort(), [two, three].sort());
  writeFileSync(join(shared, three), "user-moved-file");
  const four = save(first);
  assert.deepEqual(readdirSync(shared).sort(), [two, three, four].sort());
  assert.equal(readFileSync(join(shared, three), "utf8"), "user-moved-file");
  assert.equal(readFileSync(join(shared, four), "utf8"), bodyA);
});

test("a changed copy never counts against the requested number of healthy backups", async t => {
  const f = await fixture(t);
  const one = snapshot(), two = snapshot(), three = snapshot(), four = snapshot();
  const target = join(f.dir, "backups");
  let tag = null;
  async function next(body) {
    const result = await f.put(body, tag);
    assert.ok(result.ok);
    tag = result.headers.get("etag");
    return JSON.parse(f.run("backup", "--retain", "2")).name;
  }
  const first = await next(one);
  const changed = await next(two);
  writeFileSync(join(target, changed), "non-archive preserved for review");
  const third = await next(three);
  assert.deepEqual(readdirSync(target).sort(), [first, changed, third].sort());
  assert.equal(readFileSync(join(target, first), "utf8"), one);
  const latest = await next(four);
  assert.deepEqual(readdirSync(target).sort(), [changed, third, latest].sort());
  assert.equal(readFileSync(join(target, changed), "utf8"), "non-archive preserved for review");
  assert.equal(readFileSync(join(target, third), "utf8"), three);
  assert.equal(readFileSync(join(target, latest), "utf8"), four);
});

test("offline doctor verifies every retained encrypted revision and reports no payloads", async t => {
  const f = await fixture(t);
  assert.deepEqual(JSON.parse(f.run("verify")), { event: "verified", checked: 0, latest: null, oldest: null });
  let tag = null;
  const documents = [];
  for (let i = 0; i < 6; i++) {
    documents.push(snapshot());
    const r = await f.put(documents.at(-1), tag);
    assert.ok(r.ok);
    tag = r.headers.get("etag");
  }
  const summary = f.run("verify");
  assert.deepEqual(JSON.parse(summary), { event: "verified", checked: 3, latest: 6, oldest: 4 });
  assert.ok(!summary.includes(f.token));
  assert.ok(!documents.some(d => summary.includes(d)));
  await f.stop();
  const store = openStore(f.dir);
  try { assert.deepEqual(store.verify(), { checked: 3, latest: 6, oldest: 4 }); }
  finally { store.close(); }
});

test("client never receives an incomplete snapshot after a simulated media failure", async t => {
  const f = await fixture(t);
  const one = snapshot();
  const created = await f.put(one, null);
  assert.equal(created.status, 201);
  const tag = created.headers.get("etag");
  assert.equal((await f.put(snapshot(), tag)).status, 204);
  await f.stop();
  const disk = new DatabaseSync(join(f.dir, "vault.sqlite3"));
  try { disk.prepare("UPDATE snapshots SET body=? WHERE revision=2").run(Buffer.from("incomplete-copy")); }
  finally { disk.close(); }
  const store = openStore(f.dir);
  try {
    assert.throws(() => store.verify(), /copy_invalid/);
    assert.equal(Buffer.from(store.read(1).body).toString(), one);
    assert.throws(() => store.read(), /copy_invalid/);
    assert.deepEqual(store.history().map(row => row.revision), [2, 1]);
  } finally { store.close(); }
  await f.start();
  const response = await f.get();
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "service_unavailable" });
  assert.deepEqual(JSON.parse(f.run("revisions")).map(row => row.revision), [2, 1]);
  const archive = JSON.parse(f.run("backup", "--revision", "1"));
  assert.equal(readFileSync(join(f.dir, "backups", archive.name), "utf8"), one);
});

test("store refuses empty documents even when called directly and preserves the last valid row", t => {
  const dir = mkdtempSync(join(tmpdir(), "pandora-storage-"));
  const store = openStore(dir, { create: true });
  t.after(() => { store.close(); removeTestDirectory(dir); });
  const auth = "Bearer " + store.issue();
  const first = snapshot();
  const r = store.put(Buffer.from(first), null, auth);
  assert.equal(r.status, 201);
  assert.equal(store.put(Buffer.alloc(0), r.etag, auth).status, 422);
  assert.equal(Buffer.from(store.read().body).toString(), first);
});

test("two independent worker processes sharing local storage serialize edits and verify rotation", async t => {
  const f = await fixture(t);
  const other = spawn(process.execPath, [cli, "serve", "--data", f.dir, "--port", "0", "--keep", "3"],
    { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const log = [];
  other.stdout.on("data", (chunk) => log.push(chunk.toString()));
  other.stderr.on("data", (chunk) => log.push(chunk.toString()));
  try {
    const [first] = await once(other.stdout, "data", { signal: AbortSignal.timeout(8000) });
    const { host, port } = JSON.parse(first.toString());
    assert.equal(host, "127.0.0.1");
    const endpoint = "http://" + host + ":" + port + "/v1/vault";
    let tag = null;
    const history = [];
    for (let round = 0; round < 12; round++) {
      const a = snapshot(), b = snapshot();
      const [one, two] = await Promise.all([f.put(a, tag), fetch(endpoint, {
        method: "PUT", body: b, headers: { ...f.auth(f.second), "Content-Type": "application/octet-stream",
          ...(tag ? { "If-Match": tag } : { "If-None-Match": "*" }) },
      })]);
      assert.deepEqual([one.status, two.status].sort(), [round ? 204 : 201, 412]);
      const winner = one.ok ? one : two;
      history.push(one.ok ? a : b);
      assert.equal(Number(winner.headers.get("x-pandora-revision")), round + 1);
      tag = winner.headers.get("etag");
      for (const response of await Promise.all([f.get(), fetch(endpoint, { headers: f.auth(f.second) })])) {
        assert.equal(response.headers.get("etag"), tag);
        assert.equal(await response.text(), history.at(-1));
      }
    }
    const unchanged = await fetch(endpoint, { headers: { ...f.auth(), "If-None-Match": tag } });
    assert.equal(unchanged.status, 304);
    assert.equal(await unchanged.text(), "");
    assert.deepEqual(JSON.parse(f.run("verify")), { event: "verified", oldest: 10, latest: 12, checked: 3 });
    const archive = JSON.parse(f.run("backup", "--revision", "10"));
    assert.equal(readFileSync(join(f.dir, "backups", archive.name), "utf8"), history[9]);
    assert.equal(log.some((row) => [f.token, f.second, ...history].some((item) => row.includes(item))), false);
  } finally {
    if (other.exitCode === null && !other.signalCode) {
      const closed = once(other, "exit");
      other.kill();
      await closed;
    }
  }
});

test("a missing latest row never rolls back the head; an older healthy revision remains exportable", async t => {
  const f = await fixture(t);
  const one = snapshot();
  const created = await f.put(one, null);
  assert.equal(created.status, 201);
  assert.equal((await f.put(snapshot(), created.headers.get("etag"))).status, 204);
  await f.stop();
  // Isolated disk-fault fixture: simulate a lost newest row in our temporary
  // database. The AUTOINCREMENT high-water mark still records revision 2.
  const db = new DatabaseSync(join(f.dir, "vault.sqlite3"));
  try { db.exec("DELETE FROM snapshots WHERE revision = 2"); }
  finally { db.close(); }
  const store = openStore(f.dir);
  try {
    assert.throws(() => store.verify(), /copy_invalid/);
    assert.throws(() => store.read(), /copy_invalid/);
    assert.throws(() => store.health(), /copy_invalid/);
    assert.equal(Buffer.from(store.read(1).body).toString("utf8"), one);
  } finally { store.close(); }
  await f.start();
  assert.equal((await f.get()).status, 503);
  assert.equal((await f.put(snapshot(), created.headers.get("etag"))).status, 503);
  assert.deepEqual(JSON.parse(f.run("revisions")).map((row) => row.revision), [1]);
  const archive = JSON.parse(f.run("backup", "--revision", "1"));
  assert.equal(readFileSync(join(f.dir, "backups", archive.name), "utf8"), one);
});

test("a partial upload whose token was revoked before commit leaves the previous copy in place", async t => {
  const f = await fixture(t);
  const first = snapshot();
  const created = await f.put(first, null);
  const next = snapshot();
  const req = request(f.base + "/v1/vault", { method: "PUT", headers: {
    ...f.auth(f.second), "If-Match": created.headers.get("etag"), "Content-Type": "application/octet-stream",
    "Content-Length": Buffer.byteLength(next),
  } });
  const pending = once(req, "response", { signal: AbortSignal.timeout(10_000) });
  await new Promise((resolve, reject) => req.write(next.slice(0, 160), error => error ? reject(error) : resolve()));
  await wait(25);
  f.run("revoke", "--id", f.second.slice(5, 21));
  req.end(next.slice(160));
  const [response] = await pending;
  response.resume();
  assert.equal(response.statusCode, 401);
  const unchanged = await f.get();
  assert.equal(await unchanged.text(), first);
  assert.equal(unchanged.headers.get("etag"), created.headers.get("etag"));
});

test("an unrecognised command option does not silently modify the current database", async t => {
  const f = await fixture(t);
  const before = f.run("devices");
  for (const args of [["issue", "--revision", "1"], ["issue", "--data", f.dir], ["serve", "--id", "none", "--port", "foo"]]) {
    assert.throws(() => f.run(...args), (e) => e.status !== 0 && e.stderr.includes("invalid_option"));
  }
  assert.equal(f.run("devices"), before);
});

test("init, issue and verify never modify an unrelated database even when its filename matches", t => {
  const dir = mkdtempSync(join(tmpdir(), "pandora-storage-"));
  t.after(() => removeTestDirectory(dir));
  const path = join(dir, "vault.sqlite3");
  const other = new DatabaseSync(path);
  try { other.exec("CREATE TABLE inventory (name TEXT); INSERT INTO inventory VALUES ('fixture');"); }
  finally { other.close(); }
  const original = readFileSync(path);
  for (const cmd of ["init", "issue", "verify"]) {
    assert.throws(() => execFileSync(process.execPath, [cli, cmd, "--data", dir], {
      encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    }), e => e.status === 1 && JSON.parse(e.stderr).error === "wrong_database");
    assert.deepEqual(readdirSync(dir), ["vault.sqlite3"]);
    assert.deepEqual(readFileSync(path), original);
  }
});

test("a pre-release database remains readable and repeated init does not rotate identities", async t => {
  const f = await fixture(t);
  const body = snapshot();
  assert.equal((await f.put(body, null)).status, 201);
  await f.stop();
  const db = new DatabaseSync(join(f.dir, "vault.sqlite3"));
  try { db.exec("PRAGMA application_id=0; PRAGMA user_version=0;"); }
  finally { db.close(); }
  assert.equal(JSON.parse(f.run("verify")).checked, 1);
  f.run("backup");
  const devices = f.run("devices"), history = f.run("revisions");
  f.run("init");
  f.run("init");
  assert.equal(f.run("devices"), devices);
  assert.equal(f.run("revisions"), history);
  await f.start();
  assert.equal(await (await f.get()).text(), body);
});

test("chunked and fixed-length clients preserve multi-block envelopes exactly", async t => {
  const f = await fixture(t);
  const doc = JSON.parse(snapshot());
  doc.payload.ct = b64(1024 * 1024 + 1);
  const bytes = Buffer.from(JSON.stringify(doc));
  const write = request(f.base + "/v1/vault", { method: "PUT", headers: {
    ...f.auth(), "Content-Type": "application/octet-stream", "If-None-Match": "*", "Transfer-Encoding": "chunked",
  }});
  const response = once(write, "response", { signal: AbortSignal.timeout(12_000) });
  for (let i = 0; i < bytes.length; i += 32771) write.write(bytes.subarray(i, i + 32771));
  write.end();
  const [res] = await response;
  res.resume();
  assert.equal(res.statusCode, 201);
  const first = await f.get();
  assert(Buffer.from(await first.arrayBuffer()).equals(bytes));
  doc.payload.ct = b64(1024 * 1024 + 2);
  const next = JSON.stringify(doc);
  assert.equal((await f.put(next, first.headers.get("etag"))).status, 204);
  assert.equal(await (await f.get()).text(), next);
  assert.equal(JSON.parse(f.run("verify")).checked, 2);
});

test("all canonical Base64 tail lengths survive validation without a full decoded copy", () => {
  const doc = JSON.parse(snapshot());
  const valid = (ct) => validSnapshot(Buffer.from(JSON.stringify({ ...doc, payload: { ...doc.payload, ct } })));
  for (const length of [16, 17, 18, 65535, 65536, 65537]) assert(valid(b64(length)));
  const sixteen = Buffer.alloc(16).toString("base64");
  for (const invalid of [sixteen.slice(0, -3) + "B==", sixteen.slice(0, -4) + "=AAA", sixteen + "AAAA", "A".repeat(23)]) {
    assert.equal(valid(invalid), false);
  }
});
