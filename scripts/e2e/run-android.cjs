"use strict";
/*
 * Real Android ↔ local TLS. No device discovery or settings mutation. A dedicated,
 * explicitly named test emulator on its own ADB server is mandatory, with the
 * two locally built Preview APKs installed and a clean synthetic profile.
 */
const { spawn, execFileSync } = require("node:child_process");
const { strict: assert } = require("node:assert");
const { once } = require("node:events");
const { X509Certificate, createHash } = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");

const env = process.env;
const repo = path.resolve(__dirname, "../..");
const endpoint = path.resolve(repo, "pandora-local-server/server.mjs");
const app = "com.pandora.passwords.preview";
const runner = app + ".test/androidx.test.runner.AndroidJUnitRunner";
const avd = env.PANDORA_DISPOSABLE_AVD || "";
const adb = env.PANDORA_TEST_ADB || "";
const serial = env.ANDROID_SERIAL || "";
const adbPort = env.ANDROID_ADB_SERVER_PORT || "";
const flags = ["-P", adbPort, "-s", serial];
const panels = env.PANDORA_TEST_PANELS === "1";
const visual = env.PANDORA_TEST_VISUAL === "1";
const cross = env.PANDORA_TEST_CROSS === "1";
const logs = [];
let server, dir, icons, dav;

