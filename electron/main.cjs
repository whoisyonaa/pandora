"use strict";
/**
 * Pandora 1.1 — Electron main process.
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

const { fetchIcon } = require("./favicon.cjs");
const { RELEASE_API, canRemoveKoofrCanary } = require("./network-policy.cjs");
const preview = require("../package.json").pandoraPreview === true;
// A packaged build can verify just its first screen without UI, input data,
// selected paths or IPC extensions. It never opens an existing profile.
const selfCheck = app.isPackaged && (process.argv.includes("--pandora-package-check") ||
  (preview && process.argv.includes("--pandora-preview-check")));
const checkDir = selfCheck ? fs.mkdtempSync(path.join(require("node:os").tmpdir(), "pandora-clean-check-")) : null;
if (checkDir) {
  for (const name of ["appData", "userData", "sessionData", "temp", "logs", "crashDumps", "downloads"]) {
    const dir = path.join(checkDir, name);
    fs.mkdirSync(dir);
    app.setPath(name, dir);
  }
  app.commandLine.appendSwitch("disable-background-networking");
  app.commandLine.appendSwitch("disable-component-update");
}
const APP_ID = preview ? "com.pandora.passwords.preview" : "com.pandora.passwords";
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
  "worker-src 'self'",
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
app.setName(preview ? "Pandora Preview" : "Pandora");
if (preview && !checkDir) {
  const location = path.join(app.getPath("appData"), "Pandora Preview");
  fs.mkdirSync(location, { recursive: true });
  app.setPath("userData", location);
  app.setPath("sessionData", location);
}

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

async function atomicWrite(file, text, beforeRename) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  const fh = await fsp.open(tmp, "wx", 0o600);
  try {
    try {
      await fh.writeFile(text, "utf8");
      await fh.sync();
    } finally {
      await fh.close();
    }
    if (await fsp.readFile(tmp, "utf8") !== text) throw new Error("Проверка временной записи не пройдена");
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
  // Antivirus and indexers on Windows sometimes hold the target for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      if (beforeRename) await beforeRename();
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

async function readIfExists(file, encoding = "utf8") {
  try {
    const info = await fsp.stat(file);
    if (info.size > MAX_VAULT_BYTES) throw new Error("Размер хранилища превышает 64 МиБ.");
    return await fsp.readFile(file, encoding);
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

// The critical section is shared by every renderer. Check the actual bytes
// before staging and again just before each rename (including Windows retries).
async function confirmedFile(expected) {
  const raw = await readIfExists(vaultPath(), null);
  const current = raw === null ? "missing" : crypto.createHash("sha256").update(raw).digest("hex");
  if (expected !== current) throw new Error("Основной файл изменился. Повторите чтение перед записью");
  return raw;
}

async function stageBackup(preserveCurrent, expected) {
  const raw = await confirmedFile(expected);
  const current = raw === null ? null : raw.toString("utf8");
  if (current === null || (!preserveCurrent && !looksLikeVault(current))) return [];
  const backups = await listBackups();
  const age = backups[0] ? Date.now() - Date.parse(backups[0].at) : Infinity;
  if (!preserveCurrent && age >= 0 && age < BACKUP_MIN_INTERVAL_MS) return [];
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  let name = `vault-${stamp}.pdv`;
  while (backups.some((b) => b.name === name)) name = `vault-${stamp}-${crypto.randomInt(100000000)}.pdv`;
  const target = path.join(backupDir(), name);
  await atomicWrite(target, current);
  if (await readIfExists(target) !== current) throw new Error("Не удалось проверить резервную копию. Основной файл не изменён");
  // Never prune the just-created copy, even when the clock moved back.
  // Keep all prior versions until the new main file is confirmed.
  return backups.slice(BACKUP_KEEP - 1);
}

let writeChain = Promise.resolve();

handle("vault:read", () => readIfExists(vaultPath()));

handle("vault:write", (text, preserveCurrent = false, expected) => {
  str(text, MAX_VAULT_BYTES);
  if (Buffer.byteLength(text, "utf8") > MAX_VAULT_BYTES) throw new Error("Размер хранилища превышает 64 МиБ.");
  if (!looksLikeVault(text)) throw new Error("Отказ: это не файл хранилища Pandora.");
  // Serialize writes in the main process too, so two renderer calls can never interleave on disk.
  const job = writeChain.then(async () => {
    const prune = await stageBackup(preserveCurrent === true, expected);
    await atomicWrite(vaultPath(), text, () => confirmedFile(expected));
    const back = await fsp.readFile(vaultPath(), "utf8");
    if (back !== text) throw new Error("Не удалось подтвердить запись. Проверьте последнюю копию.");
    for (const old of prune) {
      await fsp.rm(path.join(backupDir(), old.name), { force: true }).catch(() => undefined);
    }
    // The 0.x quick-unlock file held the master password (DPAPI). Once a 1.0 vault exists it is useless and risky.
    await fsp.rm(legacyAuthPath(), { force: true }).catch(() => undefined);
  });
  writeChain = job.catch(() => undefined);
  return job;
});

handle("vault:backups", () => listBackups());

handle("vault:readBackup", async (name) => {
  str(name, 64);
  if (!/^vault-\d{8}T\d{6}Z(-\d+)?\.pdv$/.test(name)) throw new Error("Некорректное имя копии.");
  const text = await readIfExists(path.join(backupDir(), name));
  if (text === null) throw new Error("Копия больше не найдена. Обновите список");
  return text;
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
  const value = await withLegacyPage(`localStorage.getItem(${JSON.stringify(LEGACY_KEY)})`);
  if (value === null) return null;
  if (typeof value !== "string" || Buffer.byteLength(value, "utf8") > MAX_VAULT_BYTES)
    throw new Error("Не удалось проверить хранилище Pandora 0.x");
  return value;
});

handle("legacy:clear", async (digest) => {
  if (typeof digest !== "string" || !/^[a-f0-9]{64}$/.test(digest)) throw new Error("Нет подтверждения переноса");
  const completed = await withLegacyPage(`(async () => {
    const key = ${JSON.stringify(LEGACY_KEY)};
    const text = localStorage.getItem(key);
    if (!text) return false;
    const bytes = new TextEncoder().encode(text);
    const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const hash = Array.from(sum, b => b.toString(16).padStart(2, "0")).join("");
    if (hash !== ${JSON.stringify(digest)} || localStorage.getItem(key) !== text) return false;
    for (const name of ["pandora.syncDeviceId.v1", "pandora.debugLog.v1", "pandora.biometricUnlock.v1", "pandora.theme.v1"]) {
      localStorage.removeItem(name);
    }
    localStorage.removeItem(key);
    return localStorage.getItem(key) === null;
  })()`);
  if (!completed) throw new Error("Копия изменилась. Удаление отменено");
  await fsp.rm(legacyAuthPath(), { force: true });
});

/* -------------------------------------------------------- device-local quick unlock */

