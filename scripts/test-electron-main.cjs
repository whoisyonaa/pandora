/* Exercises electron/main.cjs IPC handlers with a fake "electron" module (no Electron binary needed). */
"use strict";
const Module = require("node:module");
const os = require("node:os");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pandora-main-"));
const handlers = new Map();
let protocolHandler = null;
const mainFrame = { url: "app://pandora/index.html" };
const webContents = { mainFrame, send() {}, on() {}, setWindowOpenHandler() {} };
class FakeWindow {
  constructor() { this.webContents = webContents; FakeWindow.last = this; }
  removeMenu() {} once() {} on() {} maximize() {} loadURL() { return Promise.resolve(); }
  setContentProtection(v) { this.protected = v; } setTitleBarOverlay() {} setBackgroundColor() {}
}
let clip = "";
const fake = {
  app: {
    setAppUserModelId() {}, setName() {}, requestSingleInstanceLock: () => true, on() {}, isPackaged: false,
    getPath: (n) => (n === "userData" ? tmp : tmp), getVersion: () => "1.0.0",
    whenReady: () => ({ then: (fn) => { readyFn = fn; } }), quit() {},
  },
  BrowserWindow: FakeWindow,
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on: (ch, fn) => handlers.set(ch, fn) },
  protocol: { registerSchemesAsPrivileged() {}, handle: (s, fn) => { protocolHandler = fn; } },
  net: { fetch: async (url) => new Response(fs.readFileSync(new URL(url)), { status: 200 }) },
  session: { defaultSession: { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setSpellCheckerEnabled() {}, on() {} } },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from("DPAPI:" + s),
    decryptString: (b) => { const s = b.toString(); if (!s.startsWith("DPAPI:")) throw new Error("bad"); return s.slice(6); },
  },
  clipboard: { writeText: (t) => { clip = t; }, readText: () => clip, clear: () => { clip = ""; } },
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
  readyFn(); // creates window + protocol
  // Untrusted sender is rejected
  await assert.rejects(handlers.get("vault:read")({ sender: webContents, senderFrame: { url: "file:///x" } }), /Недоверенный/);
  await assert.rejects(handlers.get("vault:read")({ sender: webContents, senderFrame: { url: "https://evil.example" } }), /Недоверенный/);

  // Vault write/read, refuses non-vault text, removes 0.x auth file
  fs.writeFileSync(path.join(tmp, "device-auth.json"), "{\"encryptedMasterPassword\":\"x\"}");
  assert.equal(await call("vault:read"), null);
  await assert.rejects(call("vault:write", "{\"hello\":1}"), /не файл хранилища/);
  const v1 = JSON.stringify({ format: "pandora-vault", version: 2, n: 1 });
  const v2 = JSON.stringify({ format: "pandora-vault", version: 2, n: 2 });
  await Promise.all([call("vault:write", v1), call("vault:write", v2)]);
  assert.equal(await call("vault:read"), v2, "serialized writes keep the last one");
  assert.equal(fs.existsSync(path.join(tmp, "device-auth.json")), false, "0.x auth file removed");
  const backups = await call("vault:backups");
  assert.equal(backups.length, 1);
  assert.equal(await call("vault:readBackup", backups[0].name), v1);
  await assert.rejects(call("vault:readBackup", "../vault.pdv"), /Некорректное/);
  assert.equal(fs.readdirSync(tmp).filter((f) => f.endsWith(".tmp")).length, 0, "no tmp leftovers");

  // PIN quick unlock
  const key = Buffer.alloc(32, 7).toString("base64");
  await assert.rejects(call("unlock:enrollPin", key, "kid", "1234"), /6–12/);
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
  if (fs.existsSync(path.join(dist, "index.html"))) {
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
  console.log("electron main: all checks passed");
  fs.rmSync(tmp, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
