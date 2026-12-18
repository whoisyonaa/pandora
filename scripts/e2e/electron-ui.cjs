"use strict";
/** Private harness around the actual main.cjs + preload + production Vite renderer. Never packaged. */
const { once } = require("node:events");
const { app, BrowserWindow, session, dialog, nativeTheme } = require("electron");
const { strict: assert } = require("node:assert");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const root = process.env.PANDORA_UI_TEMP;
if (!root || !/^pandora-(ui|android)-[a-zA-Z0-9]+$/.test(path.basename(path.dirname(root))) ||
    !["phone-fixture", "desktop-fixture", "legacy-fixture", "recovery-fixture", "compat-fixture"].includes(path.basename(root))) throw new Error("Use run-desktop.cjs");
const fixture = JSON.parse(fs.readFileSync(path.join(root, "fixture.json"), "utf8"));
const output = path.resolve(__dirname, "../../release/qa/ui");
const exportPath = path.join(root, "exports", "snapshot.pdv");
const master = "Synthetic-Only • First 6934 orchard";
const newMaster = "Synthetic-Only • Fern 6102 autumn";
const androidMaster = "Fiction Only • Cedar 4 sunset 6972";
const previousMaster = "  Synthetic only • café 7410  ";
const pin = "4836";
const longPin = "483605172961";
let stage = "bootstrap", win, wc;
const issues = [];
const shots = [];
const record = line => { fs.appendFileSync(path.join(root, "test.log"), line + "\n"); console.log(line); };
const mark = label => { stage = label; record("PANDORA-UI " + fixture.scenario + ": " + label); };
const allowedOrigin = "https://127.0.0.1:" + fixture.port;
const dav = fixture.dav ? require("./native-dav.cjs") : null;
const davOrigin = dav ? "https://127.0.0.1:" + fixture.dav.port : null;
const mask = text => [fixture.token, fixture.dav?.secret, master, newMaster, androidMaster, previousMaster]
  .filter(Boolean).reduce((value, secret) => value.replaceAll(secret, "[redacted]"), String(text));

for (const [name, relative] of Object.entries({
  appData: "roaming", userData: "profile", sessionData: "session", temp: "temp",
  downloads: "exports", logs: "logs", crashDumps: "logs",
})) app.setPath(name, path.join(root, relative));
assert.equal(app.getPath("userData"), path.join(root, "profile"));
dialog.showSaveDialog = async () => ({ canceled: false, filePath: exportPath });
app.on("browser-window-created", (_event, window) => {
  if (win) return;
  win = window;
  wc = win.webContents;
  // Hidden test windows must not steal the user's focus. No disabling of the renderer sandbox.
  win.show = () => {};
  wc.setBackgroundThrottling(false);
  win.setMinimumSize(300, 430);
  wc.on("render-process-gone", (_event, details) => issues.push("render-process: " + details.reason));
  wc.on("console-message", (info) => {
    const level = info.level;
    if (level === "error" || level === "warning" || level === 2 || level === 3) {
      const content = String(info.message);
      const redacted = mask(content);
      issues.push("console: " + redacted.slice(0, 230));
    }
  });
});

app.whenReady().then(() => {
  nativeTheme.themeSource = "dark";
  // Trust exactly the single, generated one-day fixture certificate for localhost.
  // All other origins use system verification and are blocked by the QA route filter.
  session.defaultSession.setCertificateVerifyProc((request, callback) => {
    if (request.hostname !== "127.0.0.1") { callback(-3); return; }
    try {
      const cert = new crypto.X509Certificate(request.certificate.data);
      const now = Date.now();
      const valid = cert.fingerprint256 === fixture.certHash && cert.checkIP("127.0.0.1") === "127.0.0.1" &&
        Date.parse(cert.validFrom) <= now && Date.parse(cert.validTo) >= now;
      callback(valid ? 0 : -2);
    } catch { callback(-2); }
  });
  session.defaultSession.webRequest.onBeforeRequest({ urls: ["http://*/*", "https://*/*"] }, (req, done) => {
    const safe = req.url === allowedOrigin + "/v1/vault" || (req.method === "GET" &&
      (req.url === allowedOrigin + "/healthz" || (dav && req.url === davOrigin + dav.route)));
    if (!safe) issues.push("blocked unexpected request");
    done({ cancel: !safe });
  });
});

if (fixture.iconPort) require("./icons.loopback.cjs").useLoopbackAdapter(fixture, path.join(path.dirname(root), "qa.crt"), error => issues.push(error));
require("../../electron/main.cjs");
assert.equal(app.getPath("userData"), path.join(root, "profile"));

const evaluate = (fn, ...args) => wc.executeJavaScript("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")", true);

async function until(label, check, ms = 12_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await delay(55);
  }
  throw new Error("timeout: " + label);
}
const visible = (selector) => until(selector, () => evaluate(sel => !!document.querySelector(sel)?.getClientRects().length, selector));
const absent = (selector) => until("close " + selector, () => evaluate(sel => !document.querySelector(sel), selector));
const has = (label) => until(label, () => evaluate(text => document.body.innerText.includes(text), label));
const click = (selector) => until("click " + selector, () => evaluate(sel => {
  const button = [...document.querySelectorAll(sel)].find(node => node.getClientRects().length && !node.disabled && !node.closest("[inert]"));
  if (!button) return false;
  button.scrollIntoView({ block: "nearest" });
  button.click();
  return true;
}, selector));

async function button(label, scope = "body", exact = true) {
  await until("button " + label, () => evaluate((text, area, strict) => {
    const node = [...document.querySelectorAll(area + " button")].find(b => {
      if (!b.getClientRects().length || b.disabled || b.closest("[inert]")) return false;
      const title = (b.getAttribute("aria-label") || b.innerText || b.textContent || "").replace(/\s+/g, " ").trim();
      return strict ? title === text : title.startsWith(text);
    });
    if (!node) return false;
    node.scrollIntoView({ block: "nearest" });
    node.click();
    return true;
  }, label, scope, exact));
}

async function input(label, value, scope = "body") {
  await until("input " + label, () => evaluate((name, next, area) => {
    const label = [...document.querySelectorAll(area + " label")].find(n => n.textContent.trim() === name && n.getClientRects().length && !n.closest("[inert]") && !n.control?.disabled);
    const el = label?.control;
    if (!el || el.disabled || el.closest("[inert]")) return false;
    el.focus({ preventScroll: true });
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, next);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  }, label, value, scope));
}

async function file(name, text, selector = ".sheet input[type=file]") {
  await until("file input", () => evaluate((name, body, selector) => {
    const input = document.querySelector(selector);
    if (!input) return false;
    const dt = new DataTransfer();
    dt.items.add(new File([body], name, { type: name.endsWith(".csv") ? "text/csv" : "application/octet-stream" }));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }, name, text, selector));
}

async function size(width, height) {
  // Chromium reapplies the production minimum when a BrowserWindow finishes initializing.
  win.setMinimumSize(280, 400);
  win.setContentSize(width, height);
  await until("viewport " + width, () => evaluate(w => Math.abs(innerWidth - w) <= 4, width));
  await delay(330);
}

