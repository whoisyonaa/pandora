import { settingsCopy as copy } from "../content/settings";
import { create } from "zustand";
import { CorruptVaultError, DEFAULT_KDF, VaultKey, WrongPasswordError, envelopeWrap, isEnvelope, openEnvelope, openVerified, parseEnvelope, sealEnvelope, unlockEnvelope, unwrapVaultKey, wrapVaultKey, wrapFingerprint, type Envelope, type KeyWrap } from "../core/crypto";
import { isLogin, pairAccount, unpairAccount, type AutofillTarget } from "../core/autofill";
import type { AutofillBinding } from "../core/types";
import { cancelDerivations } from "../core/derive";
import { withPin } from "../core/collectionPins";
import { exportCsv } from "../core/csv";
import { LegacyPasswordError, extractLegacyEncrypted, importLegacyText, legacyDigest } from "../core/legacy";
import { parseDoc, parseLocal } from "../core/schema";
import type { Entry, EntryFilter, LocalState, SortMode, VaultDoc, WebDavConfig } from "../core/types";
import { pathLookup } from "../core/folders";
import { defaultLocal, emptyDoc, recordUse } from "../core/vault";
import { deviceId, platform } from "../platform";
import type { UnlockStatus } from "../platform/types";
import { inspectConnection, runSync, SyncCancelled, SyncPasswordError, type Preflight } from "./sync";
import { fileUrl, SyncError, isLocal, normalizeServer, normalizeWebDav, validateWebDav } from "./webdav";
import { documentsEqual, type Conflict, type Resolution, type Decisions } from "./conflicts";
import { hasKoofrWriteProof, KoofrError } from "./koofr";
import { canPersistSync, confirmCurrentVault, inspectDisk, payloadToSession, readArchive, UnverifiedWrite, writeVerified, type BackupInfo, type DiskState, type Session } from "./persistence";
import { bytesEqual, fromBase64, wipe } from "../core/bytes";
import { estimateStrength } from "../core/strength";

export type Phase = "boot" | "recover" | "unsupported" | "welcome" | "locked" | "unlocked";
export type Tab = "vault" | "generator" | "health" | "settings";
export type Toast = { id: number; text: string; tone: "info" | "error"; action?: { label: string; run: () => void } };


type Direction = import("./sync").SyncDirection;
export type SyncState = {
  direction?: Direction;
  status: "off" | "idle" | "running" | "ok" | "error";
  message: string | null;
  needsPassword: null | "legacy" | "foreign" | "changed";
  /** An unchanged check need not rotate the encrypted file just to store a time. */
  checkedAt?: string | null;
  retry?: { kind:"network" | "server"; at:number };
  actionRequired?: boolean;
};

export type SyncConflict = { direction?: Direction; etag: string; generation?: number; items: Conflict[]; doc: VaultDoc; requiresPassword: boolean };

type State = {
  phase: Phase;
  authRevision: number;
  notice: string | null;
  hasLegacy: boolean;
  unlockStatus: UnlockStatus | null;
  fileKeyId: string | null;
  session: Session | null;
  saveError: string | null;
  backups: BackupInfo[];
  diskIssue: DiskState["issue"];
  conflicts: SyncConflict | null;
  sync: SyncState;
  toasts: Toast[];
  filter: EntryFilter;
  query: string;
  sort: SortMode;
  selectedId: string | null;
  editing: Entry | null;
  editingInitial: { entry: Entry; persisted: boolean } | null;
  tab: Tab;
  mobileStack: ("entry" | "edit")[];
  offerQuickUnlock: boolean;
};

