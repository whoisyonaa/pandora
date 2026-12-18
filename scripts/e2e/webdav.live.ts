import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { once } from "node:events";
import { encryptVault } from "../../src/core/__tests__/legacyReference";
import { inspectConnection, runSync, type SyncInput, type SyncOutcome } from "../../src/app/sync";
import { VaultKey, wrapVaultKey } from "../../src/core/crypto";
import { blankEntry, emptyDoc, saveEntry } from "../../src/core/vault";
import { memoryPlatform } from "../../src/test/memoryPlatform";
import { loopbackTLS } from "./loopback";

const tls = loopbackTLS();
const username = "synthetic";
const password = "fixture-é-local-only";
const master = "Fixture Only • WebDAV cucumber 84926";
const auth = "Basic " + Buffer.from(username + ":" + password).toString("base64");
const remotePath = "Архив теста/test vault.pdv";
const path = "/dav/" + remotePath.split("/").map(encodeURIComponent).join("/");
const legacyRemotePath = "old vault.pandora";
const legacyPath = "/dav/" + encodeURIComponent(legacyRemotePath);
const oldMaster = "Previous fixture • 0485";
let legacy: string | null = null;
let legacyReads = 0;
const oldFile = async (title = "Legacy family") => JSON.stringify(await encryptVault({
  version: 1, folders: [], entries: [{ id: "old-one", title, username: "qa", password: "  preserve me  " }], settings: { sync: {} },
}, oldMaster));
let port = 0;
let remote: string | null = null;
let revision = 0;
let omitEtag = false;
let loseAcknowledgement = false;
let stale = 0;
let writes = 0;
const keys = new Set<VaultKey>();
const problems: string[] = [];
const etag = () => '"' + revision + '"';

const server = createServer({ key: readFileSync(tls.keyFile), cert: tls.ca }, async (req, res) => {
  if (req.socket.remoteAddress !== "127.0.0.1" || (req.url !== path && !(req.url === legacyPath && req.method === "GET")) ||
      req.headers.authorization !== auth || req.headers.cookie || req.headers.referer) {
    problems.push("Unexpected endpoint or metadata");
    res.writeHead(400).end();
    return;
  }
  if (req.url === legacyPath) {
    legacyReads++;
    if (legacy === null) res.writeHead(404).end();
    else res.writeHead(200, { ETag: '"legacy"' }).end(legacy);
    return;
  }
  const headers = () => omitEtag ? {} : { ETag: etag() };
  if (req.method === "GET") {
    if (remote === null) res.writeHead(404).end();
    else res.writeHead(200, headers()).end(remote);
    return;
  }
  if (req.method !== "PUT") { res.writeHead(405).end(); return; }
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const condition = remote === null ? req.headers["if-none-match"] === "*" : req.headers["if-match"] === etag();
  if (!condition) { stale++; res.writeHead(412).end(); return; }
  const status = remote === null ? 201 : 204;
  remote = Buffer.concat(chunks).toString("utf8");
  writes++; revision++;
  if (loseAcknowledgement) { loseAcknowledgement = false; req.socket.destroy(); return; }
  res.writeHead(status, headers()).end();
});

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string" || address.address !== "127.0.0.1") throw new Error("Not loopback");
  port = address.port;
});
afterEach(() => {
  for (const key of keys) key.destroy();
  keys.clear();
  remote = legacy = null;
  legacyReads = 0;
  revision = stale = writes = 0;
  loseAcknowledgement = omitEtag = false;
  expect(problems.splice(0)).toEqual([]);
});
afterAll(async () => {
  const close = once(server, "close");
  server.close();
  server.closeAllConnections();
  await close;
  tls.dispose();
});

async function device(): Promise<SyncInput> {
  const key = VaultKey.generate();
  keys.add(key);
  const wrap = await wrapVaultKey(key, master);
  const platform = memoryPlatform().p;
  platform.http = req => tls.send(req, port, new URL(req.url).pathname === legacyPath ? legacyPath : path);
  return { key, wrap, platform, deviceId: "desk", doc: saveEntry(emptyDoc(), {
    ...blankEntry("desk"), title: "Synthetic account", password: "Only a sample • 30918",
  }, "desk"), config: { url: "https://127.0.0.1:" + port + "/dav", username, password, remotePath,
    lastSyncAt: null, lastEtag: null, legacyRemotePath: null, legacyMerged: true } };
}

function accept(input: SyncInput, result: SyncOutcome) {
  if (result.kind !== "done") throw new Error("Unexpected outcome: " + result.kind);
  Object.assign(input, { doc: result.doc, key: result.key, wrap: result.wrap, config: result.config });
  return result;
}