/** Browser layout probe only. Switch the document's presentation hint before
 * resizing the synthetic Electron profile. No native bridge or permissions change. */
async function landscape(name, verify) {
  const previous = await evaluate(() => {
    const root = document.documentElement;
    const result = [root.dataset.platform, innerWidth, innerHeight];
    root.dataset.platform = "android";
    return result;
  });
  try {
    assert.equal(previous[0], "electron");
    await size(844, 405);
    assert(await evaluate(verify), "Wide touch geometry: " + name);
    await shot(name);
  } finally {
    await size(previous[1], previous[2]);
    await evaluate(kind => { document.documentElement.dataset.platform = kind; }, previous[0]);
  }
}

async function shot(name) {
  if (!name.startsWith("failed-")) await absent(".toasts > *");
  await evaluate(async () => { await document.fonts.ready; });
  // A hidden Windows compositor may not paint the first frame until explicitly requested.
  // Prime it; the recorded screenshot must reflect the settled view, not the push transition.
  await wc.capturePage(undefined, { stayHidden: true });
  await delay(520);
  const report = await evaluate(() => {
    const pushed = document.querySelector(".screen:not(.is-covered)");
    const unsettled = pushed && Math.abs(pushed.getBoundingClientRect().left) > 4;
    const overflow = [...document.querySelectorAll(".auth-card,.auth-page,.editor,.editor-body,.mainpane,.mob-page,.screen,.sheet,.sheet-body,.settings-card,.gen-domain,.reader-row,.entry-row,.conflict-block,.pinpad,.settings-line,.detail-title,.sidebar,.nav,.nav-item,.sidebar-foot,.sync-pill")].filter(n =>
      n.clientWidth > 0 && n.scrollWidth > n.clientWidth + 3).map(n => n.className.split(" ")[0]);
    if (unsettled) overflow.push('unsettled-screen');
    const sync = document.querySelector(".sync-pill span");
    if (sync && sync.clientWidth && (sync.scrollWidth > sync.clientWidth + 1 || sync.scrollHeight > sync.clientHeight + 1))
      overflow.push("clipped-connection-status");
    const nav = document.querySelector(".nav");
    if (nav && nav.clientWidth) {
      const edge = nav.getBoundingClientRect().left + nav.clientWidth;
      if ([...nav.querySelectorAll(".nav-count")].some(el => el.getBoundingClientRect().right > edge + 1))
        overflow.push("clipped-navigation-count");
    }
    // Bound the rendered controls rather than treating CSS declarations as evidence.
    // Record dimensions only, never user input, account titles or element text.
    const touch = { checked: 0, minimum: null, failures: [] };
    if (innerWidth <= 420 || document.documentElement.dataset.platform === "android") {
      const controls = ".chip,.chip-btn,.pin-grid button,.pin-confirm,.entry-row,.tabbar .tab,.appbar-text,.fab," +
        ".settings-line-control .segmented button,.auth .link-btn,.mob .icon-btn,.sheet .btn,.sheet .icon-btn,.archive-choice,.reader-check";
      for (const el of document.querySelectorAll(controls)) {
        if (!el.getClientRects().length || el.closest("[inert],.is-covered,[hidden]")) continue;
        const rect = el.getBoundingClientRect();
        const size = Math.round(Math.min(rect.width, rect.height) * 10) / 10;
        touch.checked++;
        touch.minimum = Math.min(touch.minimum ?? size, size);
        if (size < 43.9) touch.failures.push(el.classList[0] + ":" + size);
      }
      for (const el of document.querySelectorAll('.settings-line-control .segmented[data-count="4"]')) {
        const rows = [...el.querySelectorAll("button")].map(button => Math.round(button.getBoundingClientRect().top));
        if (rows.length !== 4 || rows[0] !== rows[1] || rows[2] !== rows[3]) touch.failures.push("unbalanced-segments");
      }
    }
    return { width: innerWidth, height: innerHeight, overflow, touch, root: document.documentElement.scrollWidth - innerWidth };
  });
  // Hidden Chromium may return the previous compositor frame on Windows. Drive it
  // until the CSS transition ends, then take the next frame for inspection.
  if (await evaluate(() => !!document.querySelector(".screen, .pin-grid, .sheet"))) {
    for (let i = 0; i < 4; i++) {
      await wc.capturePage(undefined, { stayHidden: true });
      await delay(130);
    }
  }
  const image = await wc.capturePage(undefined, { stayHidden: true });
  if (image.isEmpty()) throw new Error("empty screenshot " + name);
  const samples = image.resize({ width: 50, height: 36 }).toBitmap();
  const colors = new Set();
  for (let i = 0; i < samples.length; i += 4) colors.add(samples.readUInt32LE(i));
  if (colors.size < 12) throw new Error("blank screenshot " + name);
  fs.writeFileSync(path.join(name.startsWith("failed-") ? root : output, name + ".png"), image.toPNG());
  shots.push({ name, ...report });
  if (report.touch.failures.length) issues.push("touch target " + name + ": " + report.touch.failures.join(","));
  if (report.root > 2 || report.overflow.length) issues.push("horizontal overflow " + name + ": " + report.overflow.join(","));
}

async function lockAndPin(digits) {
  await button("Заблокировать (Ctrl+L)");
  await input("PIN", digits);
  await button("Стереть последнюю цифру: PIN");
  const erased = await evaluate(() => document.querySelector(".auth-form input").value.length);
  assert.equal(erased, digits.length - 1);
  await input("PIN", digits);
  await button("Войти");
  await visible(".desk");
}

async function setupPin(digits) {
  await input("PIN, от 4 до 12 цифр", digits);
  await input("Повторите PIN", digits);
  await button("Включить", ".sheet");
  await absent(".sheet");
}

async function connect() {
  await button("Настройки", ".sidebar");
  await until("open sync provider menu", () => evaluate(() => {
    if (document.querySelector(".settings-sync")?.getClientRects().length) return true;
    const other = [...document.querySelectorAll(".settings button")].find(b =>
      b.getClientRects().length && !b.disabled && !b.closest("[inert]") &&
      ["Другой сервер", "Other server"].includes(b.textContent.trim()));
    if (!other) return false;
    other.scrollIntoView({ block: "nearest" });
    other.click();
    return true;
  }));
  await button("Локальный сервер", ".settings-sync");
  await input("Адрес сервера", "127.0.0.1:" + fixture.port);
  await input("Код доступа устройства", fixture.token);
  await button("Проверить связь");
  await has("Сервер доступен.");
  await button("Подключить и синхронизировать");
  if (fixture.scenario === "legacy" || fixture.scenario === "android-join") {
    await button("Ввести пароль");
    await input("Мастер-пароль копии", fixture.scenario === "android-join" ? androidMaster : newMaster, ".sheet");
    await button("Подтвердить", ".sheet");
    await absent(".sheet");
  }
  await has("Последняя синхронизация:");
  await has("Версия ");
}

