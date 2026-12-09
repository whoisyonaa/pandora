import { create } from "zustand";
import { CorruptVaultError, VaultKey, WrongPasswordError, envelopeWrap, isEnvelope, openEnvelope, parseEnvelope, sealEnvelope, unlockEnvelope, unwrapVaultKey, wrapVaultKey, type Envelope, type KeyWrap } from "../core/crypto";
import { exportCsv, importCsv } from "../core/csv";
import { LegacyPasswordError, extractLegacyEncrypted, importLegacyText } from "../core/legacy";
import { mergeDocs } from "../core/merge";
import { parseDoc, parseLocal } from "../core/schema";
import type { Entry, EntryFilter, LocalState, SortMode, VaultDoc } from "../core/types";
import { defaultLocal, emptyDoc, folderPath, recordUse } from "../core/vault";
import { deviceId, platform } from "../platform";
import type { UnlockStatus } from "../platform/types";
import { runSync } from "./sync";

export type Phase = "boot" | "unsupported" | "welcome" | "locked" | "unlocked";
export type Tab = "vault" | "generator" | "health" | "settings";
export type Toast = { id: number; text: string; tone: "info" | "error"; action?: { label: string; run: () => void } };

type Session = { key: VaultKey; wrap: KeyWrap; doc: VaultDoc; local: LocalState };

export type SyncState = {
  status: "off" | "idle" | "running" | "ok" | "error";
  message: string | null;
  needsPassword: null | "legacy" | "foreign";
};

type State = {
  phase: Phase;
  notice: string | null;
  hasLegacy: boolean;
  unlockStatus: UnlockStatus | null;
  fileKeyId: string | null;
  session: Session | null;
  saveError: string | null;
  sync: SyncState;
  toasts: Toast[];
  filter: EntryFilter;
  query: string;
  sort: SortMode;
  selectedId: string | null;
  editing: Entry | null;
  tab: Tab;
  mobileStack: ("entry" | "edit")[];
  offerQuickUnlock: boolean;
};

export const useStore = create<State>(() => ({
  phase: "boot",
  notice: null,
  hasLegacy: false,
  unlockStatus: null,
  fileKeyId: null,
  session: null,
  saveError: null,
  sync: { status: "off", message: null, needsPassword: null },
  toasts: [],
  filter: { kind: "all" },
  query: "",
  sort: "updated",
  selectedId: null,
  editing: null,
  tab: "vault",
  mobileStack: [],
  offerQuickUnlock: false,
}));

const get = useStore.getState;
const set = useStore.setState;

/* ------------------------------------------------------------------ toasts */

let toastSeq = 0;
export function toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"]) {
  const id = (toastSeq += 1);
  set((s) => ({ toasts: [...s.toasts.slice(-2), { id, text, tone, action }] }));
  setTimeout(() => dismissToast(id), tone === "error" ? 6000 : action ? 5000 : 2600);
}
export const dismissToast = (id: number) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));

export function errorText(error: unknown): string {
  if (error instanceof WrongPasswordError || error instanceof LegacyPasswordError) return "Пароль не подошёл";
  if (error instanceof Error && error.message) return error.message;
  return "Что-то пошло не так";
}

/* ------------------------------------------------------------------ persistence */

let saveChain: Promise<void> = Promise.resolve();
let saveQueued = false;

function scheduleSave() {
  if (saveQueued) return;
  saveQueued = true;
  saveChain = saveChain
    .then(async () => {
      saveQueued = false;
      const s = get().session;
      if (!s) return;
      const env = await sealEnvelope({ kind: "local", key: s.key, wrap: s.wrap, payload: { doc: s.doc, local: s.local }, deviceId: deviceId() });
      await platform().vaultFile.write(JSON.stringify(env));
      if (get().saveError) set({ saveError: null });
    })
    .catch((error) => {
      saveQueued = false;
      set({ saveError: errorText(error) });
      toast("Не удалось сохранить изменения", "error", { label: "Повторить", run: scheduleSave });
    });
}

export const flushSaves = () => saveChain;