export const useStore = create<State>(() => ({
  phase: "boot",
  authRevision: 0,
  notice: null,
  hasLegacy: false,
  unlockStatus: null,
  fileKeyId: null,
  session: null,
  saveError: null,
  backups: [],
  diskIssue: null,
  conflicts: null,
  sync: { status: "off", message: null, needsPassword: null },
  toasts: [],
  filter: { kind: "all" },
  query: "",
  sort: "updated",
  selectedId: null,
  editing: null, editingInitial: null,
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
let pending: { session: Session } | null = null;
let exclusive = false;
let ordinaryWrites = 0;
let sessionEpoch = 0;
let syncEpoch = 0;

function current(): Session {
  const s = get().session;
  if (!s || get().phase !== "unlocked") throw new Error("Хранилище заблокировано");
  return s;
}

function ensureWritable() {
  if (exclusive) throw new Error("Завершается запись. Повторите действие через секунду");
  if (get().diskIssue) throw new Error("Требуется повторная проверка хранилища");
}

function showSaveFailure(error: unknown) {
  const text = errorText(error);
  set({ saveError: text });
  if (error instanceof UnverifiedWrite) {
    set({ diskIssue: "read" });
    void lock(text);
  } else if (get().session) {
    toast("Не удалось сохранить изменения", "error", { label: "Повторить", run: () => scheduleSave() });
  }
}

/** Coalesce ordinary same-turn mutations; retain the snapshot even if auto-lock masks the UI. */
function scheduleSave() {
  const session = get().session;
  if (!session || exclusive || get().diskIssue) return;
  if (pending) {
    pending.session = session;
    return;
  }
  const item = { session };
  pending = item;
  const io = platform();
  const device = deviceId();
  ordinaryWrites++;
  saveChain = saveChain.then(async () => {
    pending = null;
    // A failure of the preceding write can arrive after this item was queued.
    // Keep flushing normal locks, never write past an ambiguous disk result.
    if (get().diskIssue) return;
    const env = await writeVerified(io, device, item.session, false, bootEnvelope);
    bootEnvelope = env;
    if (get().saveError) set({ saveError: null });
  }).catch(showSaveFailure).finally(() => { ordinaryWrites--; });
}

/** Includes both queued and already-dispatched writes, even after masking on lock. */
export function hasPendingSave() {
  return exclusive || ordinaryWrites > 0;
}

export async function flushSaves() {
  let done;
  do {
    done = saveChain;
    await done;
  } while (done !== saveChain);
  const error = get().saveError;
  if (error) throw new Error(error);
}

/**
 * Critical actions (password change, imports, consuming a code, conflict resolution)
 * become visible only after an exact, authenticated readback. Normal edits cannot slip
 * between a successful verification and the commit of the new session.
 */
async function commitSession(previous: Session | null, next: Session, preserveCurrent = false) {
  if (previous) ensureWritable();
  if (exclusive || get().session !== previous) throw new Error("Хранилище изменилось. Повторите действие");
  exclusive = true;
  const io = platform();
  const epoch = sessionEpoch;
  try {
    await flushSaves();
    if (get().session !== previous || epoch !== sessionEpoch) throw new Error("Хранилище изменилось. Повторите действие");
    const write = writeVerified(io, deviceId(), next, preserveCurrent, bootEnvelope, previous ? undefined : damagedRevision);
    saveChain = write.then(() => undefined, () => undefined);
    const env = await write;
    if (epoch !== sessionEpoch || get().session !== previous) throw new Error("Хранилище заблокировано. Проверьте запись после входа");
    bootEnvelope = env;
    damagedRevision = undefined;
    if (previous) set({ session: next, fileKeyId: next.key.keyId, saveError: null });
  } catch (error) {
    if (error instanceof UnverifiedWrite) showSaveFailure(error);
    throw error;
  } finally {
    exclusive = false;
  }
}

/** Only shared, user-visible changes need an outgoing indicator. A local
 * privacy preference or an incidental copy counter must not start networking. */
function withPendingChanges(s: Session): LocalState {
  const { webdav } = s.local;
  return webdav && !webdav.pendingChanges
    ? { ...s.local, webdav:{ ...webdav, pendingChanges:true } } : s.local;
}

function sharedChanged(previous: Session, doc: VaultDoc, key: VaultKey, wrap: KeyWrap) {
  return previous.key !== key || previous.wrap !== wrap || !documentsEqual(previous.doc, doc);
}

export function mutate(fn: (doc: VaultDoc) => VaultDoc, opts: { sync?: boolean } = {}) {
  const s = get().session;
  if (!s) return;
  ensureWritable();
  const doc = parseDoc(fn(s.doc));
  set({ session: { ...s, doc, local: opts.sync === false ? s.local : withPendingChanges(s) } });
  scheduleSave();
  if (opts.sync !== false) scheduleAutoSync();
}

export async function commitDoc(fn: (doc: VaultDoc) => VaultDoc) {
  const s = current();
  const doc = parseDoc(fn(s.doc));
  await commitSession(s, { ...s, doc, local:withPendingChanges(s) });
  scheduleAutoSync();
}

/** Save the filter and its device-local shortcut as a single verified write.
 * Pinning alone keeps the shared revision, ETag and pending queue untouched. */
export async function commitCollection(fn: (doc: VaultDoc) => VaultDoc, id: string, pinned: boolean) {
  const s = current();
  const candidate = fn(s.doc);
  const changed = candidate !== s.doc;
  const doc = changed ? parseDoc(candidate) : s.doc;
  const local = withPin(changed ? withPendingChanges(s) : s.local, doc, id, pinned);
  if (!changed && local === s.local) return;
  await commitSession(s, { ...s, doc, local:parseLocal(local) });
  if (changed) scheduleAutoSync();
}

export async function changeAutofillBinding(change: { add: AutofillTarget; expected: Entry } | { remove: AutofillBinding }) {
  const s = current();
  if ("add" in change) {
    const expected = change.expected;
    const entry = s.doc.entries.find(e => e.id === expected.id);
    if (!entry || !isLogin(entry)) throw new Error("Аккаунт недоступен");
    if (entry.rev !== expected.rev || entry.deviceId !== expected.deviceId || entry.updatedAt !== expected.updatedAt ||
        entry.title !== expected.title || entry.username !== expected.username || entry.password !== expected.password) {
      throw new Error("Аккаунт изменился. Выберите его заново");
    }
  }
  const local = "add" in change ? pairAccount(s.local, change.add, change.expected.id) : unpairAccount(s.local, change.remove);
  await commitSession(s, { ...s, local: parseLocal(local) });
}

function invalidateSync() {
  clearScheduledSync();
  syncEpoch += 1;
  activeSync = null;
  retryDelay = 15_000;
}

export function updateLocal(fn: (local: LocalState) => LocalState) {
  const s = get().session;
  if (!s) return;
  ensureWritable();
  const patch = fn(s.local);
  const local = parseLocal(patch);
  if (patch.webdav !== s.local.webdav) {
    invalidateSync();
    set({ sync: { status: local.webdav ? "idle" : "off", message: null, needsPassword: null }, conflicts: null });
  }
  set({ session: { ...s, local } });
  scheduleSave();
}

/* ------------------------------------------------------------------ boot */

let bootEnvelope: Envelope | null = null;
let damagedRevision: string | undefined;

// Never enroll against the data key alone. Password changes rewrap that same key,
// so a stale device blob must stop matching even if its OS deletion was interrupted.
const quickId = async (wrap: KeyWrap) => "wrap-v3/" + await wrapFingerprint(wrap);
// 1.0 has only a device key ID. It is a candidate, not proof of eligibility:
// accept it only after decrypting a genuine unbound 1.0 payload (unlockWithKey).
async function quickCandidate(id: string | null | undefined, wrap: KeyWrap) {
  return !!id && (id === await quickId(wrap) || id === wrap.keyId); // 1.0 enrollments only
}

export async function boot() {
  cancelDerivations();
  invalidateSync();
  const epoch = ++sessionEpoch;
  const p = platform();
  const disk = await inspectDisk(p);
  let legacyError = false;
  const legacy = await p.legacy.read().catch(() => { legacyError = true; return null; });
  const hasLegacy = Boolean(legacy && extractLegacyEncrypted(legacy));
  const deviceStatus = await p.unlock.status().catch(() => null);
  const unlockStatus = disk.env && await quickCandidate(deviceStatus?.keyId, disk.env) ? deviceStatus : null;
  if (sessionEpoch !== epoch) return;
  bootEnvelope = disk.env;
  damagedRevision = disk.damagedRevision;
  const invalidLegacy = !disk.env && legacy !== null && !hasLegacy;
  const issue = disk.issue ?? (!disk.env && legacyError ? "read" : invalidLegacy ? "corrupt" : null);
  const notice = disk.notice ?? (!disk.env && legacyError ? "Не удалось проверить данные прошлой версии. Повторите чтение" :
    invalidLegacy ? "Не удалось распознать местную копию Pandora 0.x. Она не изменена. Проверьте резервную копию" : null);
  const keyId = disk.env?.keyId ?? null;
  set({
    phase: issue ? "recover" : disk.env ? "locked" : "welcome",
    hasLegacy, notice, backups: disk.backups, diskIssue: issue, session: null, fileKeyId: keyId, saveError: null,
    unlockStatus,
    sync: { status: "off", message: null, needsPassword: null },
    conflicts: null,
    selectedId: null, editing: null, editingInitial: null, mobileStack: [], query: "", toasts: [], offerQuickUnlock: false,
  });
}

async function refreshUnlockStatus() {
  const epoch = sessionEpoch;
  const st = await platform().unlock.status().catch(() => null);
  const wrap = get().session?.wrap ?? bootEnvelope;
  const match = wrap && await quickCandidate(st?.keyId, wrap);
  if (epoch === sessionEpoch) set({ unlockStatus: !st?.keyId || match ? st : null });
}

/** A previous system lock or an invisible activity cannot open a session.
 * Check again after native calls, even when no worker is running. */
function requireForeground(epoch: number) {
  if (epoch !== sessionEpoch) throw new Error("Сеанс уже изменился");
  if (backgroundAt !== null) {
    void lock();
    throw new Error("Для входа вернитесь в Pandora и повторите действие");
  }
}

function enter(session: Session, epoch: number, extra: Partial<State> = {}) {
  requireForeground(epoch);
  sessionEpoch += 1;
  invalidateSync();
  const active = !!session.local.webdav;
  set({
    session, phase: "unlocked", fileKeyId: session.key.keyId, diskIssue: null, notice: null, saveError: null,
    filter: { kind: "all" }, query: "", selectedId: null, editing: null, editingInitial: null, mobileStack: [], tab: "vault", conflicts: null,
    sync: { status: active ? "idle" : "off", message: null, needsPassword: null },
    ...extra,
  });
  markActivity();
  void platform().setScreenProtection(session.local.security.screenProtection).catch(() => {
    if (get().session?.key === session.key) toast("Не удалось применить защиту экрана. Проверьте системные ограничения", "error");
  });
  if (active) scheduleAutoSync(1200);
}

/* ------------------------------------------------------------------ create / migrate / unlock */

function ensureWelcome() {
  if (get().phase !== "welcome" || get().session || get().diskIssue || exclusive) throw new Error("На устройстве уже есть хранилище");
}

async function installNew(session: Session, epoch: number, extra: Partial<State> = {}) {
  try {
    ensureWelcome();
    const disk = await inspectDisk(platform());
    requireForeground(epoch);
    if (disk.issue || disk.env) throw new Error("На диске уже есть данные. Откройте приложение заново");
    await commitSession(null, session);
    enter(session, epoch, { offerQuickUnlock: true, ...extra });
  } catch (error) {
    session.key.destroy();
    if (error instanceof UnverifiedWrite) await boot();
    throw error;
  }
}

export async function createVault(password: string) {
  ensureWelcome();
  const epoch = sessionEpoch;
  if (password.length < 10 || estimateStrength(password).score < 2) throw new Error("Нужен более надёжный мастер-пароль");
  const key = VaultKey.generate();
  try {
    const wrap = await wrapVaultKey(key, password);
    await installNew({ key, wrap, doc: emptyDoc(), local: defaultLocal() }, epoch);
  } catch (error) {
    key.destroy();
    throw error;
  }
}

/** Upgrade never connects to a legacy account or copies an obsolete quick-unlock secret. */
export async function migrateLegacy(password: string, fileText?: string): Promise<{ entries: number; trashed: number; folders: number }> {
  ensureWelcome();
  const epoch = sessionEpoch;
  const raw = fileText ?? (await platform().legacy.read());
  requireForeground(epoch);
  if (!raw) throw new Error("Старое хранилище не найдено");
  const imported = await importLegacyText(raw, password, deviceId());
  requireForeground(epoch);
  const doc = parseDoc(imported.doc);
  const key = VaultKey.generate();
  try {
    const wrap = await wrapVaultKey(key, password);
    const local = defaultLocal();
    local.security.autoLockMinutes = imported.autoLockMinutes ?? 5;
    local.legacy = { migratedAt: new Date().toISOString(), sourceEntries: doc.entries.length,
      ...(fileText === undefined ? { sourceDigest: await legacyDigest(raw) } : {}),
      ...(imported.webdav ? { webdavHint: imported.webdav } : {}) };
    await installNew({ key, wrap, doc, local }, epoch, { hasLegacy: !fileText || get().hasLegacy });
    return imported.stats;
  } catch (error) {
    key.destroy();
    throw error;
  }
}

export async function previewArchive(text: string, password: string): Promise<VaultDoc> {
  const session = await readArchive(text, password);
  try { return session.doc; } finally { session.key.destroy(); }
}

function kdfForRenewal({ kdf }: KeyWrap) {
  return { m: Math.max(DEFAULT_KDF.m, kdf.m), t: Math.max(DEFAULT_KDF.t, kdf.t), p: Math.max(DEFAULT_KDF.p, kdf.p) };
}

/** Only reachable before unlock, after the user explicitly reviewed and confirmed this file. */
export async function restoreArchive(text: string, password: string) {
  const phase = get().phase;
  const epoch = sessionEpoch;
  if (get().session || !["welcome", "recover"].includes(phase) || get().diskIssue === "read") {
    throw new Error("Нельзя заменить основное хранилище сейчас. Повторите чтение");
  }
  const archive = await readArchive(text, password);
  // Re-use the document IDs for later merging, not the encryption or device
  // identity. Attaching a former server will need its own password again.
  archive.key.destroy();
  requireForeground(epoch);
  const key = VaultKey.generate();
  try {
    const wrap = await wrapVaultKey(key, password, kdfForRenewal(archive.wrap));
    const restored = { ...archive, key, wrap };
    const disk = await inspectDisk(platform());
    requireForeground(epoch);
    if (get().phase !== phase) throw new Error("Устройство изменилось. Повторите проверку");
    if (disk.issue === "read" || (phase === "welcome" && (disk.env || disk.issue))) throw new Error("Не удалось проверить текущее хранилище");
    if (disk.damagedRevision !== damagedRevision || (disk.env && disk.env.payload.ct !== bootEnvelope?.payload.ct))
      throw new Error("Содержимое основного файла изменилось. Повторите чтение");
    await commitSession(null, restored, true);
    const cleared = await clearVerified().then(() => true, () => false);
    if (epoch !== sessionEpoch || get().phase !== phase) throw new Error("Копия записана. Откройте её заново");
    enter(restored, epoch, { offerQuickUnlock: true, unlockStatus: null });
    if (!cleared) toast("Старый быстрый вход не подходит к копии, но удалить его с устройства не удалось", "error");
  } catch (error) {
    key.destroy();
    if (error instanceof UnverifiedWrite) await boot();
    throw error;
  }
}

async function unlockUsing(open: (env: Envelope) => Promise<{key: VaultKey; payload: unknown}>) {
  if (get().phase !== "locked" || exclusive) throw new Error("Хранилище сейчас недоступно");
  const epoch = sessionEpoch;
  const env = bootEnvelope;
  if (!env) throw new Error("Откройте хранилище заново");
  let key: VaultKey | undefined;
  try {
    const opened = await open(env);
    key = opened.key;
    const s = payloadToSession(opened.payload, key, envelopeWrap(env));
    if (sessionEpoch !== epoch || get().phase !== "locked") throw new Error("Сеанс уже изменился");
    enter(s, epoch, { offerQuickUnlock: get().unlockStatus?.keyId === env.keyId });
  } catch (error) {
    key?.destroy();
    if (epoch === sessionEpoch && error instanceof CorruptVaultError) {
      set({ phase: "recover", diskIssue: "corrupt", notice: errorText(error) });
    }
    throw error;
  }
}

export async function unlockWithPassword(password: string) {
  await unlockUsing((env) => unlockEnvelope(env, password));
}

export const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 16)));