function legacyFixture(id = "demo-legacy") {
  const salt = crypto.randomBytes(16), iv = crypto.randomBytes(12);
  const derived = crypto.pbkdf2Sync(master, salt, 600000, 32, "sha256");
  const box = crypto.createCipheriv("aes-256-gcm", derived, iv);
  const state = { version: 1, folders: [], entries: [{ id, title: "Legacy QA",
    username: "test", password: "  Synthetic-Only legacy  ", tags: ["demo"] }], settings: { sync: {} } };
  const data = Buffer.concat([box.update(JSON.stringify(state), "utf8"), box.final(), box.getAuthTag()]);
  derived.fill(0);
  const date = new Date().toISOString();
  return JSON.stringify({ version: 1, kdf: "PBKDF2-SHA-256", iterations: 600000, iv: iv.toString("base64"),
    salt: salt.toString("base64"), ciphertext: data.toString("base64"), createdAt: date, updatedAt: date });
}

async function primary() {
  mark("welcome and responsive layout");
  await has("Новое хранилище");
  mark("native capture flag and cleared pre-login inputs after local lock notification");
  assert(win.isContentProtected(), "The login window did not request content protection");
  await input("Мастер-пароль", "Synthetic pending field 84");
  await input("Ещё раз", "Synthetic pending field 84");
  wc.send("system:lock");
  await until("discarded pre-login fields", () => evaluate(() => {
    const fields = [...document.querySelectorAll(".auth-form input[type=password]")];
    return fields.length === 2 && fields.every(field => !field.value);
  }));
  mark("dedicated local worker under production CSP");
  const { workerAsset, verifyBrowser } = require("../test-vault-worker.cjs");
  assert(await evaluate(verifyBrowser, path.basename(workerAsset())), "Wrong KDF worker known answer");
  await size(1376, 880);
  await shot("01-welcome");
  await size(820, 560);
  await shot("02-small-desktop");
  await size(390, 844);
  await shot("03-welcome-phone");
  await size(320, 640);
  await shot("04-compact-phone");
  await size(1376, 880);

  mark("create and native PIN");
  await input("Мастер-пароль", master);
  await input("Ещё раз", master);
  await button("Создать");
  await setupPin(pin);
  await lockAndPin(pin);

  mark("explicit icon consent and bare-domain HTTPS via loopback fixture");
  await button("Настройки", ".sidebar");
  await until("enable site icons", () => evaluate(() => {
    const rows = document.querySelectorAll(".settings .switch-row");
    const row = [...rows].find(el => el.querySelector(".switch-label")?.textContent === "Иконки сайтов");
    const input = row?.querySelector("input");
    if (!input || input.disabled || input.checked) return false;
    input.click();
    return true;
  }));
  await button("Все записи", ".sidebar", false);
  mark("entry, tags, code protection and domain normalization");
  await button("Добавить запись");
  await input("Метки через запятую", "проект, тест");
  mark("native window close respects the unsaved draft");
  win.close();
  await visible(".sheet");
  assert(await evaluate(() => !!document.getElementById("root")?.inert && !!document.activeElement?.closest(".sheet")),
    "native close confirmation isolates the editor and receives focus");
  await button("Продолжить", ".sheet");
  await absent(".sheet");
  assert(!win.isDestroyed() && await evaluate(() => [...document.querySelectorAll(".editor input")].some(el => el.value === "проект, тест")));
  await button("Генератор", ".sidebar");
  await button("Продолжить", ".sheet");
  await input("Название", "Atlas QA");
  // A partial public host must not even reach the test-only network adapter.
  await input("Сайт", "microsoft.co");
  await delay(1350);
  await input("Сайт", "microsoft.com");
  mark("completed site field to login focus and one anonymous icon request");
  await evaluate(() => {
    const site = document.querySelector('.editor input[inputmode="url"]');
    if (!site || site !== document.activeElement) throw Error("Site field was not focused");
    window.__siteFocusOut = false;
    site.addEventListener("focusout", event => {
      window.__siteFocusOut = event.relatedTarget instanceof HTMLInputElement;
    }, {once:true});
  });
  await input("Логин", "demo@example.test");
  // Windows can move document.activeElement without emitting focus events
  // inside a never-shown BrowserWindow. Only supply the missing DOM event,
  // never open the window, force OS focus or invoke a production IPC directly.
  const focusPath = await evaluate(() => {
    const site = document.querySelector('.editor input[inputmode="url"]');
    const login = [...document.querySelectorAll(".editor label")].find(el => el.textContent.trim() === "Логин")?.control;
    if (!site || !login || login !== document.activeElement) return "incorrect-target";
    if (window.__siteFocusOut) return "native";
    if (document.hasFocus()) return "missing";
    site.dispatchEvent(new FocusEvent("focusout", {bubbles:true, relatedTarget:login}));
    return "hidden-focusout";
  });
  assert(["native", "hidden-focusout"].includes(focusPath), "Unexpected URL to login focus: " + focusPath);
  mark("site to login: " + focusPath);
  await until("decoded site icon", () => evaluate(() => {
    const image = document.querySelector(".editor img.entry-icon");
    return image?.src.startsWith("data:image/x-icon;base64,") && image.complete && image.naturalWidth > 0;
  }));
  await input("Пароль", "  Synthetic-Only • station  ");
  await input("Заметка", "Тестовая запись. Все данные вымышлены.");
  await button("Добавить коды");
  await input("Коды", "QA-0001\nQA-0002", ".sheet");
  await button("Добавить в запись", ".sheet");
  await absent(".sheet");
  await shot("05-editor");
  await evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "ы", code: "KeyS", ctrlKey: true, bubbles: true })));
  await absent(".editor");
  await has("Atlas QA");
  await has("microsoft.com");
  await click(".code-head");
  await button("Показать код 1");
  await has("QA-0001");
  await button("Показать пароль", ".detail");
  assert(await evaluate(() => {
    const text = document.querySelector(".detail")?.textContent || "";
    return text.includes("Synthetic-Only • station") && !text.includes("QA-0001");
  }), "a visible password must mask the one-time code");
  await button("Показать код 1");
  assert(await evaluate(() => {
    const text = document.querySelector(".detail")?.textContent || "";
    return !text.includes("Synthetic-Only • station") && text.includes("QA-0001");
  }), "a visible one-time code must mask the password");
  await button("Отметить код 1 использованным");
  await button("Отметить использованным", ".sheet");
  await absent(".sheet");
  await has("1 из 2");
  assert(!await evaluate(() => document.body.innerText.includes("QA-0001")));

  mark("encrypted export and CSV selection");
  await button("Настройки", ".sidebar");
  await button("Сохранить", ".settings");
  await until("encrypted export", () => fs.existsSync(exportPath));
  const archive = fs.readFileSync(exportPath, "utf8");
  assert(!archive.includes("Synthetic-Only") && JSON.parse(archive).format === "pandora-vault");
  await button("Загрузить записи");
  const csv = "name,url,username,password,note\r\n" +
    "Orbit QA,https://orbit.example.test,qa1,  Synthetic-Only csv  ,one\r\n" +
    "Orbit QA,https://orbit.example.test,qa1,  Synthetic-Only csv  ,one\r\n" +
    "Telemetry QA,https://telemetry.example.test,qa2,password2,two\r\n" +
    "Paper QA,https://paper.example.test,qa3,password3,three\r\n" +
    "Offline QA,https://offline.example.test,qa4,password4,four\r\n" +
    "Wrong columns,https://incomplete.example.test";
  await file("synthetic.csv", csv);
  await has("Добавится");
  await shot("06-import");
  await button("Уточнить аккаунт: строка 2", ".sheet");
  await visible(".csv-row .archive-id");
  assert(await evaluate(() => {
    const hint = document.querySelector(".csv-row .archive-id")?.textContent ?? "";
    return hint.includes("qa1") && hint.includes("orbit.example.test") &&
      !document.querySelector(".sheet").textContent.includes("Synthetic-Only");
  }), "CSV identity hint never reveals the password");
  await button("Скрыть аккаунт: строка 2", ".sheet");
  await absent(".csv-row .archive-id");
  const selected = await evaluate(() => document.querySelectorAll(".reader-row input:checked").length);
  assert.equal(selected, 4);
  await click(".reader-row input:checked");
  await button("Добавить записи · 3", ".sheet");
  await absent(".sheet");

  mark("selective restore");
  await button("Загрузить записи");
  await file("encrypted.pdv", archive);
  await input("Мастер-пароль копии", master, ".sheet");
  await button("Проверить копию", ".sheet");
  await has("Копия расшифрована и проверена");
  await click(".reader-row input");
  await shot("07-restore");
  await button("Создать копии · 1", ".sheet");
  await absent(".sheet");

  mark("responsive vault and smart collection");
  await button("Все записи", ".sidebar", false);
  await until("five entries", () => evaluate(() => document.querySelectorAll(".entry-row").length === 5));
  await click(".entry-row");
  assert(await evaluate(() => [...document.querySelectorAll(".entry-similar")].map(e => e.textContent)
    .sort().join(" ") === "1/2 2/2"), "unambiguous restored account rows");
  await shot("08-vault");
  await size(820, 560);
  await shot("25-vault-minimum");
  await size(1376, 880);
  await button("Управлять подборками");
  await input("Название подборки", "Проекты");
  await input("Метка", "проект");
  await until("pin locally", () => evaluate(() => {
    const row = [...document.querySelectorAll(".sheet .switch-row")].find(el => el.querySelector(".switch-label")?.textContent === "Закрепить на этом устройстве");
    const toggle = row?.querySelector("input");
    if (!toggle || toggle.disabled) return false;
    if (!toggle.checked) toggle.click();
    return toggle.checked;
  }));
  await has("Сейчас подходит: 2");
  await shot("29-smart-desktop");
  await button("Сохранить подборку");
  await absent(".sheet");
  await until("smart filter", () => evaluate(() => document.querySelectorAll(".entry-row").length === 2));
  await button("Все записи", ".sidebar", false);
  await size(390, 844);
  await visible(".mob");
  await shot("09-phone-list");
  await landscape("32-wide-touch-list", () => {
    const rail = document.querySelector(".mob .tabbar")?.getBoundingClientRect();
    const page = document.querySelector(".mob-page")?.getBoundingClientRect();
    const tabs = [...document.querySelectorAll(".tabbar .tab")].map(el => el.getBoundingClientRect());
    return rail && page && tabs.length === 4 && rail.right <= page.left + 1 &&
      tabs.every((rect,i) => rect.bottom <= innerHeight + 1 && (!i || tabs[i-1].bottom <= rect.top + 1));
  });
  await visible(".chips [data-pinned]");
  await button("Проекты", ".chips");
  await until("phone filter", () => evaluate(() => document.querySelectorAll(".entry-row").length === 2));
  await button("Подборки", ".chips");
  await has("Сейчас подходит: 2");
  await shot("30-smart-phone");
  await button("Закрыть", ".sheet");
  await absent(".sheet");
  await button("Все", ".chips");
  await until("phone entries restored", () => evaluate(() => document.querySelectorAll(".entry-row").length === 5));
  mark("navigation remains usable without optional color-mix styling");
  const basic = await evaluate(() => {
    const removed = [];
    try {
      for (const sheet of document.styleSheets) {
        for (let index = sheet.cssRules.length - 1; index >= 0; index--) {
          const rule = sheet.cssRules[index];
          if (!(rule instanceof CSSSupportsRule) || !rule.conditionText.includes("color-mix")) continue;
          removed.push({sheet, index, text: rule.cssText});
          sheet.deleteRule(index);
        }
      }
      const nav = document.querySelector(".mob .tabbar");
      if (!nav || !removed.length) return false;
      const bar = nav.getBoundingClientRect();
      const tabs = [...nav.querySelectorAll(".tab")].map(t => t.getBoundingClientRect());
      return getComputedStyle(nav).display === "grid" && Math.abs(bar.bottom - innerHeight) <= 1 &&
        tabs.length === 4 && tabs.every((tab, i) => tab.width >= 44 && tab.height >= 44 &&
          Math.abs(tab.top - tabs[0].top) <= 1 && (!i || tabs[i-1].right <= tab.left + 1));
    } finally {
      for (const {sheet, index, text} of removed.reverse()) sheet.insertRule(text, index);
    }
  });
  assert(basic, "Navigation geometry depends on optional CSS");
  await click(".entry-row");
  await visible(".screen");
  await shot("10-phone-account");
  await button("Назад");
  await button("Новая запись");
  await input("Название", "Черновик");
  await shot("11-phone-editor");
  await button("Отмена");
  await button("Не сохранять", ".sheet");
  await absent(".sheet");
  await button("Настройки", ".tabbar");
  await shot("12-phone-settings");
  await size(320, 640);
  await shot("13-phone-settings-compact");
  mark("distinguishing encrypted copies on a compact screen");
  const samples = fs.readFileSync(path.join(root, "profile", "vault.pdv"), "utf8");
  assert.equal(JSON.parse(samples).kind, "local");
  await button("Загрузить записи");
  await file("related.pdv", samples);
  await input("Мастер-пароль копии", master, ".sheet");
  await button("Проверить копию", ".sheet");
  await has("Копия расшифрована и проверена");
  assert(await evaluate(() => document.querySelectorAll(".sheet .archive-peek").length === 2 &&
    !document.querySelector(".sheet").textContent.includes("demo@example.test")));
  await button("Уточнить аккаунт: Atlas QA · 1 из 2", ".sheet");
  await visible(".archive-id");
  assert(await evaluate(() => {
    const text = document.querySelector(".sheet")?.textContent || "";
    return text.includes("demo@example.test") && text.includes("microsoft.com") &&
      !text.includes("Synthetic-Only") && !text.includes("QA-000") &&
      !document.querySelector(".archive-row input:checked");
  }), "an explicit hint is not a selection or password reveal");
  await evaluate(() => document.querySelector(".archive-peek .btn[aria-expanded=true]").scrollIntoView({ block: "center" }));
  await shot("26-archive-identities");
  await button("Уточнить аккаунт: Atlas QA · 2 из 2", ".sheet");
  assert(await evaluate(() => document.querySelectorAll(".archive-id").length === 1));
  await button("Скрыть аккаунт: Atlas QA · 2 из 2", ".sheet");
  await absent(".archive-id");
  await button("Закрыть", ".sheet");
  await absent(".sheet");
  mark("large CSV scope and fixed action on a compact phone");
  await button("Загрузить записи");
  const sampleRows = Array.from({length:2048}, (_, i) => "Batch " + i + ",account-" + i + ",fixture-only");
  await file("many.csv", ["name,username,password", ...sampleRows].join("\r\n"));
  await has("Добавить записи · 2048");
  assert(await evaluate(() => document.querySelectorAll(".sheet .csv-row").length === 40 &&
    !document.querySelector(".sheet").textContent.includes("fixture-only")));
  await input("Название или номер строки", "Batch 1471", ".sheet");
  await has("За пределами фильтра выбрано: 2047.");
  await evaluate(() => document.querySelector(".reader-scope")?.scrollIntoView({ block:"center" }));
  // A hidden Chromium window may still be in the sheet-in transition. Measure
  // after capturing the settled frame, not in the first CSV parser microtask.
  await shot("31-filtered-csv");
  const box = await evaluate(() => {
    const action = document.querySelector(".sheet-foot .review-result .btn");
    const body = document.querySelector(".sheet-body");
    const rect = action?.getBoundingClientRect();
    return rect && body && {
      content: body.clientHeight, gap: rect.top - body.getBoundingClientRect().bottom,
      bottom: innerHeight - rect.bottom, overflow: action.scrollWidth - action.clientWidth,
    };
  });
  assert(box && box.content > 160 && box.gap >= -1 && box.bottom >= -1 && box.overflow <= 1,
    "CSV action not reachable at compact size: " + JSON.stringify(box));
  await landscape("33-wide-touch-review", () => {
    const action = document.querySelector(".sheet-foot .review-result .btn");
    const body = document.querySelector(".sheet-body");
    const rect = action?.getBoundingClientRect();
    document.querySelector(".reader-scope")?.scrollIntoView({ block:"center" });
    return !!rect && !!body && body.clientHeight >= 128 && rect.bottom <= innerHeight + 1 &&
      rect.top >= body.getBoundingClientRect().bottom - 1 && action.scrollWidth <= action.clientWidth + 1 &&
      document.querySelector(".reader-scope")?.textContent.includes("За пределами фильтра выбрано: 2047.");
  });
  await button("Только новые из результатов · 1", ".sheet");
  await has("Добавить записи · 1");
  await button("Другой файл", ".sheet");
  await has("Выбрать файл");
  await button("Закрыть", ".sheet");
  await absent(".sheet");
  assert(fs.readFileSync(path.join(root, "profile", "vault.pdv"), "utf8") === samples,
    "Comparing a large CSV should not change the vault");
  await size(1376, 880);

  mark("saved generator rule and theme");
  await button("Генератор", ".sidebar");
  await input("Правило для сайта", "microsoft.com");
  await button("Запомнить правило");
  await has("ПРИМЕНЕНО ПРАВИЛО");
  await input("Правило для сайта", "");
  await button("Сохранённые правила: 1", ".generator");
  await input("Найти домен", "micro", ".sheet");
  await button("microsoft.com", ".sheet");
  await absent(".sheet");
  await has("ПРИМЕНЕНО ПРАВИЛО");
  await shot("14-domain-rule");
  await button("Настройки", ".sidebar");
  await button("Светлая");
  await button("Все записи", ".sidebar", false);
  await click(".entry-row");
  await shot("15-light-vault");
  await size(944, 610);
  await shot("24-light-compact");
  await size(1376, 880);
  await button("Настройки", ".sidebar");
  await button("Тёмная");

  mark("master rotation with PIN revocation");
  await click(".settings-line:has(.lucide-key-round) button");
  await input("Текущий пароль", master);
  await input("Новый пароль", newMaster);
  await input("Новый пароль ещё раз", newMaster);
  await button("Сменить", ".sheet");
  await absent(".sheet");
  await button("Заблокировать (Ctrl+L)");
  await input("Мастер-пароль", newMaster);
  await button("Разблокировать");
  await button("Настройки", ".sidebar");
  await button("Включить", ".settings");
  await setupPin(longPin);
  await lockAndPin(longPin);

  mark("TLS local server through Electron IPC");
  await connect();
  await shot("16-sync");
  mark("unchanged TLS revision without rotating the local vault");
  const diskFile = path.join(root, "profile", "vault.pdv");
  const confirmed = fs.readFileSync(diskFile);
  await button("Синхронизировать", ".settings");
  await has("Синхронизировано, изменений нет");
  assert(confirmed.equals(fs.readFileSync(diskFile)), "Repeated sync rewrote local bytes");
  await has("Yona · @whoisyona");

  await button("Заблокировать (Ctrl+L)");
  await has("С возвращением");
  await size(390, 844);
  await visible(".pin-grid");
  for (const d of longPin) await button(d, ".pin-grid");
  assert(await evaluate(() => {
    const confirm = document.querySelector(".pin-confirm");
    const erase = document.querySelector(".pin-grid [aria-label='Стереть']");
    const keys = [...document.querySelectorAll(".pin-grid button, .pin-confirm")];
    return confirm && erase && !confirm.disabled && !erase.disabled &&
      document.querySelector('.pin-dots[role="status"]')?.getAttribute("aria-label") === "Введено цифр: 12" &&
      keys.length >= 12 && keys.every(button => {
        const box = button.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44 && (button.getAttribute("aria-label") || button.textContent).trim();
      });
  }), "keypad labels, controls and touch target sizes");
  await button("Стереть");
  await button(longPin.at(-1), ".pin-grid");
  await shot("17-phone-pin");
  await landscape("34-wide-touch-keypad", () => {
    const buttons = [...document.querySelectorAll(".pin-grid button,.pin-confirm,.auth-card .link-btn")];
    return document.querySelectorAll(".pin-dots .on").length === 12 && buttons.length >= 14 &&
      buttons.every(el => {
        const r = el.getBoundingClientRect();
        return r.top >= -1 && r.bottom <= innerHeight + 1 && r.height >= 44 && r.width >= 44;
      });
  });
  assert(await evaluate(() => document.querySelectorAll(".pin-dots .on").length === 12));
  await button("Войти");
  await visible(".mob");
  await size(1376, 880);
}