export function mutate(fn: (doc: VaultDoc) => VaultDoc, opts: { sync?: boolean } = {}) {
  const s = get().session;
  if (!s) return;
  set({ session: { ...s, doc: fn(s.doc) } });
  scheduleSave();
  if (opts.sync !== false) scheduleAutoSync();
}

export function updateLocal(fn: (local: LocalState) => LocalState) {
  const s = get().session;
  if (!s) return;
  set({ session: { ...s, local: fn(s.local) } });
  scheduleSave();
}

/* ------------------------------------------------------------------ boot */

async function readEnvelopeWithFallback(): Promise<{ env: Envelope | null; notice: string | null }> {
  const p = platform();
  const text = await p.vaultFile.read();
  if (text === null) return { env: null, notice: null };
  try {
    return { env: parseEnvelope(text), notice: null };
  } catch {
    for (const b of await p.vaultFile.backups()) {
      try {
        const env = parseEnvelope(await p.vaultFile.readBackup(b.name));
        return { env, notice: `Основной файл хранилища повреждён. Открыта резервная копия от ${new Date(b.at).toLocaleString("ru")}` };
      } catch {
        /* try next */
      }
    }
    throw new CorruptVaultError("Файл хранилища повреждён, резервных копий нет");
  }
}

let bootEnvelope: Envelope | null = null;

export async function boot() {
  const p = platform();
  const { env, notice } = await readEnvelopeWithFallback();
  bootEnvelope = env;
  const legacy = await p.legacy.read().catch(() => null);
  const hasLegacy = Boolean(legacy && extractLegacyEncrypted(legacy));
  if (!env) {
    set({ phase: "welcome", hasLegacy, notice });
    return;
  }
  const unlockStatus = await p.unlock.status().catch(() => null);
  if (unlockStatus?.keyId && unlockStatus.keyId !== env.keyId) {
    await p.unlock.clear().catch(() => undefined);
  }
  set({
    phase: "locked",
    hasLegacy,
    notice,
    fileKeyId: env.keyId,
    unlockStatus: unlockStatus && (!unlockStatus.keyId || unlockStatus.keyId === env.keyId) ? unlockStatus : null,
  });
}

async function refreshUnlockStatus() {
  const st = await platform().unlock.status().catch(() => null);
  set({ unlockStatus: st });
}

function enter(session: Session, extra: Partial<State> = {}) {
  set({
    session,
    phase: "unlocked",
    filter: { kind: "all" },
    query: "",
    selectedId: null,
    editing: null,
    mobileStack: [],
    tab: "vault",
    ...extra,
  });
  markActivity();
  void platform().setScreenProtection(session.local.security.screenProtection).catch(() => undefined);
  if (session.local.webdav) {
    set({ sync: { status: "idle", message: null, needsPassword: null } });
    setTimeout(() => void syncNow({ silent: true }), 1200);
  } else set({ sync: { status: "off", message: null, needsPassword: null } });
}

function payloadToSession(payload: unknown, key: VaultKey, wrap: KeyWrap): Session {
  const p = payload as { doc?: unknown; local?: unknown };
  return { key, wrap, doc: parseDoc(p?.doc), local: p?.local ? parseLocal(p.local) : defaultLocal() };
}

/* ------------------------------------------------------------------ create / migrate / unlock */

export async function createVault(password: string) {
  const key = VaultKey.generate();
  const wrap = await wrapVaultKey(key, password);
  const session: Session = { key, wrap, doc: emptyDoc(), local: defaultLocal() };
  set({ session });
  scheduleSave();
  await flushSaves();
  if (get().saveError) throw new Error(get().saveError!);
  enter(session, { offerQuickUnlock: true, fileKeyId: key.keyId });
}

/**
 * One-time upgrade from 0.x. The user keeps the same master password. The old copy is left untouched
 * until the user removes it in settings, so a failed upgrade can never lose data.
 */