function scryptKey(pin, salt) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(pin, salt, 32, SCRYPT, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

function secureStorageReady() {
  return safeStorage.isEncryptionAvailable() &&
    !(process.platform === "linux" && safeStorage.getSelectedStorageBackend?.() === "basic_text");
}

function readUnlock() {
  if (!secureStorageReady()) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(unlockPath(), "utf8"));
    if (![2, 3].includes(raw?.v) || typeof raw.blob !== "string" || raw.blob.length > 8192) return null;
    const inner = JSON.parse(safeStorage.decryptString(Buffer.from(raw.blob, "base64")));
    // 1.0 stored a DPAPI-protected box and a separate counter. Upgrade on the next attempt.
    const state = raw.v === 2 ? { ...inner, keyId: raw.keyId, failures: raw.failures } : inner;
    if (typeof state.keyId !== "string" || !state.keyId || state.keyId.length > 100 ||
        !Number.isInteger(state.failures) || state.failures < 0 || state.failures >= PIN_ATTEMPTS ||
        Buffer.from(state.iv, "base64").length !== 12 || Buffer.from(state.salt, "base64").length !== 16 ||
        Buffer.from(state.wrapped, "base64").length !== 48) return null;
    return state;
  } catch {
    return null;
  }
}

async function writeUnlock(state) {
  if (!secureStorageReady()) throw new Error("Защищённое хранилище ОС недоступно.");
  const blob = safeStorage.encryptString(JSON.stringify(state)).toString("base64");
  await atomicWrite(unlockPath(), JSON.stringify({ v: 3, blob }));
}

async function wipeUnlock() {
  await fsp.rm(unlockPath(), { force: true });
}