async function legacy() {
  mark("real 0.x encrypted file migration");
  await has("Новое хранилище");
  await file("synthetic.pandora", legacyFixture("new"), ".auth-alt input[type=file]");
  await input("Мастер-пароль", master, ".sheet");
  await button("Перенести", ".sheet");
  await button("Не сейчас", ".sheet");
  await has("Legacy QA");
  mark("the palette protects a draft when a migrated id is also a command");
  await evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "т", code: "KeyN", ctrlKey: true, bubbles: true })));
  await input("Метки через запятую", "проверка", ".editor");
  await evaluate(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "л", code: "KeyK", ctrlKey: true, bubbles: true })));
  await visible(".palette-item");
  assert(await evaluate(() => document.querySelector(".palette-item .palette-label")?.innerText === "Legacy QA"));
  await click(".palette-item");
  await button("Продолжить", ".sheet");
  await absent(".sheet");
  assert(await evaluate(() => [...document.querySelectorAll(".editor input")].some(e => e.value === "проверка")));
  await button("Отмена", ".editor");
  await button("Не сохранять", ".sheet");
  await absent(".editor");
  await absent(".sheet");
  mark("second fresh vault joins the TLS server");
  await connect();
  await button("Все записи", ".sidebar", false);
  await has("Legacy QA");
  await has("Atlas QA");
  await shot("18-joined");
}