export async function migrateLegacy(password: string, fileText?: string): Promise<{ entries: number; trashed: number; folders: number }> {
  const p = platform();
  const raw = fileText ?? (await p.legacy.read());
  if (!raw) throw new Error("Старое хранилище не найдено");
  const imported = await importLegacyText(raw, password, deviceId());
  const key = VaultKey.generate();
  const wrap = await wrapVaultKey(key, password);
  const local: LocalState = {
    ...defaultLocal(),
    webdav: imported.webdav,
    security: { ...defaultLocal().security, autoLockMinutes: imported.autoLockMinutes ?? 5 },
    legacy: { migratedAt: new Date().toISOString(), sourceEntries: imported.doc.entries.length },
  };
  const session: Session = { key, wrap, doc: imported.doc, local };
  const env = await sealEnvelope({ kind: "local", key, wrap, payload: { doc: session.doc, local }, deviceId: deviceId() });
  const text = JSON.stringify(env);
  await p.vaultFile.write(text);
  // Verify what is on disk before declaring success.
  const check = await p.vaultFile.read();
  if (!check) throw new Error("Не удалось записать новое хранилище");
  const reread = payloadToSession(await openEnvelope(parseEnvelope(check), key), key, wrap);
  if (reread.doc.entries.length !== imported.doc.entries.length) throw new Error("Проверка после обновления не прошла. Старые данные не тронуты");
  await p.unlock.clear().catch(() => undefined);
  enter(session, { offerQuickUnlock: true, fileKeyId: key.keyId, hasLegacy: !fileText || get().hasLegacy });
  return imported.stats;
}

export async function unlockWithPassword(password: string) {
  const env = bootEnvelope ?? (await readEnvelopeWithFallback()).env;
  if (!env) throw new Error("Хранилище не найдено");
  const { key, payload } = await unlockEnvelope(env, password);
  enter(payloadToSession(payload, key, envelopeWrap(env)));
}

/** Lets the first paint (spinner, disabled button) happen before the KDF blocks the main thread. */
export const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 16)));

async function unlockWithKey(rawKey: string, keyId: string) {
  const env = bootEnvelope ?? (await readEnvelopeWithFallback()).env;
  if (!env) throw new Error("Хранилище не найдено");
  if (env.keyId !== keyId) {
    await platform().unlock.clear();
    await refreshUnlockStatus();
    throw new Error("Быстрый вход устарел. Войдите по мастер-паролю");
  }
  const key = VaultKey.fromExport(rawKey, keyId);
  enter(payloadToSession(await openEnvelope(env, key), key, envelopeWrap(env)));
}

export async function unlockWithPin(pin: string): Promise<number> {
  const res = await platform().unlock.unlockPin(pin);
  if (res.key && res.keyId) {
    await unlockWithKey(res.key, res.keyId);
    return res.attemptsLeft;
  }
  await refreshUnlockStatus();
  return res.attemptsLeft;
}

export async function unlockWithBiometric() {
  const res = await platform().unlock.unlockBiometric();
  await unlockWithKey(res.key, res.keyId);
}

export async function lock(reason?: string) {
  const s = get().session;
  if (!s) return;
  clearTimeout(autoSyncTimer);
  await flushSaves();
  s.key.destroy();
  bootEnvelope = (await readEnvelopeWithFallback().catch(() => ({ env: null }))).env;
  set({ session: null, phase: "locked", editing: null, selectedId: null, mobileStack: [], query: "", notice: reason ?? null, toasts: [] });
  await refreshUnlockStatus();
}

/* ------------------------------------------------------------------ security settings */

export async function setPin(pin: string) {
  const s = get().session;
  if (!s) return;
  if (!/^\d{6,12}$/.test(pin)) throw new Error("PIN — от 6 до 12 цифр");
  await platform().unlock.enrollPin(s.key.exportRaw(), s.key.keyId, pin);
  await refreshUnlockStatus();
}

export async function setBiometric(enabled: boolean) {
  const s = get().session;
  if (!s) return;
  if (enabled) await platform().unlock.enrollBiometric(s.key.exportRaw(), s.key.keyId);
  else await platform().unlock.disableBiometric();
  await refreshUnlockStatus();
}

export async function removeQuickUnlock() {
  await platform().unlock.clear();
  await refreshUnlockStatus();
}