// One attempt at a time, including enrollment and revocation.
let unlockChain = Promise.resolve();
function secureHandle(name, fn) {
  handle(name, (...args) => {
    const work = unlockChain.then(() => fn(...args));
    unlockChain = work.catch(() => undefined);
    return work;
  });
}

const validPin = (pin) => typeof pin === "string" && /^\d{4,12}$/.test(pin);

secureHandle("unlock:status", () => {
  const state = readUnlock();
  return {
    pin: !!state, biometric: false, biometricAvailable: false,
    attemptsLeft: state ? PIN_ATTEMPTS - state.failures : PIN_ATTEMPTS, keyId: state?.keyId ?? null,
  };
});

secureHandle("unlock:enrollPin", async (key, keyId, pin) => {
  str(key, 128);
  str(keyId, 100);
  if (!validPin(pin)) throw new Error("PIN должен состоять из 4–12 цифр.");
  if (!secureStorageReady()) throw new Error("Защищённое хранилище ОС недоступно.");
  const raw = Buffer.from(key, "base64");
  if (raw.length !== 32 || !keyId) throw new Error("Некорректный ключ.");
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  let kek;
  try {
    kek = await scryptKey(pin, salt);
    const cipher = crypto.createCipheriv("aes-256-gcm", kek, iv);
    cipher.setAAD(Buffer.from("pandora/quick-unlock/" + keyId));
    const wrapped = Buffer.concat([cipher.update(raw), cipher.final(), cipher.getAuthTag()]);
    await writeUnlock({ keyId, salt: salt.toString("base64"), iv: iv.toString("base64"), wrapped: wrapped.toString("base64"), failures: 0 });
  } finally {
    kek?.fill(0);
    raw.fill(0);
  }
});

secureHandle("unlock:unlockPin", async (pin) => {
  const state = readUnlock();
  if (!state) throw new Error("Быстрый вход недоступен. Войдите по мастер-паролю.");
  if (!validPin(pin)) throw new Error("PIN должен состоять из 4–12 цифр.");
  const failures = state.failures + 1;
  // Charge an attempt *before* computing the key. A crash never grants an extra attempt.
  await writeUnlock({ ...state, failures });
  let kek;
  let raw;
  try {
    kek = await scryptKey(pin, Buffer.from(state.salt, "base64"));
    const data = Buffer.from(state.wrapped, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", kek, Buffer.from(state.iv, "base64"));
    decipher.setAAD(Buffer.from("pandora/quick-unlock/" + state.keyId));
    decipher.setAuthTag(data.subarray(data.length - 16));
    try {
      raw = Buffer.concat([decipher.update(data.subarray(0, data.length - 16)), decipher.final()]);
    } catch {
      if (failures >= PIN_ATTEMPTS) await wipeUnlock();
      return { attemptsLeft: Math.max(0, PIN_ATTEMPTS - failures) };
    }
    await writeUnlock({ ...state, failures: 0 });
    return { key: raw.toString("base64"), keyId: state.keyId, attemptsLeft: PIN_ATTEMPTS };
  } finally {
    raw?.fill(0);
    kek?.fill(0);
  }
});

handle("unlock:enrollBiometric", () => {
  throw new Error("Биометрия на компьютере пока не поддерживается.");
});
handle("unlock:unlockBiometric", () => {
  throw new Error("Биометрия на компьютере пока не поддерживается.");
});
handle("unlock:disableBiometric", () => undefined);
secureHandle("unlock:clear", () => wipeUnlock());
handle("favicon:get", (host) => fetchIcon(host));

/* ---------------------------------------------------------------- network (WebDAV) */

const ALLOWED_METHODS = new Set(["GET", "PUT", "HEAD", "PROPFIND", "MKCOL", "DELETE"]);
const ALLOWED_HEADERS = new Set(["authorization", "content-type", "depth", "if-match", "if-none-match", "accept", "cache-control", "pragma"]);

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
  if (method === "DELETE" && !canRemoveKoofrCanary(url, headers, body)) throw new Error("Метод запрещён.");
  const update = url.href === RELEASE_API;
  if (update && (method !== "GET" || body !== undefined ||
      Object.keys(headers).some((key) => !["accept", "cache-control"].includes(key.toLowerCase()))))
    throw new Error("Метод запрещён.");
  const limit = update ? 512 * 1024 : MAX_VAULT_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), update ? 10_000 : 30_000);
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
    if (Number(res.headers.get("content-length") || 0) > limit) {
      controller.abort();
      throw new Error("Снимок слишком большой");
    }
    let size = 0;
    const chunks = [];
    if (res.body) {
      for await (const chunk of res.body) {
        size += chunk.byteLength;
        if (size > limit) {
          controller.abort();
          throw new Error("Снимок слишком большой");
        }
        chunks.push(Buffer.from(chunk));
      }
    }
    const text = Buffer.concat(chunks, size).toString("utf8");
    const out = {};
    res.headers.forEach((value, key) => {
      out[key.toLowerCase()] = value;
    });
    return { status: res.status, body: text, headers: out };
  } catch (error) {
    throw new Error(error.name === "AbortError" ? "Сервер не ответил вовремя." : "Нет связи с сервером.");
  } finally {
    clearTimeout(timer);
  }
});