async function reopen() {
  mark("reopen persisted PIN and receive second client's changes");
  await input("PIN", longPin);
  await button("Войти");
  await button("Настройки", ".sidebar");
  await button("Синхронизировать", ".settings");
  await has("Последняя синхронизация:");
  await button("Все записи", ".sidebar", false);
  await has("Legacy QA");
  await has("Atlas QA");
  await until("pinned filter restored locally", () => evaluate(() => document.querySelector(".sidebar [data-pinned]")?.textContent === "Проекты"));
  await button("Генератор", ".sidebar");
  await input("Правило для сайта", "https://microsoft.com/settings");
  await has("ПРИМЕНЕНО ПРАВИЛО");
  await button("Заблокировать (Ctrl+L)");
  await button("Войти по мастер-паролю");
  await input("Мастер-пароль", newMaster);
  await button("Разблокировать");
  await visible(".desk");
}

async function selectAccount(title) {
  await until("fixture account " + title, () => evaluate(text => {
    const row = [...document.querySelectorAll(".entry-row")].find(r => r.querySelector(".entry-title")?.textContent === text);
    if (!row) return false;
    row.click();
    return true;
  }, title));
  await until("selected fixture", () => evaluate(text => document.querySelector(".detail h2")?.textContent === text, title));
}

// seed only a dedicated disposable profile, through the real file:// origin
async function legacyPage(fn, ...args) {
  assert.equal(fixture.scenario, "legacy-local");
  assert.equal(path.basename(root), "legacy-fixture");
  assert.equal(app.getPath("userData"), path.join(root, "profile"));
  assert.equal(app.getPath("sessionData"), path.join(root, "session"));
  const page = new BrowserWindow({ show: false, webPreferences: {
    sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
  }});
  try {
    await page.loadFile(path.join(__dirname, "../../electron/legacy-bridge.html"));
    return await page.webContents.executeJavaScript("(" + fn.toString() + ")(..." + JSON.stringify(args) + ")");
  } finally { page.destroy(); }
}