/** A suspended WebView may replay the frame after a lock and a fresh login screen. */
export async function nextAuthFrame() {
  const epoch = sessionEpoch;
  await nextFrame();
  requireForeground(epoch);
}

async function unlockWithKey(rawKey: string, keyId: string) {
  const epoch = sessionEpoch;
  const stale = () => {
    const message = "Быстрый вход устарел. Войдите по мастер-паролю";
    if (epoch === sessionEpoch && get().phase === "locked") set({ unlockStatus: null, notice: message });
    return new Error(message);
  };
  await unlockUsing(async (env) => {
    if (!await quickCandidate(keyId, env)) throw stale();
    const key = VaultKey.fromExport(rawKey, env.keyId);
    try {
      const { payload, bound } = await openVerified(env, key);
      if (keyId === env.keyId && bound) throw stale();
      return { key, payload };
    } catch (error) {
      key.destroy();
      // A device shortcut alone cannot diagnose file corruption. Try the
      // master password before offering recovery or modifying any OS state.
      if (error instanceof CorruptVaultError) throw stale();
      throw error;
    }
  });
}

export async function unlockWithPin(pin: string): Promise<number> {
  if (!/^\d{4,12}$/.test(pin) || get().phase !== "locked") throw new Error("PIN — от 4 до 12 цифр");
  const epoch = sessionEpoch;
  const res = await platform().unlock.unlockPin(pin);
  requireForeground(epoch);
  if (res.key && res.keyId) await unlockWithKey(res.key, res.keyId);
  else await refreshUnlockStatus();
  return res.attemptsLeft;
}