/* ---------------------------------------------------------------- clipboard, screen, files, links */

let clipboardTimer = null;
let clipboardClaim = null;
const digest = (value) => crypto.createHash("sha256").update(value).digest("hex");
function formatSignature() {
  const formats = clipboard.availableFormats();
  if (!formats.length) return null;
  return JSON.stringify(formats.slice().sort());
}
function clearOwnedClipboard() {
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = null;
  const owned = clipboardClaim;
  clipboardClaim = null;
  if (!owned) return;
  try {
    // Same visible text can belong to a later, unrelated rich-text copy.
    // Recheck the formats around the text read, and never clear on errors.
    if (formatSignature() === owned.formats && digest(clipboard.readText()) === owned.digest &&
        formatSignature() === owned.formats) clipboard.clear();
  } catch {
    // Clipboard ownership could not be confirmed. Leave it untouched.
  }
}
handle("copySecret", (text, seconds) => {
  str(text, 200_000);
  clipboard.writeText(text);
  if (clipboardTimer) clearTimeout(clipboardTimer);
  clipboardTimer = null;
  clipboardClaim = null;
  const s = Number(seconds);
  if (s > 0) {
    try {
      const formats = formatSignature();
      if (!formats) return;
      clipboardClaim = { digest: digest(text), formats };
      clipboardTimer = setTimeout(clearOwnedClipboard, Math.min(s, 600) * 1000);
    } catch {
      // The copy succeeded, but a busy clipboard is not ours to erase later.
    }
  }
});

handle("setScreenProtection", (enabled) => {
  mainWindow?.setContentProtection(Boolean(enabled));
});

// Native Save As is a two-phase operation. The picker receives no credentials;
// renderer rechecks the session before consuming this single-use destination.
let choosing = false;
let destination = null;
handle("export:choose", async (name) => {
  const fileName = str(name, 100);
  if (!/^pandora(?:-backup)?-\d{4}-\d{2}-\d{2}\.(?:csv|pdv)$/.test(fileName)) throw new Error("Некорректное имя экспорта");
  if (choosing) throw new Error("Окно сохранения уже открыто");
  const ext = path.extname(fileName).slice(1);
  choosing = true;
  destination = null;
  try {
    const result = await dialog.showSaveDialog(mainWindow, {
      defaultPath: path.join(app.getPath("downloads"), fileName),
      filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
    });
    if (result.canceled || !result.filePath) return {};
    if (path.extname(result.filePath).toLowerCase() !== "." + ext) throw new Error("Укажите расширение ." + ext);
    const parent = await fsp.realpath(path.dirname(result.filePath));
    const internal = await fsp.realpath(userData());
    const relative = path.relative(internal, parent);
    if (relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative)) {
      throw new Error("Выберите папку за пределами профиля Pandora");
    }
    const ticket = crypto.randomUUID();
    destination = { path: path.join(parent, path.basename(result.filePath)), ticket, ext, until: performance.now() + 90_000 };
    return { ticket };
  } finally { choosing = false; }
});