async function legacyLocal() {
  mark("local file:// migration and exact, confirmed legacy cleanup");
  await has("Новое хранилище");
  assert(!fs.existsSync(path.join(root, "profile", "vault.pdv")));
  const data = legacyFixture();
  assert(await legacyPage((data) => {
    if (localStorage.getItem("pandora.encryptedVault.v1") !== null || localStorage.getItem("pandora.qa.keep") !== null) return false;
    localStorage.setItem("pandora.encryptedVault.v1", data);
    localStorage.setItem("pandora.qa.keep", "other");
    return true;
  }, data));
  const loaded = once(wc, "did-finish-load", { signal: AbortSignal.timeout(12_000) });
  wc.reloadIgnoringCache();
  await loaded;
  await has("Pandora обновилась");
  await input("Мастер-пароль от прошлой версии", master);
  await button("Перенести пароли");
  await button("Не сейчас", ".sheet");
  await has("Legacy QA");
  await button("Заблокировать (Ctrl+L)");
  await loginMaster(master);
  await has("Legacy QA");
  assert(await legacyPage((expected) => localStorage.getItem("pandora.encryptedVault.v1") === expected, data));
  await button("Настройки", ".sidebar");
  await button("Удалить", ".settings");
  await input("Мастер-пароль", master, ".sheet");
  await button("Удалить", ".sheet");
  await has("Старая копия удалена");
  assert(await legacyPage(() => localStorage.getItem("pandora.encryptedVault.v1") === null &&
    localStorage.getItem("pandora.qa.keep") === "other"));
  await button("Заблокировать (Ctrl+L)");
  await loginMaster(master);
  await has("Legacy QA");
}

async function restore(missing) {
  assert.equal(path.basename(root), "recovery-fixture");
  mark(missing ? "recover from local backup after missing file; remove stale PIN" : "restore portable snapshot in fresh profile");
  const main = path.join(root, "profile", "vault.pdv");
  const source = missing ? path.join(root, "profile", "backups", "vault-20260101T120000Z.pdv")
    : path.join(path.dirname(root), "desktop-fixture", "exports", "snapshot.pdv");
  const archive = fs.readFileSync(source, "utf8");
  assert(!fs.existsSync(main));
  await has(missing ? "Проверка хранилища" : "Новое хранилище");
  await button("Проверить копию .pdv");
  if (missing) await until("specific retained backup", () => evaluate(name => {
    const source = [...document.querySelectorAll(".reader-rows button.reader-row")]
      .find(row => row.querySelector("small")?.textContent === name && !row.disabled && !row.closest("[inert]"));
    if (!source) return false;
    source.click();
    return true;
  }, path.basename(source)));
  else await file("fixture.pdv", archive);
  await input("Мастер-пароль копии", master, ".sheet");
  await button("Проверить копию", ".sheet");
  await has("Копия расшифрована и проверена");
  await has("Atlas QA");
  assert(await evaluate(() => !/Synthetic-Only|QA-000[12]|demo@example\.test/.test(document.body.innerText)));
  await shot(missing ? "21-recovery" : "20-restore-fresh");
  assert(!fs.existsSync(main));
  await button("Восстановить хранилище", ".sheet");
  await input("Мастер-пароль копии", master, ".sheet");
  assert(await evaluate(() => document.querySelectorAll(".sheet-root").length === 2 &&
    document.querySelectorAll(".sheet-root[inert]").length === 1 && !!document.getElementById("root")?.inert),
    "only the top archive confirmation is interactive");
  await button("Восстановить", ".sheet");
  if (missing) await button("Не сейчас", ".sheet");
  else await setupPin(pin);
  await has("Atlas QA");
  assert.notEqual(JSON.parse(fs.readFileSync(main, "utf8")).keyId, JSON.parse(archive).keyId);
  assert(fs.readFileSync(source, "utf8") === archive);
  if (missing) {
    await button("Заблокировать (Ctrl+L)");
    await loginMaster(master);
  } else await lockAndPin(pin);
  await selectAccount("Atlas QA");
  await has("1 из 2");
}