export async function unlockWithBiometric() {
  const epoch = sessionEpoch;
  if (get().phase !== "locked" || backgroundAt !== null) throw new Error("Для входа вернитесь в Pandora");
  const res = await platform().unlock.unlockBiometric();
  requireForeground(epoch);
  await unlockWithKey(res.key, res.keyId);
}

export async function lock(reason?: string) {
  cancelDerivations();
  const s = get().session;
  const { phase, fileKeyId, authRevision } = get();
  if (phase === "boot") return;
  invalidateSync();
  const epoch = ++sessionEpoch;
  // A pre-login lock also drops input, previews and delayed submit handlers.
  // A first/restore write may already have reached native storage. In that case
  // re-read after the write settles instead of guessing whether it succeeded.
  if (!s && !exclusive && fileKeyId === (bootEnvelope?.keyId ?? null)) {
    set({ authRevision: authRevision + 1, toasts: [] });
    return;
  }
  // Remove visible secrets synchronously, before waiting for a disk or network operation.
  set({
    session: null, phase: "boot", authRevision: authRevision + 1, editing: null, editingInitial: null, selectedId: null, mobileStack: [], query: "", notice: null,
    toasts: [], offerQuickUnlock: false, conflicts: null, filter: { kind: "all" },
    sync: { status: "off", message: null, needsPassword: null },
  });
  const [failure, protectedScreen] = await Promise.all([
    flushSaves().then(() => null, (e) => errorText(e)),
    // A user's display preference only applies inside their unlocked vault.
    s?.local.security.screenProtection === false
      ? platform().setScreenProtection(true).then(() => true, () => false)
      : true,
  ]);
  s?.key.destroy();
  if (epoch !== sessionEpoch) return;
  await boot();
  if (failure) set({ notice: "Последние изменения могли не сохраниться. " + failure });
  else if (reason && !get().diskIssue) set({ notice: reason });
  if (!protectedScreen) set({ notice: [get().notice, "Защита экрана не подтверждена. Проверьте системные ограничения"].filter(Boolean).join(" ") });
}

/* ------------------------------------------------------------------ security settings */

/** Never display an apparently successful privacy toggle on a rejected native or disk write. */
export async function changeScreenProtection(enabled: boolean) {
  const s = current();
  ensureWritable();
  if (s.local.security.screenProtection === enabled) return;
  const local = parseLocal({ ...s.local, security: { ...s.local.security, screenProtection: enabled } });
  const native = platform();
  try {
    await native.setScreenProtection(enabled);
  } catch {
    throw new Error("Не удалось изменить защиту экрана. Проверьте системные ограничения");
  }
  try {
    await commitSession(s, { ...s, local });
  } catch (error) {
    // On lock default to protected, not the less restrictive value submitted in the form.
    const rollback = get().session?.local.security.screenProtection ?? true;
    try { await native.setScreenProtection(rollback); }
    catch { throw new Error("Защита экрана не подтверждена. Перезапустите Pandora"); }
    throw error;
  }
}

export async function setPin(pin: string) {
  const s = current();
  ensureWritable();
  if (!/^\d{4,12}$/.test(pin)) throw new Error("PIN — от 4 до 12 цифр");
  const id = await quickId(s.wrap);
  if (get().session?.wrap !== s.wrap) throw new Error("Сеанс изменился");
  await platform().unlock.enrollPin(s.key.exportRaw(), id, pin);
  await refreshUnlockStatus();
  const status = get().unlockStatus;
  if (get().session?.wrap !== s.wrap || !status?.pin || status.keyId !== id)
    throw new Error("Устройство не подтвердило настройку PIN. Войдите по мастер-паролю");
}