export async function changeMasterPassword(current: string, next: string) {
  const s = get().session;
  if (!s) return;
  await unwrapVaultKey(s.wrap, current);
  const wrap = await wrapVaultKey(s.key, next);
  set({ session: { ...s, wrap } });
  scheduleSave();
  await flushSaves();
  scheduleAutoSync(500);
}

export async function verifyMasterPassword(password: string) {
  const s = get().session;
  if (!s) throw new Error("Хранилище заблокировано");
  await unwrapVaultKey(s.wrap, password);
}

/* ------------------------------------------------------------------ clipboard */

export async function copySecret(entry: Entry | null, value: string, label: string) {
  const s = get().session;
  if (!value) return;
  const seconds = s?.local.security.clipboardClearSeconds ?? 30;
  try {
    await platform().copySecret(value, seconds);
    toast(seconds > 0 && label === "Пароль" ? `${label} скопирован, буфер очистится через ${seconds} с` : `${label} скопирован`);
    if (entry && label === "Пароль") mutate((d) => recordUse(d, entry.id), { sync: false });
  } catch {
    toast("Не удалось скопировать", "error");
  }
}

/* ------------------------------------------------------------------ sync */

let autoSyncTimer: ReturnType<typeof setTimeout> | undefined;
let syncRunning = false;

function scheduleAutoSync(delay = 8000) {
  if (!get().session?.local.webdav) return;
  clearTimeout(autoSyncTimer);
  autoSyncTimer = setTimeout(() => void syncNow({ silent: true }), delay);
}

export async function syncNow(opts: { silent?: boolean; password?: string } = {}) {
  const s = get().session;
  if (!s?.local.webdav || syncRunning) return;
  syncRunning = true;
  set({ sync: { status: "running", message: null, needsPassword: null } });
  try {
    const out = await runSync({ platform: platform(), deviceId: deviceId(), config: s.local.webdav, key: s.key, wrap: s.wrap, doc: s.doc, password: opts.password });
    if (out.kind === "needs-password") {
      set({ sync: { status: "error", message: out.reason === "legacy" ? "Нужен пароль от старой версии" : "Файл на сервере зашифрован другим паролем", needsPassword: out.reason } });
      return;
    }
    const cur = get().session;
    if (!cur) return;
    // Edits made while the sync was in flight are merged in, not overwritten.
    const doc = mergeDocs(cur.doc, out.doc).doc;
    if (out.keyReplaced) cur.key.destroy();
    set({ session: { key: out.key, wrap: out.wrap, doc, local: { ...cur.local, webdav: out.config } }, fileKeyId: out.key.keyId });
    scheduleSave();
    if (out.keyReplaced) {
      await platform().unlock.clear().catch(() => undefined);
      await refreshUnlockStatus();
      toast("Хранилище объединено с другим устройством. Настройте PIN заново");
    } else if (out.passwordChangedElsewhere) {
      toast("Мастер-пароль сменили на другом устройстве. Теперь он действует и здесь");
    }
    const { added, updated, removed } = out.stats;
    const changes = added + updated + removed;
    set({ sync: { status: "ok", message: null, needsPassword: null } });
    if (!opts.silent) toast(changes ? `Синхронизировано: новых ${added}, обновлено ${updated}, удалено ${removed}` : "Синхронизировано, изменений нет");
  } catch (error) {
    set({ sync: { status: "error", message: errorText(error), needsPassword: null } });
    if (!opts.silent) toast(errorText(error), "error");
  } finally {
    syncRunning = false;
  }
}

/* ------------------------------------------------------------------ import / export */

export type ImportKind = "csv" | "legacy" | "v2" | "unknown";

export function detectImport(text: string): ImportKind {
  if (extractLegacyEncrypted(text)) return "legacy";
  try {
    if (isEnvelope(JSON.parse(text))) return "v2";
  } catch {
    /* not JSON */
  }
  return text.includes(",") ? "csv" : "unknown";
}