async function previousRelease(reopen) {
  mark(reopen ? "re-open upgraded 1.0 ciphertext" : "open original 1.0 profile without automatic rewrite");
  assert.equal(path.basename(root), "compat-fixture");
  const main = path.join(root, "profile", "vault.pdv");
  const before = fs.readFileSync(main, "utf8");
  const fixturePath = path.resolve(__dirname, "../../android/app/src/androidTest/assets/pandora-1980b96.synthetic.json");
  const original = JSON.stringify(JSON.parse(fs.readFileSync(fixturePath, "utf8")).local);
  assert((before === original) === !reopen, "Expected original ciphertext only on first open");
  await loginMaster(previousMaster);
  await selectAccount("Orion 1.0 QA");
  await visible(".detail .masked");
  await visible(reopen ? '.detail [aria-label="В избранное"]' : '.detail [aria-label="Убрать из избранного"]');
  assert(await evaluate(() => {
    const text = document.querySelector(".detail").textContent;
    return text.includes("Lab") && text.includes("Archive") && text.includes("  member+demo@example.test  ") &&
      !text.includes("v1-Complex") && !text.includes("old-v1-sample");
  }), "Preserve exact identity and hide both passwords");
  assert(fs.readFileSync(main, "utf8") === before, "Viewing a 1.0 vault must not modify its encrypted bytes");
  if (!reopen) await shot("27-compat-v10");
  await button("Показать пароль", ".detail");
  await until("exact archived password", () => evaluate(() =>
    document.querySelector(".detail .pw-text")?.textContent === "  v1-Complex-QA 🔐 e\u0301  "));
  await button("Скрыть пароль", ".detail");
  await click(".detail .history-toggle");
  await button("Показать прежний пароль 1", ".detail");
  await until("exact archived history", () => evaluate(() =>
    document.querySelector(".detail .pw-text")?.textContent === "  old-v1-sample  "));
  await button("Скрыть прежний пароль 1", ".detail");
  if (!reopen) {
    await button("Убрать из избранного", ".detail");
    await visible('.detail [aria-label="В избранное"]');
  }
  await button("Заблокировать (Ctrl+L)");
  await visible(".auth-form");
  assert((fs.readFileSync(main, "utf8") === before) === reopen, "Only the explicit edit should trigger a write");
  if (reopen) {
    mark("selectively recover an original 0.x entry with its folder; verify after re-lock");
    await loginMaster(previousMaster);
    await button("Настройки", ".sidebar");
    await button("Загрузить записи", ".settings");
    await file("synthetic.pandora", JSON.stringify(JSON.parse(fs.readFileSync(fixturePath, "utf8")).legacy));
    await input("Мастер-пароль копии", previousMaster, ".sheet");
    await button("Проверить копию", ".sheet");
    await has("Vega 0.x QA");
    await click(".archive-row input");
    await visible(".restore-folders input");
    assert(await evaluate(() => !document.querySelector(".restore-folders input").checked));
    await click(".restore-folders input");
    await has("Новых папок: 1");
    assert(fs.readFileSync(main, "utf8") === before, "A folder preview must not write to disk");
    await shot("28-folder-review");
    await button("Создать копии · 1", ".sheet");
    await absent(".sheet");
    await button("Заблокировать (Ctrl+L)");
    await loginMaster(previousMaster);
    await button("Все записи", ".sidebar", false);
    await selectAccount("Vega 0.x QA");
    await has("Работа");
    await button("Показать пароль", ".detail");
    await until("exact legacy password", () => evaluate(() =>
      document.querySelector(".detail .pw-text")?.textContent === "  v0-Complex-QA 🔐 e\u0301  "));
    await button("Скрыть пароль", ".detail");
    await selectAccount("Orion 1.0 QA");
    await visible('.detail [aria-label="В избранное"]');
    await button("Заблокировать (Ctrl+L)");
    await visible(".auth-form");
  }
}

async function loginMaster(password) {
  await input("Мастер-пароль", password);
  await button("Разблокировать");
  await visible(".desk");
}

async function loginDesktop() {
  await input("PIN", longPin);
  await button("Войти");
  await visible(".desk");
}

async function offline(phone) {
  mark("edit a shared record with no live server");
  if (phone) await loginMaster(newMaster);
  else await loginDesktop();
  await selectAccount("Legacy QA");
  await button("Изменить", ".detail");
  await input("Заметка", phone ? "Phone private draft" : "Desk private draft", ".editor");
  if (phone) await input("Метки через запятую", "demo, phone-tag", ".editor");
  else await input("Логин", "desk@example.test", ".editor");
  await button("Сохранить", ".editor");
  await absent(".editor");
  await has(phone ? "Phone private draft" : "Desk private draft");
  await button("Заблокировать (Ctrl+L)");
  await visible(".auth-form");
}

async function expectVerifiedRevision() {
  // The automatic publisher may already have run on a slow test machine.
  // Assert the exact visible revision, not timing or a short-lived toast.
  assert(Number.isSafeInteger(fixture.expectedRevision) && fixture.expectedRevision > 0);
  await until("matching server revision", () => evaluate(revision =>
    [...document.querySelectorAll(".settings .settings-line-desc")].some(el =>
      !!el.getClientRects().length && el.innerText.trim() === "Версия " + revision),
    fixture.expectedRevision));
}

async function desktopPublish() {
  mark("reconnect and publish the desktop draft");
  await loginDesktop();
  await button("Настройки", ".sidebar");
  await button("Синхронизировать", ".settings");
  await has("Последняя синхронизация:");
  await expectVerifiedRevision();
}

async function merged() {
  await selectAccount("Legacy QA");
  await has("Phone private draft");
  await has("phone-tag");
  await has("desk@example.test");
  assert(!await evaluate(() => document.body.innerText.includes("Desk private draft")));
}

async function phoneResolve() {
  mark("resolve one hidden field, retaining two independent edits");
  await loginMaster(newMaster);
  await visible(".conflict-block");
  assert(await evaluate(() => document.querySelectorAll(".conflict-field").length === 1 &&
    !document.querySelector(".conflict-block").innerText.includes("private draft")));
  await shot("22-conflict-desktop");
  await size(390, 844);
  await shot("23-conflict-phone");
  await button("Показать значения", ".conflict-field");
  assert(await evaluate(() => {
    const values = [...document.querySelectorAll(".conflict-pair b")].map(b => b.innerText);
    return values[0] === "Phone private draft" && values[1] === "Desk private draft";
  }));
  await click('.compare-option:first-child input[name="conflict-notes"]');
  await button("Применить выбор", ".sheet");
  await absent(".sheet");
  await size(1376, 880);
  await merged();
}

async function desktopConverged() {
  mark("read back the merged record under the original desktop PIN");
  await loginDesktop();
  await button("Настройки", ".sidebar");
  await button("Синхронизировать", ".settings");
  await has("Последняя синхронизация:");
  await expectVerifiedRevision();
  await button("Все записи", ".sidebar", false);
  await merged();
}

