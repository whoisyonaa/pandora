"use strict";
/**
 * Pandora 1.0 — Electron main process.
 *
 * Security model
 *  - The UI is served from a custom privileged scheme (app://pandora) with a strict CSP; no file:// pages
 *    except the hidden legacy bridge that reads the 0.x localStorage vault.
 *  - Renderer: sandbox, contextIsolation, no node, no webviews, no navigation, no new windows, no permissions.
 *  - Every IPC handler checks that the sender is the main frame of app://pandora.
 *  - The vault file is written atomically (tmp + fsync + rename) with rotating backups.
 *  - Quick unlock stores the *vault key* (never the master password) wrapped with scrypt(PIN) and then DPAPI
 *    (safeStorage). Five wrong PINs wipe the blob.
 */
const { app, BrowserWindow, ipcMain, protocol, net, session, safeStorage, clipboard, dialog, shell, powerMonitor, nativeTheme } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const APP_ID = "com.pandora.passwords";
const SCHEME = "app";
const HOST = "pandora";
const ORIGIN = `${SCHEME}://${HOST}`;
const LEGACY_KEY = "pandora.encryptedVault.v1";
const MAX_VAULT_BYTES = 64 * 1024 * 1024;
const BACKUP_KEEP = 5;
const BACKUP_MIN_INTERVAL_MS = 15 * 60 * 1000;
const PIN_ATTEMPTS = 5;
const SCRYPT = { N: 1 << 16, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

app.setAppUserModelId(APP_ID);
// Same productName → same userData folder as 0.x, so the legacy localStorage and the old auth file are found.
app.setName("Pandora");

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, codeCache: true } },
]);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
}

/** @type {BrowserWindow | null} */
let mainWindow = null;

const userData = () => app.getPath("userData");
const vaultPath = () => path.join(userData(), "vault.pdv");
const backupDir = () => path.join(userData(), "backups");
const unlockPath = () => path.join(userData(), "quick-unlock.v2.json");
const legacyAuthPath = () => path.join(userData(), "device-auth.json");
const windowStatePath = () => path.join(userData(), "window.json");
const distDir = () => path.join(__dirname, "..", "dist");

/* ---------------------------------------------------------------- helpers */

function assertSender(event) {
  const frame = event.senderFrame;
  if (!frame || frame !== event.sender.mainFrame) throw new Error("Недоверенный источник.");
  let url;
  try {
    url = new URL(frame.url);
  } catch {
    throw new Error("Недоверенный источник.");
  }
  if (url.protocol !== `${SCHEME}:` || url.host !== HOST) throw new Error("Недоверенный источник.");
  if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("Недоверенный источник.");
}

function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    assertSender(event);
    return fn(...args);
  });
}

function str(value, max = 4096) {
  if (typeof value !== "string" || value.length > max) throw new Error("Некорректные данные.");
  return value;
}

async function atomicWrite(file, text) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const fh = await fsp.open(tmp, "w", 0o600);
  try {
    await fh.writeFile(text, "utf8");
    await fh.sync();
  } finally {
    await fh.close();
  }
  // Antivirus and indexers on Windows sometimes hold the target for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(tmp, file);
      return;
    } catch (error) {
      if (attempt >= 5 || !["EPERM", "EBUSY", "EACCES"].includes(error.code)) {
        await fsp.rm(tmp, { force: true }).catch(() => undefined);
        throw error;
      }
      await new Promise((r) => setTimeout(r, 60 * (attempt + 1)));
    }
  }
}

