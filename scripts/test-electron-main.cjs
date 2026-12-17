/* Exercises electron/main.cjs IPC handlers with a fake "electron" module (no Electron binary needed). */
"use strict";
const Module = require("node:module");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pandora-main-"));
const handlers = new Map();
const appEvents = new Map();
let protocolHandler = null;
const mainFrame = { url: "app://pandora/index.html" };
const webContents = { mainFrame, send() {}, on() {}, setWindowOpenHandler() {} };
class FakeWindow {
  constructor(options) { this.options = options; this.webContents = webContents; FakeWindow.last = this; }
  removeMenu() {} once() {} on() {} maximize() { this.maximized = true; } loadURL() { return Promise.resolve(); }
  setContentProtection(v) { this.protected = v; } setTitleBarOverlay() {} setBackgroundColor() {}
}
let clip = "", formats = ["text/plain"];
let denied = false;
const displays = [
  { workArea: {x:16, y:48, width:1366, height:704} },
  { workArea: {x:-1280, y:-96, width:1280, height:1024} },
];
const fake = {
  app: {
    setAppUserModelId() {}, setName() {}, requestSingleInstanceLock: () => true, on: (name, fn) => appEvents.set(name, fn), isPackaged: false,
    getPath: (n) => (n === "userData" ? tmp : tmp), getVersion: () => "1.0.0",
    whenReady: () => ({ then: (fn) => { readyFn = fn; } }), quit() {},
  },
  BrowserWindow: FakeWindow,
  screen: { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0] },
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn) },
  protocol: { registerSchemesAsPrivileged() {}, handle: (s, fn) => { protocolHandler = fn; } },
  net: { fetch: async (url) => new Response(fs.readFileSync(new URL(url)), { status: 200 }) },
  session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setSpellCheckerEnabled() {}, on() {} } },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from("DPAPI:" + s),
    decryptString: (b) => { const s = b.toString(); if (!s.startsWith("DPAPI:")) throw new Error("bad"); return s.slice(6); },
  },
  clipboard: {
    writeText: (t) => { clip = t; formats = ["text/plain"]; },
    availableFormats: () => { if (denied) throw Error("locked by another app"); return [...formats]; },
    readText: () => clip, clear: () => { clip = ""; },
  },
  dialog: {}, shell: { openExternal: async () => {} }, powerMonitor: { on() {} },
  nativeTheme: { shouldUseDarkColors: true },
};
let readyFn = null;
const origLoad = Module._load;
Module._load = function (req, ...rest) { return req === "electron" ? fake : origLoad.call(this, req, ...rest); };
require("../electron/main.cjs");

const trusted = { sender: webContents, senderFrame: mainFrame };
const call = (ch, ...args) => handlers.get(ch)(trusted, ...args);