export async function setBiometric(enabled: boolean) {
  const s = current();
  ensureWritable();
  if (enabled) {
    const id = await quickId(s.wrap);
    if (get().session?.wrap !== s.wrap) throw new Error("Сеанс изменился");
    if (get().unlockStatus?.keyId !== id) throw new Error("Сначала обновите локальный PIN");
    await platform().unlock.enrollBiometric(s.key.exportRaw(), id);
  }
  else await platform().unlock.disableBiometric();
  await refreshUnlockStatus();
  if (get().session?.wrap !== s.wrap || get().unlockStatus?.biometric !== enabled)
    throw new Error("Устройство не подтвердило настройку биометрии");
}

/** Treat a native acknowledgement and the observed resulting status as one operation. */
async function clearVerified() {
  const device = platform().unlock;
  await device.clear();
  const status = await device.status();
  if (status.pin !== false || status.biometric !== false || status.keyId != null)
    throw new Error("Не удалось подтвердить отключение быстрого входа");
}

export async function removeQuickUnlock() {
  const s = current();
  ensureWritable();
  try { await clearVerified(); }
  catch { throw new Error("Не удалось подтвердить отключение быстрого входа"); }
  finally { await refreshUnlockStatus(); }
  if (get().session?.wrap !== s.wrap) throw new Error("Сеанс изменился");
}

async function verifyAgainst(s: Session, password: string) {
  const opened = await unwrapVaultKey(s.wrap, password);
  const candidate = fromBase64(opened.exportRaw());
  try {
    if (get().session?.key !== s.key || get().session?.wrap !== s.wrap) throw new Error("Сеанс изменился. Повторите действие");
    const currentKey = fromBase64(s.key.exportRaw());
    try {
      if (!bytesEqual(candidate, currentKey)) throw new CorruptVaultError("Пароль не соответствует открытому хранилищу");
    } finally { wipe(currentKey); }
  } finally {
    wipe(candidate);
    opened.destroy();
  }
}

export async function changeMasterPassword(currentPassword: string, next: string) {
  const s = current();
  if (next.length < 10 || estimateStrength(next).score < 2) throw new Error("Нужен более надёжный мастер-пароль");
  await verifyAgainst(s, currentPassword);
  const wrap = await wrapVaultKey(s.key, next, kdfForRenewal(s.wrap), s.wrap.wrapAt);
  const latest = current();
  if (latest.key !== s.key || latest.wrap !== s.wrap) throw new Error("Сеанс изменился. Повторите действие");
  invalidateSync();
  set({ sync: { status: latest.local.webdav ? "idle" : "off", message: null, needsPassword: null }, conflicts: null });
  try {
    await commitSession(latest, { ...latest, wrap, local:withPendingChanges(latest) }, true);
  } catch (error) {
    if (get().session === latest && !get().diskIssue) scheduleAutoSync();
    throw error;
  }
  try {
    await removeQuickUnlock();
  } catch {
    await refreshUnlockStatus();
    toast("Пароль изменён, но отключить быстрый вход не удалось. Проверьте настройки", "error");
  }
  scheduleAutoSync(500);
}

export async function verifyMasterPassword(password: string) {
  await verifyAgainst(current(), password);
}

/* ------------------------------------------------------------------ clipboard */

export async function copySecret(entry: Entry | null, value: string, label: string, codeId?: string): Promise<boolean> {
  const s = get().session;
  if (!s || !value) return false;
  if (entry) {
    const current = s.doc.entries.find((e) => e.id === entry.id);
    if (!current || current.updatedAt !== entry.updatedAt || current.rev !== entry.rev || current.deviceId !== entry.deviceId ||
        current.deletedAt !== entry.deletedAt ||
        (codeId && (current.deletedAt || !current.backupCodes?.some((code) => code.id === codeId && !code.usedAt && code.value === value)))) {
      toast("Запись изменилась. Откройте её ещё раз", "error");
      return false;
    }
  }
  const seconds = s.local.security.clipboardClearSeconds;
  try { await platform().copySecret(value, seconds); }
  catch {
    if (get().session?.key === s.key) toast("Не удалось скопировать", "error");
    return false;
  }
  if (get().session?.key !== s.key) return false;
  toast(seconds > 0 && label === "Пароль" ? `${label} скопирован, таймер очистки: ${seconds} с` : `${label} скопирован`);
  // The clipboard succeeded. Do not report a failed copy if only optional usage metadata is busy.
  if (entry && label === "Пароль" && !exclusive && !get().diskIssue &&
      get().session?.doc.entries.some((e) => e.id === entry.id && !e.deletedAt)) {
    try { mutate((d) => recordUse(d, entry.id), { sync: false }); }
    catch { toast("Не удалось обновить счётчик использования", "error"); }
  }
  return true;
}

/* ------------------------------------------------------------------ sync */

let autoSyncTimer: ReturnType<typeof setTimeout> | undefined;
type Flight = { epoch: number; again: boolean };
let activeSync: Flight | null = null;
let retryDelay = 15_000;
let conflictGeneration = 0;
type SyncOptions = { direction?: Direction; password?: string; decisions?: Decisions; reviewedDoc?: VaultDoc };

function clearScheduledSync() {
  clearTimeout(autoSyncTimer);
  autoSyncTimer = undefined;
}

function scheduleAutoSync(delay = 8000) {
  const s = get();
  if (!s.session?.local.webdav || s.conflicts || s.sync.needsPassword || s.sync.actionRequired) return;
  // A new edit must not reset an existing server backoff or postpone it.
  if (s.sync.retry && autoSyncTimer !== undefined) return;
  clearScheduledSync();
  if (s.sync.retry) set({ sync:{ ...s.sync, retry:{ ...s.sync.retry, at:Date.now() + delay } } });
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = undefined;
    void syncNow({ silent:true });
  }, delay);
}

/** The OS online event is only a hint, never evidence that a private host
 * is reachable. Do not accelerate a server-requested pause or rejected login. */
export async function resumeSync() {
  const s = get();
  if (s.phase !== "unlocked" || s.sync.retry?.kind !== "network" || s.editing || exclusive ||
      backgroundAt !== null || s.conflicts || s.sync.needsPassword || s.sync.actionRequired) return;
  await syncNow({ silent:true });
}

function preflightGuard(s: Session) {
  const epoch = syncEpoch;
  return () => {
    if (epoch !== syncEpoch || get().session !== s || get().phase !== "unlocked" || get().editing || exclusive)
      throw new Error("Сеанс или хранилище изменилось. Проверьте подключение ещё раз");
  };
}