export async function importText(text: string, password?: string): Promise<string> {
  const s = get().session;
  if (!s) throw new Error("Хранилище заблокировано");
  const kind = detectImport(text);
  if (kind === "csv") {
    const r = importCsv(s.doc, text, deviceId());
    mutate(() => r.doc);
    return `${r.source}: добавлено ${r.added}${r.skipped ? `, пропущено ${r.skipped}` : ""}`;
  }
  if (kind === "legacy") {
    if (!password) throw new Error("Нужен мастер-пароль от этого файла");
    const imported = await importLegacyText(text, password, deviceId());
    const merged = mergeDocs(s.doc, imported.doc);
    mutate(() => merged.doc);
    return `Pandora 0.x: добавлено ${merged.stats.added}, обновлено ${merged.stats.updated}`;
  }
  if (kind === "v2") {
    const env = parseEnvelope(text);
    let payload: unknown;
    if (env.keyId === s.key.keyId) payload = await openEnvelope(env, s.key);
    else {
      if (!password) throw new Error("Нужен мастер-пароль от этого файла");
      const opened = await unlockEnvelope(env, password);
      payload = opened.payload;
      opened.key.destroy();
    }
    const merged = mergeDocs(s.doc, parseDoc((payload as { doc?: unknown }).doc));
    mutate(() => merged.doc);
    return `Резервная копия: добавлено ${merged.stats.added}, обновлено ${merged.stats.updated}`;
  }
  throw new Error("Формат файла не распознан");
}

export async function exportEncrypted() {
  const s = get().session;
  if (!s) return;
  const env = await sealEnvelope({ kind: "sync", key: s.key, wrap: s.wrap, payload: { doc: s.doc }, deviceId: deviceId() });
  const name = `pandora-backup-${new Date().toISOString().slice(0, 10)}.pdv`;
  const r = await platform().saveExport(name, JSON.stringify(env), "application/octet-stream");
  if (r !== "cancelled") toast("Зашифрованная копия сохранена");
}

export async function exportPlainCsv(password: string) {
  await verifyMasterPassword(password);
  const s = get().session!;
  const csv = exportCsv(s.doc, (id) => folderPath(s.doc.folders, id));
  const r = await platform().saveExport(`pandora-${new Date().toISOString().slice(0, 10)}.csv`, csv, "text/csv");
  if (r !== "cancelled") toast("CSV сохранён. Удалите файл, когда он станет не нужен");
}

export async function removeLegacyCopy() {
  await platform().legacy.clear();
  set({ hasLegacy: false });
}

/* ------------------------------------------------------------------ auto-lock */

let lastActivity = Date.now();
let backgroundAt: number | null = null;
export const BACKGROUND_GRACE_MS = 15_000;

export function markActivity() {
  lastActivity = Date.now();
}

export function startLockWatch(): () => void {
  const p = platform();
  const timer = setInterval(() => {
    const s = get().session;
    if (!s) return;
    if (Date.now() - lastActivity > s.local.security.autoLockMinutes * 60_000) void lock("Хранилище заблокировано после бездействия");
  }, 5_000);
  const offSystem = p.onSystemLock(() => void lock());
  const offState = p.onAppState((active) => {
    const s = get().session;
    if (!active) {
      backgroundAt = Date.now();
      return;
    }
    if (s && backgroundAt && s.local.security.lockOnBackground && Date.now() - backgroundAt > BACKGROUND_GRACE_MS) void lock();
    backgroundAt = null;
    if (get().session) markActivity();
  });
  return () => {
    clearInterval(timer);
    offSystem();
    offState();
  };
}

/* ------------------------------------------------------------------ navigation helpers */

export function selectEntry(id: string | null) {
  set({ selectedId: id, editing: null });
}

export function openEntryMobile(id: string) {
  set({ selectedId: id, editing: null, mobileStack: ["entry"] });
}

export function startEdit(entry: Entry) {
  set((s) => ({ editing: structuredClone(entry), mobileStack: s.mobileStack.includes("edit") ? s.mobileStack : [...s.mobileStack, "edit"] }));
}

export function cancelEdit() {
  set((s) => ({ editing: null, mobileStack: s.mobileStack.filter((v) => v !== "edit") }));
}

export function popMobile(): boolean {
  const st = get().mobileStack;
  if (!st.length) return false;
  if (st[st.length - 1] === "edit") cancelEdit();
  else set({ mobileStack: st.slice(0, -1) });
  return true;
}