function device(...args) {
  return execFileSync(adb, [...flags, ...args], { encoding: "utf8", windowsHide: true,
    timeout: 12_000, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function verifyEmulator() {
  assert(/^PandoraQA35_[0-9a-f]{7}$/.test(avd) && /^emulator-\d{4,5}$/.test(serial));
  assert(/^\d{5}$/.test(adbPort) && Number(adbPort) >= 40000 && Number(adbPort) <= 65535);
  assert(path.isAbsolute(adb) && /^adb(\.exe)?$/.test(path.basename(adb)));
  const check = net.connect({ host: "127.0.0.1", port: Number(adbPort) });
  try { await once(check, "connect", { signal: AbortSignal.timeout(3000) }); } finally { check.destroy(); }
  assert.equal(device("get-state"), "device");
  assert.equal(device("emu", "avd", "name").split(/\r?\n/)[0].trim(), avd);
  const get = k => device("shell", "getprop", k);
  assert.equal(get("ro.boot.qemu.avd_name"), avd);
  assert.equal(get("ro.boot.qemu"), "1");
  assert.equal(get("ro.hardware"), "ranchu");
  assert.equal(get("ro.build.version.sdk"), "35");
  assert.equal(get("sys.boot_completed"), "1");
  if (panels) assert.equal(device("shell", "settings", "get", "secure", "autofill_service"),
    app + "/com.pandora.passwords.PandoraAutofillService");
  for (const [name, apk] of [[app, "debug/app-debug.apk"], [app + ".test", "androidTest/debug/app-debug-androidTest.apk"]]) {
    const expected = createHash("sha256").update(fs.readFileSync(
      path.join(repo, "android/app/build/outputs/apk", apk))).digest("hex");
    const file = device("shell", "pm", "path", name).replace(/^package:/, "");
    assert(/^\/data\/app\/[A-Za-z0-9=_.~/-]+\/base\.apk$/.test(file) && file.includes("/" + name + "-") && !file.includes(".."));
    assert.equal(device("shell", "sha256sum", file).split(/\s+/)[0], expected);
  }
  console.log("PANDORA-ANDROID verified disposable AVD and both APKs");
}

function captureReport(text) {
  const pages = { settings: "", vault: "" };
  for (const [, page, offset, chunk] of text.matchAll(/^INSTRUMENTATION_STATUS: pandoraFrame=(settings|vault):(\d+):([A-Za-z0-9+/=]+)\s*$/gm)) {
    assert(Number(offset) === pages[page].length && chunk.length <= 8192);
    pages[page] += chunk;
  }
  const target = path.join(repo, "release", "qa", "android");
  fs.mkdirSync(target, { recursive: true });
  assert.equal(fs.realpathSync(target), path.resolve(target));
  for (const [page, encoded] of Object.entries(pages)) {
    const image = Buffer.from(encoded, "base64");
    assert(image.byteLength > 4096 && image.byteLength <= 2 * 1024 * 1024);
    assert.equal(image.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
    assert.equal(image.subarray(-8).toString("hex"), "49454e44ae426082");
    assert(image.readUInt32BE(16) >= 300 && image.readUInt32BE(20) >= 480);
    fs.writeFileSync(path.join(target, page + ".png"), image, { flag: "wx" });
  }
}

async function instrument(port, token, x509, restart) {
  const followup = !!restart;
  assert(Number.isSafeInteger(port) && port > 1024 && port < 65536);
  assert(/^pdv1_[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/.test(token));
  const command = ["am", "instrument", "-w", "-r", "-e", "pandoraIsolated", "true",
    "-e", "pandoraVisual", String(visual && !followup), "-e", "pandoraIconPort", String(icons.port),
    "-e", "pandoraPanels", panels ? "true" : "false", "-e", "pandoraPort", String(port),
    "-e", "pandoraToken", token, "-e", "pandoraCert", x509.raw.toString("base64url"),
    ...(followup ? ["-e", "pandoraDavPort", String(dav.port), "-e", "pandoraDavSecret", dav.secret] : []),
    "-e", "pandoraResume", String(followup), "-e", "class",
    followup ? "com.pandora.passwords.CrossDeviceTest" : "com.pandora.passwords.IdentityTest", runner];
  assert(command.every(value => /^[A-Za-z0-9._/-]+$/.test(value)));
  // Test-only, one-use credentials through stdin rather than host arguments.
  const proc = spawn(adb, [...flags, "shell", "-T"], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
  const chunks = [];
  let restarting, failure;
  proc.stdout.on("data", chunk => {
    chunks.push(chunk);
    if (restart && !restarting && Buffer.concat(chunks).includes("pandoraStage=offline-edit-preserved")) {
      restarting = restart().catch(error => { failure = error; });
    }
  });
  proc.stderr.on("data", () => {});
  proc.stdin.on("error", () => {});
  const timer = setTimeout(() => proc.kill(), 260_000);
  try {
    const closed = once(proc, "close");
    proc.stdin.end(command.join(" ") + "\nexit\n");
    const [code] = await closed;
    await restarting;
    if (failure) throw failure;
    const text = Buffer.concat(chunks).toString("utf8");
    const stages = [...text.matchAll(/^INSTRUMENTATION_STATUS: pandoraStage=([a-z0-9-]+)\s*$/gm)].map(m => m[1]);
    for (const stage of stages) console.log("PANDORA-ANDROID " + stage);
    for (const match of text.matchAll(/(?:WebView (?:stage|bounds): "?[a-z0-9-]+"?|Autofill prompt stage: [a-z -]+|Expected fixture control unavailable: [a-z0-9. =]+|(?:IdentityTest|FixtureTls|IsolatedPanels)\.java:\d+)/gi))
      console.log("PANDORA-ANDROID check " + match[0].slice(0, 90));
    if (!followup && visual && stages.includes("two-frames-screen-protection-restored")) {
      // Persist only the two verified synthetic screens, even if a later network assertion fails.
      captureReport(text);
    }
    assert.equal(code, 0);
    assert((followup ? /^OK \(1 test\)/m : /^OK \(6 tests\)/m).test(text) && /^INSTRUMENTATION_CODE: -1/m.test(text));
    assert(!/^INSTRUMENTATION_STATUS_CODE: -/m.test(text));
    const required = followup ? ["offline-edit-preserved", "field-merge-legacy-and-code-ledger", "dav-create-replace-and-read"] :
      ["webview-recreated-pins-codes-rule-csv", "native-ico-request-and-decode", "https-first-revision", "https-unchanged-no-disk-write", "https-conditional-write-and-readback"];
    if (!followup && visual) required.splice(1, 0, "two-frames-screen-protection-restored");
    if (!followup && panels) {
      required.unshift("background-resume-locked", "accessibility-delete-twelve");
      required.push("saf-encrypted-export-readback", "saf-archive-selective-restore", "autofill-exact-pair-clipboard-unchanged");
    }
    if (!followup) {
      required.unshift("smart-filter-preview");
      if (panels) required.unshift("csv-rotation-and-return");
      required.unshift("verified-dedicated-worker", "preview-original-release", "preview-original-legacy");
    }
    assert.deepEqual(stages, required);
  } finally { clearTimeout(timer); }
}

async function stopServer() {
  const active = server;
  if (active && active.exitCode === null && !active.signalCode) {
    const exit = once(active, "exit");
    active.kill();
    await exit;
  }
  server = undefined;
}

async function main() {
  await verifyEmulator();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "pandora-android-"));
  const cert = path.join(dir, "loopback.crt");
  const key = path.join(dir, "loopback.key");
  const database = path.join(dir, "server");
  const cli = (...args) => execFileSync(process.execPath, [endpoint, ...args, "--data", database],
    { encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }).trim();
  execFileSync(env.PANDORA_TEST_OPENSSL || "openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=Pandora QA loopback", "-addext", "subjectAltName=IP:127.0.0.1,IP:10.0.2.2",
    "-keyout", key, "-out", cert], { windowsHide: true, stdio: "ignore" });
  const x509 = new X509Certificate(fs.readFileSync(cert));
  assert.equal(x509.checkIP("10.0.2.2"), "10.0.2.2");
  icons = await require("./icons.loopback.cjs").serveIcon(cert, key, true);
  cli("init");
  const token = cli("issue");
  async function startServer(preferred = 0) {
    server = spawn(process.execPath, [endpoint, "serve", "--data", database, "--host", "127.0.0.1", "--port", String(preferred),
      "--cert", cert, "--key", key], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    server.stderr.on("data", chunk => logs.push(chunk.toString()));
    server.stdout.on("data", chunk => logs.push(chunk.toString()));
    const [line] = await once(server.stdout, "data", { signal: AbortSignal.timeout(10_000) });
    const { port, host, tls } = JSON.parse(line.toString());
    assert(tls && host === "127.0.0.1" && port > 0);
    if (preferred) assert.equal(port, preferred);
    return port;
  }
  const port = await startServer();
  await instrument(port, token, x509);
  assert.deepEqual(icons.requests, [true], "Exactly one minimal Android favicon request");
  const probes = [token];
  if (cross) {
    const desktop = require("./desktop-player.cjs");
    const peer = cli("issue");
    probes.push(peer, "Legacy QA", "Mobile QA title", "Desktop QA title", "Phone note survives",
      "bridge.example.test", "windows@example.test");
    dav = await require("./native-dav.cjs").serveDav(cert, key);
    probes.push(dav.secret, "WebDAV only QA", "Archive QA only");
    const play = scenario => desktop({
      dir, scenario, token:peer, port, certHash:x509.fingerprint256,
      dav:scenario === "android-read" ? { port:dav.port, secret:dav.secret } : undefined,
    });
    await play("android-join");
    await stopServer();
    console.log("PANDORA-ANDROID server intentionally offline for concurrent edits");
    await instrument(port, token, x509, () => startServer(port));
    await play("android-read");
    dav.verify();
    console.log("PASS native WebDAV: conditional create and replace in Android, unchanged readback, Electron read over TLS");
  }
  const history = JSON.parse(cli("revisions"));
  assert(history.length >= 2 && history[0].revision === history.length);
  for (const marker of [...probes, "Synthetic-Only", "Android QA Station", "Selected QA", "Fiction Only",
    "QA-code-one", "demo@example.test", "QA Stations", "Network QA Station", "microsoft.com"]) {
    assert(!logs.join("").includes(marker));
    for (const item of fs.readdirSync(database, { withFileTypes: true })) {
      if (item.isFile()) assert(!fs.readFileSync(path.join(database, item.name)).includes(Buffer.from(marker)));
    }
  }
  console.log("PASS Android API 35: " + (cross ? 7 : 6) + " tests, " + history.length +
    " encrypted revisions; panels=" + panels + "; desktop=" + cross);
}

main().catch(e => {
  const records = logs.join("");
  console.error("Fixture counters: commits=" + (records.match(/"event":"stored"/g) || []).length +
    ", request failures=" + (records.match(/"event":"request_failed"/g) || []).length);
  const source = (e.stack || "").split("\n").find(s => s.includes("run-android.cjs:"));
  console.error("FAILED Android suite: " + (e.code || e.name || "unknown") + " / " +
    (source?.match(/run-android\.cjs:\d+/)?.[0] || "see last stage"));
  process.exitCode = 1;
}).finally(async () => {
  await stopServer();
  await dav?.close();
  icons?.stop();
  if (dir) {
    const actual = fs.realpathSync(dir);
    assert.equal(path.dirname(actual), fs.realpathSync(os.tmpdir()));
    assert.match(path.basename(actual), /^pandora-android-[A-Za-z0-9]+$/);
    fs.rmSync(actual, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