async function readIfExists(file) {
  try {
    return await fsp.readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

/* ---------------------------------------------------------------- vault file */

function looksLikeVault(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" && value.format === "pandora-vault" && value.version === 2;
  } catch {
    return false;
  }
}

async function listBackups() {
  try {
    const names = await fsp.readdir(backupDir());
    const items = [];
    for (const name of names) {
      if (!/^vault-\d{8}T\d{6}Z(-\d+)?\.pdv$/.test(name)) continue;
      const stat = await fsp.stat(path.join(backupDir(), name));
      items.push({ name, at: stat.mtime.toISOString() });
    }
    return items.sort((a, b) => b.at.localeCompare(a.at));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function rotateBackup() {
  const current = await readIfExists(vaultPath());
  if (!current || !looksLikeVault(current)) return;
  const backups = await listBackups();
  if (backups[0] && Date.now() - Date.parse(backups[0].at) < BACKUP_MIN_INTERVAL_MS) return;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  let name = `vault-${stamp}.pdv`;
  if (backups.some((b) => b.name === name)) name = `vault-${stamp}-${Date.now() % 1000}.pdv`;
  await atomicWrite(path.join(backupDir(), name), current);
  for (const old of (await listBackups()).slice(BACKUP_KEEP)) {
    await fsp.rm(path.join(backupDir(), old.name), { force: true }).catch(() => undefined);
  }
}

let writeChain = Promise.resolve();

handle("vault:read", () => readIfExists(vaultPath()));

handle("vault:write", (text) => {
  str(text, MAX_VAULT_BYTES);
  if (!looksLikeVault(text)) throw new Error("Отказ: это не файл хранилища Pandora 1.0.");
  // Serialize writes in the main process too, so two renderer calls can never interleave on disk.
  const job = writeChain.then(async () => {
    await rotateBackup().catch(() => undefined);
    await atomicWrite(vaultPath(), text);
    const back = await fsp.readFile(vaultPath(), "utf8");
    if (back !== text) throw new Error("Файл записался с ошибкой. Данные не потеряны: попробуйте ещё раз.");
    // The 0.x quick-unlock file held the master password (DPAPI). Once a 1.0 vault exists it is useless and risky.
    await fsp.rm(legacyAuthPath(), { force: true }).catch(() => undefined);
  });
  writeChain = job.catch(() => undefined);
  return job;
});

handle("vault:backups", () => listBackups());

handle("vault:readBackup", (name) => {
  str(name, 64);
  if (!/^vault-\d{8}T\d{6}Z(-\d+)?\.pdv$/.test(name)) throw new Error("Некорректное имя копии.");
  return fsp.readFile(path.join(backupDir(), name), "utf8");
});

/* ---------------------------------------------------------------- legacy (0.x) vault */

/**
 * Pandora 0.x stored its vault in localStorage of the file:// origin. We open an invisible, sandboxed file:// page
 * in the same default session and read or remove that single key. No preload, no node, nothing else runs there.
 */
async function withLegacyPage(script) {
  const win = new BrowserWindow({
    show: false,
    width: 200,
    height: 200,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, devTools: false },
  });
  try {
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    await win.loadFile(path.join(__dirname, "legacy-bridge.html"));
    return await win.webContents.executeJavaScript(script, true);
  } finally {
    win.destroy();
  }
}

handle("legacy:read", async () => {
  const value = await withLegacyPage(`localStorage.getItem(${JSON.stringify(LEGACY_KEY)})`).catch(() => null);
  return typeof value === "string" && value.length <= MAX_VAULT_BYTES ? value : null;
});

handle("legacy:clear", async () => {
  await withLegacyPage(
    `(() => { for (const k of Object.keys(localStorage)) if (k.startsWith("pandora.")) localStorage.removeItem(k); return true; })()`,
  );
  await fsp.rm(legacyAuthPath(), { force: true }).catch(() => undefined);
});

/* ---------------------------------------------------------------- quick unlock (PIN) */

function scryptKey(pin, salt) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(pin.normalize("NFKC"), salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

function readUnlock() {
  try {
    const raw = JSON.parse(fs.readFileSync(unlockPath(), "utf8"));
    if (raw && raw.v === 2 && typeof raw.blob === "string") return raw;
  } catch {
    /* absent or damaged */
  }
  return null;
}

async function writeUnlock(state) {
  await atomicWrite(unlockPath(), JSON.stringify(state));
}

async function wipeUnlock() {
  const file = unlockPath();
  try {
    const size = fs.statSync(file).size;
    fs.writeFileSync(file, crypto.randomBytes(Math.max(size, 64)));
  } catch {
    /* nothing to overwrite */
  }
  await fsp.rm(file, { force: true });
}

function validPin(pin) {
  return typeof pin === "string" && /^\d{6,12}$/.test(pin);
}

handle("unlock:status", async () => {
  const state = readUnlock();
  return {
    pin: Boolean(state),
    biometric: false,
    biometricAvailable: false,
    attemptsLeft: state ? PIN_ATTEMPTS - state.failures : PIN_ATTEMPTS,
    keyId: state ? state.keyId : null,
  };
});

handle("unlock:enrollPin", async (key, keyId, pin) => {
  str(key, 128);
  str(keyId, 128);
  if (!validPin(pin)) throw new Error("PIN должен состоять из 6–12 цифр.");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Защищённое хранилище Windows недоступно.");
  const raw = Buffer.from(key, "base64");
  if (raw.length !== 32) throw new Error("Некорректный ключ.");
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const kek = await scryptKey(pin, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", kek, iv);
  cipher.setAAD(Buffer.from(`pandora/quick-unlock/${keyId}`));
  const wrapped = Buffer.concat([cipher.update(raw), cipher.final(), cipher.getAuthTag()]);
  kek.fill(0);
  raw.fill(0);
  const inner = JSON.stringify({ salt: salt.toString("base64"), iv: iv.toString("base64"), wrapped: wrapped.toString("base64") });
  const blob = safeStorage.encryptString(inner).toString("base64");
  await writeUnlock({ v: 2, keyId, blob, failures: 0 });
});

handle("unlock:unlockPin", async (pin) => {
  const state = readUnlock();
  if (!state) throw new Error("Быстрый вход не настроен.");
  if (!validPin(pin)) return { attemptsLeft: PIN_ATTEMPTS - state.failures };
  let inner;
  try {
    inner = JSON.parse(safeStorage.decryptString(Buffer.from(state.blob, "base64")));
  } catch {
    await wipeUnlock();
    throw new Error("Данные быстрого входа повреждены. Войдите по мастер-паролю.");
  }
  const kek = await scryptKey(pin, Buffer.from(inner.salt, "base64"));
  try {
    const data = Buffer.from(inner.wrapped, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", kek, Buffer.from(inner.iv, "base64"));
    decipher.setAAD(Buffer.from(`pandora/quick-unlock/${state.keyId}`));
    decipher.setAuthTag(data.subarray(data.length - 16));
    const raw = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
    if (state.failures) await writeUnlock({ ...state, failures: 0 });
    const key = raw.toString("base64");
    raw.fill(0);
    return { key, keyId: state.keyId, attemptsLeft: PIN_ATTEMPTS };
  } catch {
    const failures = state.failures + 1;
    if (failures >= PIN_ATTEMPTS) {
      await wipeUnlock();
      return { attemptsLeft: 0 };
    }
    await writeUnlock({ ...state, failures });
    return { attemptsLeft: PIN_ATTEMPTS - failures };
  } finally {
    kek.fill(0);
  }
});

handle("unlock:enrollBiometric", () => {
  throw new Error("Биометрия на компьютере пока не поддерживается.");
});
handle("unlock:unlockBiometric", () => {
  throw new Error("Биометрия на компьютере пока не поддерживается.");
});
handle("unlock:disableBiometric", () => undefined);
handle("unlock:clear", () => wipeUnlock());

/* ---------------------------------------------------------------- network (WebDAV) */

const ALLOWED_METHODS = new Set(["GET", "PUT", "HEAD", "PROPFIND", "MKCOL"]);
const ALLOWED_HEADERS = new Set(["authorization", "content-type", "depth", "if-match", "if-none-match", "accept"]);

handle("http:request", async (request) => {
  if (!request || typeof request !== "object") throw new Error("Некорректный запрос.");
  const method = str(request.method, 16);
  if (!ALLOWED_METHODS.has(method)) throw new Error("Метод запрещён.");
  const url = new URL(str(request.url, 2048));
  if (url.protocol !== "https:") throw new Error("Разрешены только адреса https://");
  if (url.username || url.password) throw new Error("Логин и пароль не указывают в адресе.");
  const headers = {};
  for (const [k, v] of Object.entries(request.headers || {})) {
    if (ALLOWED_HEADERS.has(k.toLowerCase())) headers[k] = str(v, 8192);
  }
  const body = request.body === undefined ? undefined : str(request.body, MAX_VAULT_BYTES);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await net.fetch(url.toString(), {
      method,
      headers,
      body,
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text();
    const out = {};
    res.headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return { status: res.status, body: text.slice(0, MAX_VAULT_BYTES), headers: out };
  } catch (error) {
    throw new Error(error.name === "AbortError" ? "Сервер не ответил за 30 секунд." : `Нет связи с сервером: ${error.message}`);
  } finally {
    clearTimeout(timer);
  }
});

/* ---------------------------------------------------------------- clipboard, screen, files, links */

let clipboardTimer = null;
handle("copySecret", (text, seconds) => {
  str(text, 100_000);
  clipboard.writeText(text);
  if (clipboardTimer) clearTimeout(clipboardTimer);
  const s = Number(seconds);
  if (s > 0) {
    clipboardTimer = setTimeout(() => {
      clipboardTimer = null;
      if (clipboard.readText() === text) clipboard.clear();
    }, Math.min(s, 600) * 1000);
  }
});

handle("setScreenProtection", (enabled) => {
  mainWindow?.setContentProtection(Boolean(enabled));
});

handle("saveExport", async (fileName, text) => {
  str(fileName, 200);
  str(text, MAX_VAULT_BYTES);
  const safeName = fileName.replace(/[\\/:*?"<>|]/g, "_");
  const ext = path.extname(safeName).slice(1) || "txt";
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: path.join(app.getPath("downloads"), safeName),
    filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
  });
  if (result.canceled || !result.filePath) return "cancelled";
  await atomicWrite(result.filePath, text);
  return "saved";
});

handle("openExternal", async (url) => {
  const target = new URL(str(url, 2048));
  if (target.protocol !== "https:" && target.protocol !== "http:") throw new Error("Ссылка не поддерживается.");
  await shell.openExternal(target.toString());
});

ipcMain.on("setTitleBarTheme", (event, theme) => {
  try {
    assertSender(event);
  } catch {
    return;
  }
  applyTitleBarTheme(theme === "light" ? "light" : "dark");
});

function applyTitleBarTheme(theme) {
  if (!mainWindow || process.platform !== "win32") return;
  const light = theme === "light";
  mainWindow.setTitleBarOverlay({ color: light ? "#f5f5f3" : "#0c0c0d", symbolColor: light ? "#18181b" : "#ececee", height: 46 });
  mainWindow.setBackgroundColor(light ? "#f5f5f3" : "#0c0c0d");
}

/* ---------------------------------------------------------------- protocol */

function registerAppProtocol() {
  protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.host !== HOST || request.method !== "GET") return new Response("Not found", { status: 404 });
    let rel = decodeURIComponent(url.pathname);
    if (rel === "/" || rel === "") rel = "/index.html";
    const root = distDir();
    const file = path.normalize(path.join(root, rel));
    if (file !== root && !file.startsWith(root + path.sep)) return new Response("Forbidden", { status: 403 });
    let target = file;
    if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) target = path.join(root, "index.html");
    const res = await net.fetch(pathToFileURL(target).toString());
    const headers = new Headers(res.headers);
    headers.set("Content-Security-Policy", CSP);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Referrer-Policy", "no-referrer");
    headers.set("Cache-Control", "no-store");
    if (target.endsWith(".wasm")) headers.set("Content-Type", "application/wasm");
    return new Response(res.body, { status: res.status, headers });
  });
}

/* ---------------------------------------------------------------- window */

function readWindowState() {
  try {
    const s = JSON.parse(fs.readFileSync(windowStatePath(), "utf8"));
    if (Number.isFinite(s.width) && Number.isFinite(s.height)) return s;
  } catch {
    /* default */
  }
  return { width: 1240, height: 800 };
}

function iconPath() {
  return app.isPackaged ? path.join(process.resourcesPath, "icon.ico") : path.join(__dirname, "..", "build", "icon.ico");
}

function createWindow() {
  const state = readWindowState();
  const dark = nativeTheme.shouldUseDarkColors;
  mainWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: 820,
    minHeight: 560,
    show: false,
    title: "Pandora",
    icon: iconPath(),
    backgroundColor: dark ? "#0c0c0d" : "#f5f5f3",
    titleBarStyle: "hidden",
    titleBarOverlay: { color: dark ? "#0c0c0d" : "#f5f5f3", symbolColor: dark ? "#ececee" : "#18181b", height: 46 },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: false,
      spellcheck: false,
      devTools: !app.isPackaged,
      safeDialogs: true,
      navigateOnDragDrop: false,
      additionalArguments: [`--pandora-version=${app.getVersion()}`],
    },
  });
  if (state.maximized) mainWindow.maximize();
  mainWindow.removeMenu();
  mainWindow.once("ready-to-show", () => mainWindow?.show());

  const wc = mainWindow.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    try {
      const target = new URL(url);
      if (target.protocol === "https:" || target.protocol === "http:") void shell.openExternal(target.toString());
    } catch {
      /* ignore */
    }
    return { action: "deny" };
  });
  wc.on("will-navigate", (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });
  wc.on("will-redirect", (event, url) => {
    if (!url.startsWith(`${ORIGIN}/`)) event.preventDefault();
  });
  wc.on("will-attach-webview", (event) => event.preventDefault());

  const saveState = () => {
    if (!mainWindow || mainWindow.isMinimized()) return;
    const b = mainWindow.getNormalBounds();
    fs.writeFile(windowStatePath(), JSON.stringify({ ...b, maximized: mainWindow.isMaximized() }), () => undefined);
  };
  mainWindow.on("close", saveState);
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadURL(`${ORIGIN}/index.html`);
}

function sendLock() {
  mainWindow?.webContents.send("system:lock");
}

app.whenReady().then(() => {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((_wc, permission, callback) => callback(permission === "clipboard-sanitized-write"));
  ses.setPermissionCheckHandler((_wc, permission) => permission === "clipboard-sanitized-write");
  ses.setSpellCheckerEnabled(false);
  ses.on("will-download", (event) => event.preventDefault());

  registerAppProtocol();
  createWindow();

  powerMonitor.on("lock-screen", sendLock);
  powerMonitor.on("suspend", sendLock);
  powerMonitor.on("user-did-resign-active", sendLock);
});

app.on("web-contents-created", (_e, contents) => {
  contents.on("will-attach-webview", (event) => event.preventDefault());
});

app.on("before-quit", () => {
  if (clipboardTimer) {
    clearTimeout(clipboardTimer);
    clipboardTimer = null;
    clipboard.clear();
  }
});

app.on("window-all-closed", () => app.quit());