function sameDestination(prev: WebDavConfig, next: WebDavConfig) {
  const target = targetIdentity(next);
  return !!target && (prev.provider ?? "webdav") === (next.provider ?? "webdav") &&
    target === targetIdentity(prev) && (isLocal(next) || next.username.trim() === prev.username.trim());
}

function sameImport(prev: WebDavConfig, next: WebDavConfig) {
  return isLocal(next) || (prev.legacyRemotePath === next.legacyRemotePath && prev.legacyMerged === next.legacyMerged);
}

export function connectionWarning(prev: WebDavConfig | null, next: WebDavConfig | null) {
  if (!prev) return null;
  const same = next && sameDestination(prev, next);
  if (prev.pendingPublish && (!next || !same || !sameImport(prev, next))) return "receipt";
  if (prev.pendingChanges && !same) return "edits";
  return null;
}

// A token rotation is not a new vault. Reuse only the committed identity's
// history, never revision metadata copied from an editable settings form.
function connectionTarget(config: WebDavConfig, prev: WebDavConfig | null): WebDavConfig {
  const invalid = validateWebDav(config);
  if (invalid) throw new Error(invalid);
  const local = isLocal(config);
  const same = prev && sameDestination(prev, config);
  return {
    provider: config.provider ?? "webdav",
    url: normalizeTarget(config), username: local ? "" : config.username.trim(),
    password: config.password, remotePath: config.remotePath.trim(),
    ...(config.provider === "koofr" && config.koofrProof ? { koofrProof:config.koofrProof } : {}),
    legacyRemotePath: local ? null : config.legacyRemotePath, legacyMerged: local || config.legacyMerged,
    lastSyncAt: same ? prev.lastSyncAt : null, lastEtag: same ? prev.lastEtag : null,
    ...(same ? { baseline: prev.baseline, lastWrap: prev.lastWrap, lastRevision: prev.lastRevision } : {}),
    ...(prev?.pendingChanges ? { pendingChanges:true } : {}),
    ...(same && local && prev.confirmedState ? { confirmedState:prev.confirmedState } : {}),
    ...(same && prev.pendingPublish && sameImport(prev, config) ? { pendingPublish:prev.pendingPublish } : {}),
  };
}

export async function testSyncConnection(config: WebDavConfig) {
  const s = current();
  ensureWritable();
  const target = connectionTarget(config, s.local.webdav);
  const { snapshot, legacyReady } = await inspectConnection(platform(), target, preflightGuard(s));
  if (legacyReady) return copy.oldFound;
  if (!snapshot) return copy.available;
  if (!snapshot.etag) return copy.readOnly;
  return snapshot.revision ? copy.found + " " + copy.version + " " + snapshot.revision : copy.found;
}

export async function saveSyncConfig(config: WebDavConfig | null, reviewed?: WebDavConfig | null, receiveExisting = false) {
  const s = current();
  ensureWritable();
  const prev = s.local.webdav;
  if (reviewed !== undefined && reviewed !== prev)
    throw new Error("Состояние подключения изменилось. Проверьте его и повторите действие");
  const clean = config ? connectionTarget(config, prev) : null;
  const guard = preflightGuard(s);
  if (clean?.provider === "koofr") {
    if (!await hasKoofrWriteProof(clean)) throw new KoofrError("unsafe-write");
    guard();
  }
  const legacy = { ...s.local.legacy };
  delete legacy.webdavHint;
  const local = parseLocal({ ...s.local, webdav: clean, legacy });
  const preflight = local.webdav ? await inspectConnection(platform(), local.webdav, guard) : undefined;
  if (preflight) guard();
  if (receiveExisting && !preflight?.snapshot) throw new SyncError(copy.empty);
  invalidateSync();
  try {
    await commitSession(s, { ...s, local });
  } catch (error) {
    if (get().session) set({ sync: { status: prev ? "error" : "off", message: errorText(error), needsPassword: null } });
    throw error;
  }
  set({ sync: { status: clean ? "idle" : "off", message: null, needsPassword: null }, conflicts: null });
  if (clean) await syncNow({ preflight, direction:receiveExisting ? "receive" : undefined });
}

function normalizeTarget(config: WebDavConfig) {
  return isLocal(config) ? normalizeServer(config.url) : normalizeWebDav(config.url);
}

function targetIdentity(config: WebDavConfig) {
  try { return fileUrl(normalizeTarget(config), config.remotePath); }
  catch { return null; }
}

export function dismissConflicts(expected?: SyncConflict) {
  const pending = expected ?? get().conflicts;
  if (!pending || get().conflicts !== pending) return;
  const sync: SyncState = { status:"error", message:"Конфликт не разрешён. Изменения остались на устройстве", needsPassword:null, actionRequired:true };
  set({ conflicts:null, sync });
}

export async function resolveSync(items: Resolution[], password?: string, expected?: SyncConflict) {
  const pending = expected ?? get().conflicts;
  if (!pending || get().conflicts !== pending) return;
  if (pending.doc !== current().doc) {
    toast("Копия изменилась. Сравните версии ещё раз", "error");
    await syncNow({ password, direction:pending.direction });
    return;
  }
  const opts = { direction:pending.direction, decisions:{ etag:pending.etag, items }, password, reviewedDoc:pending.doc };
  await syncNow(opts);
}

type InternetSyncOptions = SyncOptions & { silent?: boolean; preflight?: Preflight };