(async () => {
  const loadWindow = raw => {
    fs.writeFileSync(path.join(tmp, "window.json"), typeof raw === "string" ? raw : JSON.stringify(raw));
    readyFn();
    const { x, y, width, height, minWidth, minHeight } = FakeWindow.last.options;
    return [x, y, width, height, minWidth, minHeight, !!FakeWindow.last.maximized];
  };
  // All geometry is in display-independent pixels. Never restore behind a missing screen.
  assert.deepEqual(loadWindow({x:4400,y:3200,width:900,height:590,maximized:"yes"}),
    [249,105,900,590,820,560,false], "removed display");
  assert.deepEqual(loadWindow({x:-1260,y:-70,width:950,height:640,maximized:true}),
    [-1260,-70,950,640,820,560,true], "valid negative coordinates on a second display");
  assert.deepEqual(loadWindow({x:-540,y:-45,width:1020,height:630}),
    [-1020,-45,1020,630,820,560,false], "prefer the display containing the larger part");
  assert.deepEqual(loadWindow({x:114,y:12,width:1440,height:862}),
    [16,48,1366,704,820,560,false], "smaller work area or new taskbar");
  assert.deepEqual(loadWindow({x:120,y:170,width:320,height:120}),
    [120,170,820,560,820,560,false], "minimum usable dimensions");
  assert.deepEqual(loadWindow({x:"600",y:170,width:900,height:590}),
    [249,105,900,590,820,560,false], "ignore an incomplete position");
  const primary = displays[0];
  displays[0] = {workArea:{x:0, y:24, width:736, height:540}};
  assert.deepEqual(loadWindow(null), [0,24,736,540,736,540,false], "small high-DPI workspace");
  displays[0] = primary;
  assert.deepEqual(loadWindow("{"), [79,48,1240,704,820,560,false], "interrupted preference write");
  console.log("electron main: 8 workspace layouts passed");
  assert.equal(FakeWindow.last.protected, true, "The first authentication screen requests the OS capture guard");
  // Untrusted sender is rejected
  await assert.rejects(handlers.get("vault:read")({ sender: webContents, senderFrame: { url: "file:///x" } }), /Недоверенный/);
  await assert.rejects(handlers.get("vault:read")({ sender: webContents, senderFrame: { url: "https://evil.example" } }), /Недоверенный/);

  // Vault write/read, refuses non-vault text, removes 0.x auth file
  fs.writeFileSync(path.join(tmp, "device-auth.json"), "{\"encryptedMasterPassword\":\"x\"}");
  assert.equal(await call("vault:read"), null);
  await assert.rejects(call("vault:write", "{\"hello\":1}"), /не файл хранилища/);
  const v1 = JSON.stringify({ format: "pandora-vault", version: 2, n: 1 });
  const v2 = JSON.stringify({ format: "pandora-vault", version: 2, n: 2 });
  const revision = text => text === null ? "missing" : require("node:crypto").createHash("sha256").update(text).digest("hex");
  const install = (text, protectedSave = false) => call("vault:read").then(prev => call("vault:write", text, protectedSave, revision(prev)));
  await Promise.all([call("vault:write", v1, false, "missing"), call("vault:write", v2, false, revision(v1))]);
  await assert.rejects(call("vault:write", v1, false, revision(v1)), /измен/);
  await assert.rejects(call("vault:write", v1, false, "missing"), /измен/);
  await assert.rejects(call("vault:write", v1, false), /верс|измен/);
  assert.equal(await call("vault:read"), v2, "serialized writes keep the last one");
  assert.equal(fs.existsSync(path.join(tmp, "device-auth.json")), false, "0.x auth file removed");
  const backups = await call("vault:backups");
  assert.equal(backups.length, 1);
  assert.equal(await call("vault:readBackup", backups[0].name), v1);
  await assert.rejects(call("vault:readBackup", "../vault.pdv"), /Некорректное/);
  assert.equal(fs.readdirSync(tmp).filter((f) => f.endsWith(".tmp")).length, 0, "no tmp leftovers");

  // Operate only in the disposable test directory. A clock rollback must
  // neither suppress a regular backup nor prune the one we just created.
  const sample = n => JSON.stringify({ format: "pandora-vault", version: 2, n });
  const backupRoot = path.join(tmp, "backups");
  for (let n = 3; n <= 7; n++) await install(sample(n), true);
  async function history() {
    return Promise.all((await call("vault:backups")).map(v => call("vault:readBackup", v.name)));
  }
  async function future() {
    const later = new Date(Date.now() + 86_400_000);
    for (const b of await call("vault:backups")) fs.utimesSync(path.join(backupRoot, b.name), later, later);
  }
  await future();
  await install(sample(8));
  assert((await history()).includes(sample(7)), "keep recovery point despite clock change");
  await future();
  await install(sample(9), true);
  assert((await history()).includes(sample(8)), "forced rollback backup must not be pruned");
  const priorNames = (await call("vault:backups")).map(b => b.name);
  assert.equal(priorNames.length, 5);
  const ops = require("node:fs/promises");
  const move = ops.rename, read = ops.readFile;
  try {
    ops.rename = async (from, to) => {
      if (to === path.join(tmp, "vault.pdv")) throw new Error("simulated file handoff failure");
      return move(from, to);
    };
    await assert.rejects(install(sample(10), true), /simulated/);
    const retained = new Set((await call("vault:backups")).map(b => b.name));
    assert(priorNames.every(name => retained.has(name)), "prune only after a successful main commit");
    assert.equal(await call("vault:read"), sample(9));
    ops.rename = move;
    ops.readFile = async (file, ...args) => typeof file === "string" && path.dirname(file) === backupRoot &&
      file.endsWith(".pdv") ? "simulated failed readback" : read(file, ...args);
    await assert.rejects(install(sample(10), true), /копи/);
    assert.equal(await call("vault:read"), sample(9));
  } finally { ops.rename = move; ops.readFile = read; }
  await install(sample(10), true);
  assert.equal((await history()).length, 5);
  assert((await history()).includes(sample(9)));
  // A backup tool can change the vault while the staged temp file is being
  // verified. A second native check immediately before rename must catch it.
  const another = sample(70);
  try {
    ops.readFile = async (file, ...args) => {
      const value = await read(file, ...args);
      if (typeof file === "string" && path.dirname(file) === tmp && file.endsWith(".tmp") && value === sample(11)) {
        fs.writeFileSync(path.join(tmp, "vault.pdv"), another);
      }
      return value;
    };
    await assert.rejects(install(sample(11)), /измен/);
    assert.equal(await call("vault:read"), another);
    assert(!fs.readdirSync(tmp).some(n => n.endsWith(".tmp")));
  } finally { ops.readFile = read; }


  // OS Save As receives only the proposed filename, never a secret or the profile path.
  const exportDir = fs.mkdtempSync(path.join(os.tmpdir(), "pandora-save-as-"));
  try {
    const name = "pandora-2026-12-01.csv", target = path.join(exportDir, name);
    const csv = "name,url,username,password,note,folder,type,favorite\r\nExample,,fixture,synthetic,,,,0\r\n";
    fake.dialog.showSaveDialog = async () => ({ canceled: true });
    assert.deepEqual(await call("export:choose", name), {});
    fake.dialog.showSaveDialog = async () => ({ canceled: false, filePath: path.join(tmp, "reserved.csv") });
    await assert.rejects(call("export:choose", name), /профиля/);
    fake.dialog.showSaveDialog = async () => ({ canceled: false, filePath: target });
    const first = await call("export:choose", name);
    assert.deepEqual(Object.keys(first), ["ticket"]);
    assert(!fs.existsSync(target));
    await call("export:finish", first.ticket, null);
    assert(!fs.existsSync(target));
    const second = await call("export:choose", name);
    await call("export:finish", second.ticket, csv);
    assert.equal(fs.readFileSync(target, "utf8"), csv);
    await assert.rejects(call("export:finish", second.ticket, csv), /ещё раз/);
    assert.deepEqual(fs.readdirSync(exportDir), [name]);
  } finally {
    fs.rmSync(exportDir, { recursive: true, force: true });
  }

  // PIN quick unlock
  const key = Buffer.alloc(32, 7).toString("base64");
  await assert.rejects(call("unlock:enrollPin", key, "kid", "123"), /4–12/);
  await assert.rejects(call("unlock:enrollPin", key, "kid", "1234567890123"), /4–12/);
  for (const pin of ["7284", "579302864951"]) {
    await call("unlock:enrollPin", key, "kid", pin);
    assert.equal((await call("unlock:unlockPin", pin)).key, key);
  }
  await call("unlock:enrollPin", key, "kid", "123456");
  const raw = fs.readFileSync(path.join(tmp, "quick-unlock.v2.json"), "utf8");
  assert.ok(!raw.includes(key), "vault key not stored in clear");
  let st = await call("unlock:status");
  assert.deepEqual([st.pin, st.attemptsLeft, st.keyId], [true, 5, "kid"]);
  let r = await call("unlock:unlockPin", "123456");
  assert.equal(r.key, key);
  for (let i = 4; i >= 1; i--) {
    r = await call("unlock:unlockPin", "000000");
    assert.equal(r.attemptsLeft, i);
  }
  r = await call("unlock:unlockPin", "123456");
  assert.equal(r.key, key, "correct PIN resets the counter");
  for (let i = 0; i < 5; i++) r = await call("unlock:unlockPin", "999999");
  assert.equal(r.attemptsLeft, 0);
  st = await call("unlock:status");
  assert.equal(st.pin, false, "PIN wiped after 5 failures");
  assert.equal(fs.existsSync(path.join(tmp, "quick-unlock.v2.json")), false);

  // HTTP guard
  await assert.rejects(call("http:request", { method: "GET", url: "http://example.com", headers: {} }), /https/);
  await assert.rejects(call("http:request", { method: "DELETE", url: "https://example.com", headers: {} }), /Метод/);
  await assert.rejects(call("http:request", { method: "GET", url: "https://u:p@example.com", headers: {} }), /адресе/);

  // Clipboard clear only when still ours
  await call("copySecret", "s3cret", 0.05);
  assert.equal(clip, "s3cret");
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(clip, "", "clipboard cleared");
  await call("copySecret", "s3cret", 0.05);
  clip = "user copied something else";
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(clip, "user copied something else", "foreign clipboard untouched");

  // Protocol: path traversal blocked, CSP present, SPA fallback
  const dist = path.join(__dirname, "..", "dist");
  assert.ok(fs.existsSync(path.join(dist, "index.html")), "First build dist with npm run build, or use npm run check.");
  {
    const ok = await protocolHandler({ url: "app://pandora/index.html", method: "GET" });
    assert.equal(ok.status, 200);
    assert.match(ok.headers.get("content-security-policy"), /script-src 'self' 'wasm-unsafe-eval'/);
    const trav = await protocolHandler({ url: "app://pandora/..%2F..%2Fpackage.json", method: "GET" });
    assert.equal(trav.status, 403);
    const other = await protocolHandler({ url: "app://evil/index.html", method: "GET" });
    assert.equal(other.status, 404);
  }

  await assert.rejects(call("openExternal", "javascript:alert(1)"), /не поддерживается/);
  await call("setScreenProtection", true);
  assert.equal(FakeWindow.last.protected, true);
  // The native icon adapter receives only a DNS host, never a user URL, and does not follow redirects.
  const { Readable } = require("node:stream");
  const { EventEmitter } = require("node:events");
  const { fetchIcon, identify, publicAddress } = require("../electron/favicon.cjs");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7zRswAAAAASUVORK5CYII=", "base64");
  assert.equal(identify(png, "text/html"), null);
  assert.equal(identify(Buffer.alloc(130 * 1024), "image/png"), null);
  assert.equal(publicAddress({ family: 4, address: "127.0.0.1" }), false);
  assert.equal(publicAddress({ family: 6, address: "fe80::1" }), false);
  const onlyPublic = async () => [{ address: "93.184.216.34", family: 4 }];
  const icon = await fetchIcon("microsoft.com", {
    lookup: onlyPublic,
    request(options, cb) {
      assert.deepEqual(Object.keys(options.headers), ["Accept"]);
      assert.equal(options.hostname, "microsoft.com");
      assert.equal(options.path, "/favicon.ico");
      assert.equal(options.port, 443);
      assert.equal(options.rejectUnauthorized, true);
      const req = new EventEmitter();
      req.end = () => cb(Object.assign(Readable.from([png]), { headers: { "content-type": "image/png" }, statusCode: 200, complete: true }));
      return req;
    },
  });
  assert.equal(icon, "data:image/png;base64," + png.toString("base64"));
  assert.equal(await fetchIcon("microsoft.com", { lookup: async () => [{ address: "10.0.0.1", family: 4 }], request: () => assert.fail("No network") }), null);

  // Quit must not clear content copied from any other application.
  await call("copySecret", "test-owned", 30);
  clip = "unrelated clipboard";
  appEvents.get("before-quit")();
  assert.equal(clip, "unrelated clipboard");
  await call("copySecret", "same plain text", 30);
  formats = ["text/plain", "text/html"];
  appEvents.get("before-quit")();
  assert.equal(clip, "same plain text", "must not clear a later rich-text copy");
  await call("copySecret", "not available", 30);
  denied = true;
  appEvents.get("before-quit")();
  assert.equal(clip, "not available", "must not clear content with inaccessible formats");
  await call("copySecret", "formats still unavailable", 30);
  denied = false;
  appEvents.get("before-quit")();
  assert.equal(clip, "formats still unavailable", "missing evidence on copy never grants ownership");
  await call("copySecret", "older timer", 0.05);
  await call("copySecret", "no timer", 0);
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(clip, "no timer", "zero seconds cancels the previous timer");
  await call("copySecret", "test-owned", 30);
  appEvents.get("before-quit")();
  assert.equal(clip, "");
  console.log("electron main: all checks passed");
  const actual = fs.realpathSync(tmp);
  assert.equal(path.dirname(actual), fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(actual), /^pandora-main-[0-9a-zA-Z]+$/);
  fs.rmSync(actual, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 });
})().catch((e) => { console.error(e); process.exit(1); });
