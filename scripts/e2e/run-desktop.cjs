"use strict";
/**
 * Local-only integration run. Starts the real server, five isolated profiles, recovery, migration
 * and a conflict after a real outage. Uses a temporary test CA, no user data, clipboard or system changes.
 */
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const { once } = require("node:events");
const os = require("node:os");
const path = require("node:path");
const { strict: assert } = require("node:assert");
const { X509Certificate } = require("node:crypto");

const play = require("./desktop-player.cjs");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pandora-ui-"));
const repo = path.resolve(__dirname, "../..");
const output = path.join(repo, "release", "qa", "ui");
const endpoint = path.resolve(repo, "../pandora-local-server/server.mjs");
const database = path.join(dir, "server");
const cert = path.join(dir, "qa.crt");
const key = path.join(dir, "qa.key");
const openssl = process.env.PANDORA_TEST_OPENSSL || "openssl";
const cli = (...args) => execFileSync(process.execPath, [endpoint, ...args, "--data", database], { encoding: "utf8", windowsHide: true }).trim();
const logs = [];
let server, icons;

const player = (scenario, token, port, certHash, expectedRevision) =>
  play({ dir, scenario, token, port, certHash, iconPort: icons.port, expectedRevision });

async function start(desired) {
  server = spawn(process.execPath, [endpoint, "serve", "--data", database, "--host", "127.0.0.1", "--port", String(desired),
    "--cert", cert, "--key", key], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  server.stderr.on("data", chunk => logs.push(chunk.toString()));
  server.stdout.on("data", chunk => logs.push(chunk.toString()));
  const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10_000) });
  const { port, host, tls } = JSON.parse(line.toString());
  assert(tls && host === "127.0.0.1" && port > 0 && (!desired || port === desired));
  return port;
}

async function stop() {
  if (server && server.exitCode === null && !server.signalCode) {
    const exit = once(server, "exit");
    server.kill();
    await exit;
  }
  server = null;
}

async function main() {
  fs.mkdirSync(output, { recursive: true });
  execFileSync(openssl, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=Pandora QA loopback", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost",
    "-keyout", key, "-out", cert], { windowsHide: true, stdio: "ignore" });
  const fingerprint = new X509Certificate(fs.readFileSync(cert)).fingerprint256;
  icons = await require("./icons.loopback.cjs").serveIcon(cert, key);
  cli("init");
  const tokenA = cli("issue"), tokenB = cli("issue");
  const port = await start(0);
  await player("primary", tokenA, port, fingerprint);
  await player("legacy", tokenB, port, fingerprint);
  await player("reopen", tokenA, port, fingerprint);
  await player("fresh-restore", tokenA, port, fingerprint);
  const profile = path.join(dir, "recovery-fixture", "profile");
  fs.mkdirSync(path.join(profile, "backups"), { recursive: true });
  const saved = path.join(profile, "backups", "vault-20260101T120000Z.pdv");
  assert(!fs.existsSync(saved));
  fs.renameSync(path.join(profile, "vault.pdv"), saved);
  await player("missing-restore", tokenA, port, fingerprint);
  await player("legacy-local", tokenA, port, fingerprint);
  await player("compat-upgrade", tokenA, port, fingerprint);
  await player("compat-reopen", tokenA, port, fingerprint);

  const before = JSON.parse(cli("verify")).latest;
  assert(Number.isSafeInteger(before) && before > 0);
  await stop();
  await player("desktop-offline", tokenA, port, fingerprint);
  await player("phone-offline", tokenB, port, fingerprint);
  await start(port);
  await player("desktop-publish", tokenA, port, fingerprint, before + 1);
  assert.equal(JSON.parse(cli("verify")).latest, before + 1);
  await player("phone-resolve", tokenB, port, fingerprint);
  await player("desktop-converged", tokenA, port, fingerprint, before + 2);
  const verified = JSON.parse(cli("verify"));
  assert.equal(verified.event, "verified");
  assert.equal(verified.latest, before + 2);
  assert.equal(verified.checked, before + 2);
  assert.deepEqual(icons.requests, [true], "Exactly one anonymous request for /favicon.ico");
  const history = JSON.parse(cli("revisions"));
  assert(history.length >= 2);
  for (const probe of [tokenA, tokenB, "Synthetic-Only", "Atlas QA", "Legacy QA", "desk@example.test", "private draft", "phone-tag"]) {
    assert(!logs.join("").includes(probe));
    for (const item of fs.readdirSync(database, { withFileTypes: true })) {
      if (item.isFile()) assert(!fs.readFileSync(path.join(database, item.name)).includes(Buffer.from(probe)));
    }
  }
  console.log("PASS desktop + local TLS: five profiles; migration, recovery, real outage, field-by-field resolution, convergence");
}

main().catch((e) => {
  console.error("FAILED desktop suite: " + (e.code || e.name || "unknown") + " / " +
    (e.message?.startsWith("Electron scenario failed:") ? e.message : "check the last printed test stage"));
  process.exitCode = 1;
}).finally(async () => {
  icons?.stop();
  await stop();
  const actual = fs.realpathSync(dir);
  assert.equal(path.dirname(actual), fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(actual), /^pandora-ui-[A-Za-z0-9]+$/);
  fs.rmSync(actual, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
});