export async function syncNow(opts: InternetSyncOptions = {}) {
  const s = get().session;
  if (!s?.local.webdav || get().diskIssue || get().phase !== "unlocked") return;
  if (opts.silent && (get().conflicts || get().sync.needsPassword || get().sync.actionRequired)) return;
  if (backgroundExpired(s) || (opts.silent && idleExpired(s))) {
    await lock("Хранилище заблокировано после бездействия");
    return;
  }
  if (activeSync?.epoch === syncEpoch) {
    activeSync.again = true;
    return;
  }
  clearScheduledSync();
  if (exclusive || get().editing) {
    if (!opts.silent) toast("Завершите редактирование перед синхронизацией");
    scheduleAutoSync(1800);
    return;
  }
  if (opts.reviewedDoc && opts.reviewedDoc !== s.doc) {
    toast("Копия изменилась. Сравните версии ещё раз", "error");
    opts = { ...opts, decisions:undefined, reviewedDoc:undefined };
  }
  const task: Flight = { epoch: syncEpoch, again: false };
  activeSync = task;
  const sameSession = () => task.epoch === syncEpoch && activeSync === task;
  let durable = s;
  const snapshotCurrent = () => sameSession() && !exclusive && get().session === durable && !get().editing;
  set({ sync: { status: "running", message: null, needsPassword: null } });
  let adopted: VaultKey | undefined;
  try {
    await flushSaves();
    if (!snapshotCurrent()) throw new SyncCancelled();
    const io = platform(), device = deviceId();
    const out = await runSync({
      platform: io, deviceId: device, config: s.local.webdav, key: s.key, wrap: s.wrap, doc: s.doc,
      direction: opts.direction, password: opts.password, decisions: opts.decisions, preflight: opts.preflight, current: snapshotCurrent,
      rememberPublish: async proof => {
        if (!snapshotCurrent() || !durable.local.webdav) throw new SyncCancelled();
        const local = parseLocal({ ...durable.local, webdav:{ ...durable.local.webdav, pendingPublish:proof } });
        const staged = { ...durable, local };
        await commitSession(durable, staged);
        durable = staged;
      },
      beforePublish: ({ doc, key, wrap, config }) => {
        return canPersistSync(io, device, { doc, key, wrap, local:{ ...durable.local, webdav:config } }, bootEnvelope);
      },
    });
    if (out.kind === "done" && out.keyReplaced) adopted = out.key;
    if (!snapshotCurrent()) throw new SyncCancelled();
    if (out.kind === "needs-password") {
      const messages = {
        legacy: "Нужен пароль от файла прошлой версии",
        foreign: copy.needPassword,
        changed: "Мастер-пароли различаются. Проверьте серверную копию перед подтверждением",
      };
      set({ sync: { status: "error", direction: opts.direction, message: messages[out.reason], needsPassword: out.reason }, conflicts: null });
      if (!opts.silent) toast(messages[out.reason]);
      return;
    }
    if (out.kind === "conflict") {
      set({
        sync: { status: "error", message: "Есть параллельные изменения", needsPassword: null },
        conflicts: { direction:opts.direction, generation: ++conflictGeneration, items: out.items, etag: out.etag, doc: s.doc, requiresPassword: !!opts.password },
      });
      return;
    }

    if (out.notModified) {
      // No user data or provider state changed. Verify the exact file we
      // opened, but don't re-encrypt it or consume a backup rotation slot.
      try { await confirmCurrentVault(io, bootEnvelope); }
      catch (error) {
        if (!snapshotCurrent()) throw new SyncCancelled();
        throw error;
      }
      if (!snapshotCurrent()) throw new SyncCancelled();
      retryDelay = 15_000;
      set({ sync:{ status:"ok", message:null, needsPassword:null, checkedAt:out.config.lastSyncAt }, conflicts:null });
      if (!opts.silent) toast("Синхронизировано, изменений нет");
      return;
    }

    const changed = sharedChanged(s, out.doc, out.key, out.wrap);
    const local = parseLocal({ ...durable.local, webdav:out.config });
    // A permanent remote deletion wins on the shared document. It must
    // not consume the only device copy of an unsynchronized offline edit.
    // User decisions can also discard local fields within the backup interval.
    const protect = out.keyReplaced || out.passwordChangedElsewhere || out.stats.removed > 0 ||
      out.recoveredPublish || !!out.recognisedSplits || !!opts.decisions?.items.length;
    await commitSession(durable, { key:out.key, wrap:out.wrap, doc:changed ? out.doc : s.doc, local }, protect);
    adopted = undefined;
    if (out.keyReplaced) s.key.destroy();
    if (!sameSession()) return;
    if (out.keyReplaced || out.passwordChangedElsewhere) {
      await clearVerified().catch(() => { if (sameSession()) toast("Проверьте настройки быстрого входа", "error"); });
      await refreshUnlockStatus();
      if (!sameSession()) return;
      toast(out.keyReplaced ? "Хранилища объединены. Настройте быстрый вход заново" : "Теперь действует мастер-пароль с другого устройства");
    }
    const { added, updated, removed } = out.stats;
    retryDelay = 15_000;
    set({ sync: { status: "ok", message: null, needsPassword: null }, conflicts: null });
    if (removed && io.kind !== "web") {
      toast("После синхронизации удалено: " + removed + ". Предыдущая версия в копиях: Настройки → Загрузить записи");
    } else if (!opts.silent) {
      if (opts.direction === "receive") toast(changed ? copy.received : copy.same);
      else if (out.recoveredPublish) toast("Сервер подтвердил предыдущую запись");
      else if (out.recognisedSplits) toast(out.recognisedSplits === 1
        ? "Оба варианта уже сохранены. Более поздние изменения сверены"
        : "Подтверждены пары записей: " + out.recognisedSplits + ". Более поздние изменения сверены");
      else if (added + updated + removed)
        toast("Получено: " + added + " новых, " + updated + " обновлено, " + removed + " удалено");
      else if (out.uploaded) toast(opts.direction === "send" ? copy.sendOk : "Изменения отправлены");
      // A smart filter, folder, policy or password wrap may change with no
      // visible change to the entry count. Never call a new revision empty.
      else toast(out.config.lastEtag && out.config.lastEtag === s.local.webdav.lastEtag
        ? "Синхронизировано, изменений нет" : "Синхронизация завершена");
    }
  } catch (error) {
    if (!sameSession()) return;
    if (error instanceof UnverifiedWrite) {
      showSaveFailure(error);
      return;
    }
    if (error instanceof SyncCancelled) {
      task.again = true;
      set({ sync: { status: "idle", message: null, needsPassword: null } });
      return;
    }
    // A staged PUT can already be committed even if the reply or final
    // local save failed. Do not invite the user to resubmit old choices.
    const staged = durable !== s;
    const message = (staged ? "Не удалось подтвердить отправку. " : "") + errorText(error);
    const transient = error instanceof SyncError && (error.status === 0 || error.status === 429 || (error.status ?? 0) >= 500);
    const delay = !opts.direction && transient && (staged || !get().conflicts) ? Math.max(retryDelay, error.retryAfterMs) : 0;
    set({ ...(staged ? { conflicts:null } : {}), sync: {
      status:"error", direction:opts.direction, message, needsPassword:error instanceof SyncPasswordError ? error.reason : null,
      ...(error instanceof SyncError && !transient ? { actionRequired:true } : {}),
      ...(transient && delay ? { retry:{ kind:error.status === 0 ? "network" : "server", at:Date.now() + delay } } : {}),
    } });
    if (!opts.silent && !opts.password) toast(message, "error");
    if (delay) {
      scheduleAutoSync(delay);
      retryDelay = Math.min(retryDelay * 2, 300_000);
    }
  } finally {
    adopted?.destroy();
    if (sameSession()) {
      activeSync = null;
      if (task.again && !opts.direction) scheduleAutoSync(500);
    }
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
  return !/^[\s\uFEFF]*[\[{]/.test(text) && /[,;\t]/.test(text) ? "csv" : "unknown";
}

function assertExportSession(s: Session) {
  if (get().session !== s || get().phase !== "unlocked" || get().diskIssue ||
      backgroundExpired(s)) {
    throw new Error("Хранилище изменилось или заблокировано. Начните экспорт заново");
  }
}

export async function exportEncrypted() {
  const s = current();
  const name = `pandora-backup-${new Date().toISOString().slice(0, 10)}.pdv`;
  const result = await platform().saveExport(name, "application/octet-stream", async () => {
    assertExportSession(s);
    const payload = { doc: s.doc };
    const env = await sealEnvelope({ kind: "sync", key: s.key, wrap: s.wrap, payload, deviceId: deviceId() });
    const text = JSON.stringify(env);
    const checked = await openEnvelope(parseEnvelope(text), s.key);
    if (JSON.stringify(checked) !== JSON.stringify(payload)) throw new CorruptVaultError();
    assertExportSession(s);
    return text;
  });
  if (result === "saved" && get().session?.key === s.key) toast("Зашифрованная копия сохранена");
}

export async function exportPlainCsv(password: string) {
  const s = current();
  await verifyAgainst(s, password);
  assertExportSession(s);
  const name = `pandora-${new Date().toISOString().slice(0, 10)}.csv`;
  const result = await platform().saveExport(name, "text/csv", async () => {
    assertExportSession(s);
    return exportCsv(s.doc, pathLookup(s.doc.folders));
  });
  if (result === "saved" && get().session?.key === s.key) toast("CSV сохранён. Удалите файл, когда он станет не нужен");
}

export async function removeLegacyCopy(password: string) {
  const s = current();
  const digest = s.local.legacy.sourceDigest;
  if (!s.local.legacy.migratedAt || !digest || !get().hasLegacy) throw new Error("Перенос именно этой копии не подтверждён. Удаление недоступно");
  await verifyAgainst(s, password);
  await flushSaves();
  assertExportSession(s);
  ensureWritable();
  exclusive = true;
  try {
    const io = platform();
    const original = await io.legacy.read();
    if (!original || await legacyDigest(original) !== digest) throw new Error("Копия изменилась после переноса. Удаление отменено");
    await confirmCurrentVault(io, bootEnvelope);
    assertExportSession(s);
    await io.legacy.clear(digest);
    if (await io.legacy.read() !== null) throw new Error("Не удалось подтвердить удаление старой копии");
    if (get().session?.key === s.key) set({ hasLegacy: false });
  } finally { exclusive = false; }
}

/* ------------------------------------------------------------------ auto-lock */

let lastActivity = Date.now();
let backgroundAt: number | null = null;
export const BACKGROUND_GRACE_MS = 15_000;

export function markActivity() {
  lastActivity = Date.now();
}

function backgroundExpired(s: Session | null, now = Date.now()) {
  return backgroundAt !== null && s?.local.security.lockOnBackground !== false &&
    (now < backgroundAt || now - backgroundAt >= BACKGROUND_GRACE_MS);
}

function idleExpired(s: Session, now = Date.now()) {
  return now < lastActivity || now - lastActivity >= s.local.security.autoLockMinutes * 60_000;
}

export function startLockWatch(): () => void {
  const p = platform();
  let watching = true;
  let masked = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  backgroundAt = null;
  function check() {
    const s = get().session;
    if (!watching || masked) return;
    const now = Date.now();
    // WebView timers can be suspended. Recheck before treating a resume
    // as activity; a clock rollback must not extend the unlocked session.
    if (backgroundExpired(s, now)) { masked = true; void lock(); }
    else if (s && idleExpired(s, now))
      void lock("Хранилище заблокировано после бездействия");
  }
  const timer = setInterval(check, 5_000);
  const offSystem = p.onSystemLock(() => { if (watching) void lock(); });
  const offState = p.onAppState((active) => {
    if (!watching) return;
    if (!active) {
      if (backgroundAt === null) {
        backgroundAt = Date.now();
        deadline = setTimeout(check, BACKGROUND_GRACE_MS);
      }
      return;
    }
    check();
    clearTimeout(deadline);
    backgroundAt = null;
    masked = false;
    if (get().session) markActivity();
  });
  return () => {
    if (!watching) return;
    watching = false;
    clearInterval(timer);
    clearTimeout(deadline);
    backgroundAt = null;
    offSystem();
    offState();
  };
}

/* ------------------------------------------------------------------ navigation helpers */

export function selectEntry(id: string | null) {
  set({ selectedId: id, editing: null, editingInitial: null });
}

export function openEntryMobile(id: string) {
  set({ selectedId: id, editing: null, editingInitial: null, mobileStack: ["entry"] });
}

export function startEdit(entry: Entry, create?: { mobile: boolean }) {
  const { session, editing, filter, mobileStack } = get();
  if (!session || editing) return;
  if (exclusive || get().diskIssue) return toast("Дождитесь завершения записи и повторите действие");
  const existing = session.doc.entries.find((row) => row.id === entry.id);
  const source = create ? entry : existing;
  if (!source || source.deletedAt || (create && existing)) return toast("Запись изменилась. Откройте её заново");
  const stack = create?.mobile ? [] : mobileStack;
  set({
    editing: structuredClone(source), editingInitial: { entry: structuredClone(source), persisted: !create },
    mobileStack: stack.includes("edit") ? stack : [...stack, "edit"],
    ...(create ? { tab: "vault" as const, selectedId: source.id, filter: filter.kind === "trash" ? { kind: "all" as const } : filter } : {}),
  });
}

export function cancelEdit() {
  set((s) => ({ editing: null, editingInitial: null, mobileStack: s.mobileStack.filter((v) => v !== "edit") }));
}

export function popMobile(): boolean {
  const st = get().mobileStack;
  if (!st.length) return false;
  if (st[st.length - 1] === "edit") cancelEdit();
  else set({ mobileStack: st.slice(0, -1) });
  return true;
}