describe("WebDAV client ↔ loopback HTTPS fixture", () => {
  it("cross-checks the paired native DAV fixture: Unicode Basic, nested path, conditional create/replace and second client", async () => {
    const native = createRequire(import.meta.url)("./native-dav.cjs") as {
      file:string; route:string; serveDav:(cert:string,key:string) => Promise<{
        port:number; secret:string; verify:() => void; close:() => Promise<void>;
      }>;
    };
    const dav = await native.serveDav(tls.cert, tls.keyFile);
    try {
      const phone = await device();
      const config = (role: string) => ({
        ...phone.config, url:"https://127.0.0.1:" + dav.port + "/dav", remotePath:native.file,
        username:"qa-" + role, password:"preview-é-" + dav.secret,
      });
      phone.config = config("phone");
      phone.platform.http = req => tls.send(req, dav.port, native.route);
      const desktop = { ...phone, deviceId:"desk", config:config("desktop") };
      phone.deviceId = "phone";
      const preflight = await inspectConnection(phone.platform, phone.config, () => {});
      expect(accept(phone, await runSync({ ...phone, preflight })).uploaded).toBe(true);
      phone.doc = saveEntry(phone.doc, { ...blankEntry("phone"), title:"WebDAV only QA", password:"Archive QA only" }, "phone");
      expect(accept(phone, await runSync(phone)).uploaded).toBe(true);
      expect(accept(phone, await runSync(phone)).uploaded).toBe(false);
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
      expect(desktop.doc.entries.some(e => e.title === "WebDAV only QA")).toBe(true);
      dav.verify();
    } finally { await dav.close(); }
  });

  it("creates once, re-reads an actual 412, merges independent fields and skips a redundant upload", async () => {
    const desk = await device();
    expect(accept(desk, await runSync(desk)).uploaded).toBe(true);
    expect(writes).toBe(1);
    expect(remote).not.toContain("Synthetic account");
    expect(remote).not.toContain(password);
    expect(remote).not.toContain("Only a sample");
    const phone = { ...desk, deviceId: "phone" };
    phone.doc = saveEntry(phone.doc, { ...phone.doc.entries[0]!, notes: "phone notes" }, phone.deviceId);
    desk.doc = saveEntry(desk.doc, { ...desk.doc.entries[0]!, username: "desk edit" }, desk.deviceId);
    const send = desk.platform.http;
    let raced = false;
    const competing: SyncInput = {
      ...desk,
      platform: { ...desk.platform, http: async req => {
        if (req.method === "PUT" && !raced) { raced = true; accept(phone, await runSync(phone)); }
        return send(req);
      } },
    };
    const result = accept(desk, await runSync(competing));
    expect(result.doc.entries[0]).toMatchObject({ notes: "phone notes", username: "desk edit" });
    expect(stale).toBe(1);
    expect(accept(desk, await runSync(desk)).uploaded).toBe(false);
    expect(writes).toBe(3);
  });

  it("stops when a restore on the WebDAV host brings back a prior master password under a fresh ETag", async () => {
    const desk = await device();
    accept(desk, await runSync(desk));
    const previous = remote;
    desk.wrap = await wrapVaultKey(desk.key, "Synthetic renewed • 57", undefined, desk.wrap.wrapAt);
    accept(desk, await runSync(desk));
    const latest = remote, fingerprint = desk.config.lastWrap;
    expect(writes).toBe(2);
    // An administrator restoring a file changes its ETag, not the encrypted wrap.
    remote = previous;
    revision++;
    const pending = await runSync(desk);
    expect(pending.kind).toBe("needs-password");
    expect(pending.kind === "needs-password" && pending.reason).toBe("changed");
    expect(writes).toBe(2);
    expect(desk.config.lastWrap).toBe(fingerprint);
    remote = latest;
    revision++;
    const resumed = accept(desk, await runSync(desk));
    expect(resumed.config.lastWrap).toBe(fingerprint);
    expect(resumed.passwordChangedElsewhere).toBe(false);
    expect(resumed.uploaded).toBe(false);
    expect(writes).toBe(2);
  });

  it("handles a dropped acknowledgement without sending a second snapshot", async () => {
    const desk = await device();
    loseAcknowledgement = true;
    await expect(runSync(desk)).rejects.toThrow(/Нет связи/);
    expect(writes).toBe(1);
    expect(accept(desk, await runSync(desk)).uploaded).toBe(false);
    expect(writes).toBe(1);
  });

  it("resumes one 0.x migration after a dropped creation reply, with the source untouched", async () => {
    const desk = await device();
    desk.config = { ...desk.config, legacyRemotePath, legacyMerged:false };
    legacy = await oldFile();
    const original = legacy;
    const journal: NonNullable<SyncInput["config"]["pendingPublish"]>[] = [];
    loseAcknowledgement = true;
    await expect(runSync({ ...desk, password:oldMaster, rememberPublish:async proof => { journal.push(proof); } }))
      .rejects.toThrow(/Нет связи/);
    expect(writes).toBe(1);
    expect(journal).toHaveLength(1);
    expect(journal[0]).toEqual({source:expect.stringMatching(/^[a-f0-9]{64}$/), snapshot:expect.stringMatching(/^[a-f0-9]{64}$/)});
    desk.config = { ...desk.config, pendingPublish:journal[0]! };
    const reads = legacyReads;
    const preflight = await inspectConnection(desk.platform, desk.config, () => {});
    const reopened = accept(desk, await runSync({ ...desk, preflight }));
    expect(reopened.uploaded).toBe(false);
    expect(reopened.recoveredPublish).toBe(true);
    expect(reopened.config.pendingPublish).toBeUndefined();
    expect(reopened.config.legacyMerged).toBe(true);
    expect(reopened.doc.entries.filter(e => e.title === "Legacy family")).toHaveLength(1);
    expect(reopened.doc.entries.find(e => e.title === "Legacy family")?.password).toBe("  preserve me  ");
    expect(legacyReads).toBe(reads);
    expect(writes).toBe(1);
    expect(legacy).toBe(original);
  });

  it("does not recreate a previously synchronized snapshot after a 404, even with an ETag-less creation response", async () => {
    const desk = await device();
    omitEtag = true;
    expect(accept(desk, await runSync(desk)).config.lastEtag).toBeNull();
    remote = null;
    await expect(runSync(desk)).rejects.toThrow(/исчезла/);
    expect(writes).toBe(1);
  });

  it("retains the 0.x proof prompt after a rejected confirmation and leaves both files intact", async () => {
    const desk = await device();
    desk.config = { ...desk.config, legacyRemotePath, legacyMerged: false };
    legacy = await oldFile();
    const original = legacy;
    await expect(runSync({ ...desk, password: "rejected sample" })).rejects.toMatchObject({
      name: "SyncPasswordError", reason: "legacy",
    });
    expect(legacy === original).toBe(true);
    expect(remote).toBeNull();
    expect(writes).toBe(0);
    expect(accept(desk, await runSync({ ...desk, password: oldMaster })).config.legacyMerged).toBe(true);
    expect(legacy === original).toBe(true);
    expect(writes).toBe(1);
  });

  it("confirms a 0.x WebDAV file once, preserving the source and exact password whitespace", async () => {
    const desk = await device();
    desk.config = { ...desk.config, legacyRemotePath, legacyMerged: false };
    legacy = await oldFile();
    const original = legacy;
    const preflight = await inspectConnection(desk.platform, desk.config, () => undefined);
    expect(preflight.legacyReady).toBe(true);
    expect(await runSync({ ...desk, preflight })).toEqual({ kind: "needs-password", reason: "legacy" });
    expect(writes).toBe(0);
    const joined = accept(desk, await runSync({ ...desk, password: oldMaster }));
    expect(joined.config.legacyMerged).toBe(true);
    expect(joined.doc.entries.find(entry => entry.title === "Legacy family")?.password).toBe("  preserve me  ");
    expect(remote).not.toContain("Legacy family");
    expect(remote).not.toContain("preserve me");
    expect(legacy === original).toBe(true);
    const checked = legacyReads;
    expect(checked).toBe(3);
    expect(accept(desk, await runSync(desk)).uploaded).toBe(false);
    expect(legacyReads).toBe(checked);
    expect(writes).toBe(1);
  });

  it("stops on a missing or concurrently changed 0.x file instead of publishing a partial migration", async () => {
    const desk = await device();
    desk.config = { ...desk.config, legacyRemotePath, legacyMerged: false };
    await expect(inspectConnection(desk.platform, desk.config, () => undefined)).rejects.toThrow(/Старый файл не найден/);
    await expect(runSync(desk)).rejects.toThrow(/Старый файл не найден/);
    legacy = await oldFile();
    const newer = await oldFile("New family");
    await expect(runSync({ ...desk, password: oldMaster, beforePublish: async () => { legacy = newer; } }))
      .rejects.toThrow(/Старая копия изменилась/);
    expect(writes).toBe(0);
    expect(remote).toBeNull();
    expect(legacy === newer).toBe(true);
    const joined = accept(desk, await runSync({ ...desk, password: oldMaster }));
    expect(joined.doc.entries.map(e => e.title)).toContain("New family");
    expect(writes).toBe(1);
  });

  it("does not silently skip an explicitly requested import when a v2 file already exists", async () => {
    const desk = await device();
    const pending = { ...desk, config: { ...desk.config, legacyRemotePath, legacyMerged: false } };
    accept(desk, await runSync(desk));
    await expect(inspectConnection(pending.platform, pending.config, () => undefined)).rejects.toThrow(/В облаке уже есть записи/);
    await expect(runSync(pending)).rejects.toThrow(/В облаке уже есть записи/);
    expect(legacyReads).toBe(0);
    expect(writes).toBe(1);
  });
});