async function androidJoin() {
  mark("migrate local 0.x and join an Android-originated vault");
  await has("Новое хранилище");
  await file("synthetic.pandora", legacyFixture(), ".auth-alt input[type=file]");
  await input("Мастер-пароль", master, ".sheet");
  await button("Перенести", ".sheet");
  await button("Не сейчас", ".sheet");
  await has("Legacy QA");
  await connect();
  await button("Все записи", ".sidebar", false);
  await has("Selected QA");
  await button("QA Stations", ".sidebar");
  assert(await evaluate(() => !document.querySelector(".sidebar [data-pinned]")), "device-only pin never syncs");
  await until("mobile collection includes second synced account", () => evaluate(() => {
    const names = [...document.querySelectorAll(".entry-row .entry-title")].map(e => e.textContent);
    return names.length === 2 && names.includes("Android QA Station") && names.includes("Network QA Station");
  }));
  await button("Все записи", ".sidebar", false);
  await selectAccount("Android QA Station");
  mark("consume second code and edit the Android account on desktop");
  await has("1 из 2");
  await click(".code-head");
  await button("Отметить код 2 использованным");
  await button("Отметить использованным", ".sheet");
  await absent(".sheet");
  await has("0 из 2");
  await selectAccount("Network QA Station");
  await button("Изменить", ".detail");
  await input("Название", "Desktop QA title", ".editor");
  await input("Логин", "windows@example.test", ".editor");
  await input("Сайт", "bridge.example.test", ".editor");
  await button("Сохранить", ".editor");
  await absent(".editor");
  await has("Desktop QA title");
  await button("Настройки", ".sidebar");
  await button("Синхронизировать", ".settings");
  await has("Изменения отправлены");
  await has("Последняя синхронизация:");
  await button("Заблокировать (Ctrl+L)");
  await visible(".auth-form");
}

async function androidRead() {
  mark("reopen desktop and verify Android's field-by-field decision");
  await input("Мастер-пароль", androidMaster);
  await button("Разблокировать");
  await button("Настройки", ".sidebar");
  await button("Синхронизировать", ".settings");
  await button("QA Stations", ".sidebar");
  await until("mobile collection updates after field merge", () => evaluate(() =>
    document.querySelectorAll(".entry-row").length === 1 &&
    document.querySelector(".entry-row .entry-title")?.textContent === "Android QA Station"));
  await button("Все записи", ".sidebar", false);
  await selectAccount("Mobile QA title");
  await has("windows@example.test");
  await has("bridge.example.test");
  await has("Phone note survives");
  await has("Legacy QA");
  assert(!await evaluate(() => document.body.innerText.includes("Desktop QA title")));
  await shot("19-cross-device-merged");
  await selectAccount("Android QA Station");
  await has("0 из 2");
  await button("Генератор", ".sidebar");
  await input("Правило для сайта", "https://microsoft.com/path");
  await has("ПРИМЕНЕНО ПРАВИЛО");
  if (dav) {
    mark("receive Android's extra account over a second, private WebDAV fixture");
    await button("Настройки", ".sidebar");
    await until("choose provider", () => evaluate(() => {
      const title = [...document.querySelectorAll(".settings-line-title")].find(n => n.textContent === "Локальный сервер");
      const edit = [...(title?.closest(".settings-line")?.querySelectorAll("button") ?? [])].find(b => b.textContent === "Изменить");
      if (!edit || edit.disabled) return false;
      edit.click();
      return true;
    }));
    await button("WebDAV", ".settings-sync");
    await input("Адрес WebDAV", davOrigin + "/dav", ".settings-sync");
    await input("Логин", "qa-desktop", ".settings-sync");
    await input("Пароль приложения", "preview-é-" + fixture.dav.secret, ".settings-sync");
    await input("Имя файла в облаке", dav.file, ".settings-sync");
    await button("Проверить связь", ".settings-sync");
    await has("Связь есть. Копия найдена. Ничего не меняли.");
    await button("Подключить и синхронизировать", ".settings-sync");
    await absent(".settings-sync");
    await has("Последняя синхронизация:");
    await has(dav.file);
    await button("Все записи", ".sidebar", false);
    await selectAccount("WebDAV only QA");
    await has("Mobile QA title");
  }
  await button("Заблокировать (Ctrl+L)");
  await visible(".auth-form");
}

async function run() {
  await app.whenReady();
  await until("production entry point", () => wc && !wc.isLoading() && wc.getURL() === "app://pandora/index.html");
  assert(await evaluate(() => typeof window.require === "undefined" && typeof window.process === "undefined" && !!window.pandora));
  if (fixture.scenario === "primary") await primary();
  else if (fixture.scenario === "legacy") await legacy();
  else if (fixture.scenario === "reopen") await reopen();
  else if (fixture.scenario === "legacy-local") await legacyLocal();
  else if (fixture.scenario === "compat-upgrade") await previousRelease(false);
  else if (fixture.scenario === "compat-reopen") await previousRelease(true);
  else if (fixture.scenario === "fresh-restore") await restore(false);
  else if (fixture.scenario === "missing-restore") await restore(true);
  else if (fixture.scenario === "desktop-offline") await offline(false);
  else if (fixture.scenario === "phone-offline") await offline(true);
  else if (fixture.scenario === "desktop-publish") await desktopPublish();
  else if (fixture.scenario === "phone-resolve") await phoneResolve();
  else if (fixture.scenario === "desktop-converged") await desktopConverged();
  else if (fixture.scenario === "android-join") await androidJoin();
  else if (fixture.scenario === "android-read") await androidRead();
  else throw new Error("unknown scenario");
  if (issues.length) throw new Error("unexpected browser diagnostics");
  record("PANDORA-UI PASS " + fixture.scenario);
}

let code = 0;
run().catch(async error => {
  code = 1;
  const safe = mask(error.message);
  record("PANDORA-FAIL " + stage + ": " + safe.slice(0, 190));
  if (wc && !wc.isDestroyed()) {
    try {
      const screen = await evaluate(() => ({
        boot: !!document.querySelector(".boot"),
        mounted: !!document.querySelector("#root > *"),
        heading: document.querySelector("main h1,.auth h1")?.textContent?.slice(0, 80) ?? "",
        alert: document.querySelector(".auth-card[role=alert] .auth-lead")?.textContent?.slice(0, 170) ?? "",
      }));
      issues.push("screen: " + mask(JSON.stringify(screen)));
    } catch { /* the failed window may have been destroyed */ }
    try {
      await shot("failed-" + fixture.scenario);
      const errors = await evaluate(() => [...document.querySelectorAll(".field-error,.auth-notice,.danger-banner,.settings-line-desc")]
        .filter(e => e.getClientRects().length).map(e => e.textContent).filter(value => /ошиб|не удалось|доступ|связ|откл|сертификат|Пароль|пароль/.test(value)));
      issues.push(...errors.map(s => s.slice(0, 165)));
    } catch { /* the failed window may have been destroyed */ }
  }
}).finally(() => {
  fs.writeFileSync(path.join(output, "report-" + fixture.scenario + ".json"), JSON.stringify({
    stage, verified: code === 0, electron: process.versions.electron, os: process.platform,
    shots, diagnostics: issues.map(mask),
  }, null, 2));
  app.exit(code);
});