handle("export:finish", async (ticket, text) => {
  const current = destination;
  if (!current || current.ticket !== ticket) throw new Error("Выберите файл ещё раз");
  destination = null;
  if (text === null) return;
  if (performance.now() > current.until) throw new Error("Выберите файл ещё раз");
  str(text, MAX_VAULT_BYTES);
  if (Buffer.byteLength(text, "utf8") > MAX_VAULT_BYTES) throw new Error("Размер экспорта превышает 64 МиБ");
  if (current.ext === "pdv") {
    let env;
    try { env = JSON.parse(text); } catch { /* invalid format */ }
    if (env?.format !== "pandora-vault" || env.version !== 2 || env.kind !== "sync" || !env.payload?.ct) {
      throw new Error("Нужна зашифрованная копия");
    }
  } else if (!text.startsWith("name,url,username,password,note,folder,type,favorite\r\n")) {
    throw new Error("Неверный формат CSV");
  }
  try {
    await atomicWrite(current.path, text);
    if (await readIfExists(current.path) !== text) throw new Error("Нет подтверждения записи");
  } catch {
    throw new Error("Не удалось подтвердить экспорт. Проверьте файл и свободное место");
  }
});


handle("openExternal", async (url) => {
  const target = new URL(str(url, 2048));
  if (target.username || target.password || (target.protocol !== "https:" && target.protocol !== "http:")) throw new Error("Ссылка не поддерживается.");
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
  // BrowserWindow.getNormalBounds() and Display.workArea use the same DIP
  // coordinates. Do not scale them again on a mixed-DPI Windows desktop.
  const { screen } = require("electron");
  const primary = screen.getPrimaryDisplay().workArea;
  let saved;
  try {
    saved = JSON.parse(fs.readFileSync(windowStatePath(), "utf8"));
  } catch { /* position preferences are optional */ }
  const usable = n => Number.isSafeInteger(n) && n > 0;
  if (!usable(saved?.width) || !usable(saved?.height)) saved = { width: 1240, height: 800 };
  let work = primary, most = 0;
  if (Number.isSafeInteger(saved.x) && Number.isSafeInteger(saved.y)) {
    // Use the monitor containing the largest part of the old window; a removed
    // monitor has zero intersection, so recentre on the current primary.
    for (const { workArea: area } of screen.getAllDisplays()) {
      const across = Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x);
      const down = Math.min(saved.y + saved.height, area.y + area.height) - Math.max(saved.y, area.y);
      if (across > 0 && down > 0 && across * down > most) {
        most = across * down;
        work = area;
      }
    }
  }
  const minWidth = Math.min(work.width, 820), minHeight = Math.min(work.height, 560);
  const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
  const width = clamp(saved.width, minWidth, work.width), height = clamp(saved.height, minHeight, work.height);
  const fit = (original, edge, free) => most ? clamp(original, edge, edge + free) : edge + Math.round(free / 2);
  return {
    x: fit(saved.x, work.x, work.width - width), y: fit(saved.y, work.y, work.height - height),
    width, height, minWidth, minHeight, maximized: saved.maximized === true,
  };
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
    minWidth: state.minWidth,
    minHeight: state.minHeight,
    show: false,
    title: preview ? "Pandora Preview" : "Pandora",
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
  // Pre-login previews and credentials must not wait for a vault preference.
  mainWindow.setContentProtection(true);
  if (state.maximized) mainWindow.maximize();
  mainWindow.removeMenu();
  if (!checkDir) mainWindow.once("ready-to-show", () => mainWindow?.show());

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

  if (checkDir) {
    wc.setBackgroundThrottling(false);
    const stop = setTimeout(() => app.exit(3), 25_000);
    wc.once("did-finish-load", async () => {
      try {
        if (wc.getURL() !== ORIGIN + "/index.html" || app.getPath("userData") !== path.join(checkDir, "userData"))
          throw new Error("Unexpected startup context");
        const ready = await wc.executeJavaScript(`(async () => {
          for (let i = 0; i < 160; i++) {
            if (location.protocol === "app:" && location.hostname === "pandora" &&
                document.querySelectorAll(".auth-form input[type=password]").length === 2 &&
                typeof window.pandora?.vault?.read === "function" && !window.process && !window.require)
              return window.pandora.version;
            await new Promise(resolve => setTimeout(resolve, 100));
          }
          return null;
        })()`);
        if (ready !== app.getVersion() || fs.existsSync(vaultPath())) throw new Error("Startup check incomplete");
        fs.writeFileSync(path.join(checkDir, "ready.json"), JSON.stringify({
          version: ready, name: app.getName(), electron: process.versions.electron, isolated: true, packaged: true,
        }), { flag: "wx", mode: 0o600 });
        clearTimeout(stop);
        app.exit(0);
      } catch { app.exit(2); }
    });
  }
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
  clearOwnedClipboard();
});

app.on("window-all-closed", () => app.quit());
