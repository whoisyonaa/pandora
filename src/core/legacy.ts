import { rootedFolders } from "./folders";
import { buf, fromBase64, fromUtf8, sha256Text, utf8, wipe } from "./bytes";
import { nowIso, time } from "./clock";
import { normalizeIcon } from "./icon";
import type { Entry, Folder, VaultDoc, LegacyDavHint } from "./types";
import { defaultEntryTitle, emptyDoc } from "./vault";

/**
 * Reader for Pandora 0.x data. Supported inputs:
 *   - localStorage value "pandora.encryptedVault.v1" (Windows and Android 0.1–0.2),
 *   - sync/export files { format: "pandora-sync-vault", version: 1, encryptedVault },
 *   - bare EncryptedVault JSON (oldest "compatible" sync files and .pandora exports).
 * Crypto: PBKDF2-SHA-256 (100k–2M iterations) -> AES-256-GCM, no AAD.
 */

export const LEGACY_STORAGE_KEY = "pandora.encryptedVault.v1";
export const LEGACY_LOCAL_KEYS = [
  "pandora.encryptedVault.v1",
  "pandora.syncDeviceId.v1",
  "pandora.debugLog.v1",
  "pandora.biometricUnlock.v1",
  "pandora.theme.v1",
];

export const legacyDigest = sha256Text;

/** Only called after a fresh password check and a confirmed local readback.
 * The encrypted vault is removed last, after the optional native cleanup. */
export async function clearLegacyLocal(expected: string, clearAuth?: () => Promise<void>) {
  const original = localStorage.getItem(LEGACY_STORAGE_KEY);
  if (!original || await legacyDigest(original) !== expected) throw new Error("Копия изменилась. Удаление отменено");
  if (clearAuth) await clearAuth();
  if (localStorage.getItem(LEGACY_STORAGE_KEY) !== original) throw new Error("Копия изменилась. Удаление отменено");
  for (const key of LEGACY_LOCAL_KEYS) if (key !== LEGACY_STORAGE_KEY) localStorage.removeItem(key);
  localStorage.removeItem(LEGACY_STORAGE_KEY);
  if (localStorage.getItem(LEGACY_STORAGE_KEY) !== null) throw new Error("Удаление старой копии не подтверждено");
}

export type LegacyEncryptedVault = {
  version: 1;
  kdf: "PBKDF2-SHA-256";
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
  createdAt?: string;
  updatedAt?: string;
};

export type LegacyImport = {
  doc: VaultDoc;
  /** Path hints only. Do not carry historical service credentials out of the converter. */
  webdav: LegacyDavHint | null;
  autoLockMinutes: number | null;
  stats: { entries: number; trashed: number; folders: number };
};

export class LegacyPasswordError extends Error {
  constructor() {
    super("Мастер-пароль от прошлой версии не подошёл");
    this.name = "LegacyPasswordError";
  }
}

export function isLegacyEncrypted(value: unknown): value is LegacyEncryptedVault {
  const v = value as Partial<LegacyEncryptedVault> | null;
  return Boolean(v && v.version === 1 && v.kdf === "PBKDF2-SHA-256" && typeof v.ciphertext === "string" && typeof v.salt === "string" && typeof v.iv === "string");
}

/** Accepts any 0.x container and returns the encrypted vault inside, or null. */
export function extractLegacyEncrypted(text: string): LegacyEncryptedVault | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  const maybeSync = parsed as { format?: string; version?: number; encryptedVault?: unknown } | null;
  if (maybeSync?.format === "pandora-sync-vault" && isLegacyEncrypted(maybeSync.encryptedVault)) return maybeSync.encryptedVault;
  return isLegacyEncrypted(parsed) ? parsed : null;
}

async function decryptWith(enc: LegacyEncryptedVault, password: string): Promise<unknown> {
  const salt = fromBase64(enc.salt);
  const iv = fromBase64(enc.iv);
  const ct = fromBase64(enc.ciphertext);
  if (!Number.isSafeInteger(enc.iterations) || enc.iterations < 100_000 || enc.iterations > 2_000_000) throw new Error("Недопустимые параметры старого хранилища");
  if (salt.length !== 16 || iv.length !== 12 || ct.length < 16 || ct.length > 32 * 1024 * 1024) throw new Error("Старое хранилище повреждено");
  const encoded = utf8(password);
  let material: CryptoKey;
  try { material = await crypto.subtle.importKey("raw", buf(encoded), "PBKDF2", false, ["deriveKey"]); }
  finally { wipe(encoded); }
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations: enc.iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(iv) }, key, buf(ct));
  const bytes = new Uint8Array(pt);
  try { return JSON.parse(fromUtf8(bytes)); }
  catch { throw new Error("Старое хранилище повреждено"); }
  finally { wipe(bytes); }
}

export async function decryptLegacy(enc: LegacyEncryptedVault, password: string): Promise<unknown> {
  // 0.x used the password bytes as typed. Try that first, then NFC in case the keyboard composed differently.
  const candidates = Array.from(new Set([password, password.normalize("NFC"), password.normalize("NFD")]));
  for (const candidate of candidates) {
    try {
      return await decryptWith(enc, candidate);
    } catch (error) {
      if (error instanceof Error && /Недопустимые|повреждено/.test(error.message)) throw error;
    }
  }
  throw new LegacyPasswordError();
}

function str(v: unknown, max = 10_000) {
  if (typeof v !== "string") return "";
  if (v.length > max) throw new Error("Поле старого хранилища превышает лимит " + max + ". Данные не обрезаны, исходная копия сохранена");
  return v;
}
const dateOr = (v: unknown, fallback: string) => (typeof v === "string" && time(v) > 0 ? new Date(time(v)).toISOString() : fallback);

/** Keep only a local, non-authorizing hint. Folders often contain account
 * identifiers, so retain the server origin and basename, never userinfo,
 * directories, query strings, old access tokens, or historical credentials. */
function legacyDavHint(value: unknown): LegacyDavHint | null {
  if (!value || typeof value !== "object") return null;
  const wd = value as Record<string, unknown>;
  if (typeof wd.url !== "string" || !wd.url.trim() || wd.url.length > 2048) return null;
  let origin: string;
  try {
    const address = new URL(wd.url.trim());
    if (address.protocol !== "https:" || !address.hostname || address.origin.length > 1000) return null;
    origin = address.origin;
  } catch { return null; }
  const raw = typeof wd.filePath === "string" ? wd.filePath.trim() : "";
  // An unexpected value may be another URI or contain authentication data.
  if (raw.length > 1000 || /[\p{Cc}\p{Cf}\\:?#@]/u.test(raw)) return null;
  const name = (raw || "pandora-vault.pandora").split("/").at(-1)?.trim();
  if (!name || name === "." || name === ".." || name.length > 990) return null;
  return { origin, legacyRemotePath: name, remotePath: name.replace(/\.pandora$/i, "") + ".v2.pdv" };
}

/** Converts a decrypted 0.x VaultState into a v2 document. Tolerant: never drops an entry for a missing field. */
export function convertLegacyState(state: unknown, deviceId: string): LegacyImport {
  const now = nowIso();
  const s = (state ?? {}) as Record<string, unknown>;
  const rawFolders = Array.isArray(s.folders) ? (s.folders as Record<string, unknown>[]) : [];
  const rawEntries = Array.isArray(s.entries) ? (s.entries as Record<string, unknown>[]) : [];

  // 0.x had a synthetic root folder ("Все"). In v2 "no folder" is null.
  const rootIds = new Set<string>();
  const firstRoot = rawFolders.find((f) => f && f.parentId === null && (f.id === "root" || f.name === "Все"));
  if (firstRoot && typeof firstRoot.id === "string") rootIds.add(firstRoot.id);

  const folders: Folder[] = [];
  const seenFolder = new Map<string, Record<string, unknown>>();
  for (const f of rawFolders) {
    const id = str(f?.id, 100);
    if (!id) continue;
    const prior = seenFolder.get(id);
    if (prior) {
      // Check the synthetic root too. A reused ID with different ancestry
      // cannot be mapped to an entry without guessing the original folder.
      if (prior.name !== f.name || (prior.parentId ?? null) !== (f.parentId ?? null) || prior.createdAt !== f.createdAt)
        throw new Error("Разные папки старого хранилища имеют один идентификатор. Исходная копия сохранена");
      continue;
    }
    seenFolder.set(id, f);
    if (rootIds.has(id)) continue;
    const created = dateOr(f.createdAt, now);
    folders.push({
      id,
      name: str(f.name, 200).trim() || "Без названия",
      parentId: typeof f.parentId === "string" && !rootIds.has(f.parentId) ? f.parentId : null,
      createdAt: created,
      updatedAt: created,
      rev: 1,
      deviceId,
    });
  }
  const folderIds = new Set(folders.map((f) => f.id));
  const entries: Entry[] = [];
  const usage: VaultDoc["usage"] = {};
  const seenEntry = new Set<string>();
  for (const e of rawEntries) {
    if (!e || typeof e !== "object") continue;
    let id = str(e.id, 100);
    if (!id || seenEntry.has(id)) id = crypto.randomUUID();
    seenEntry.add(id);
    const type = e.type === "note" ? "note" : "login";
    const url = str(e.url, 2000);
    const created = dateOr(e.createdAt, now);
    const updated = dateOr(e.updatedAt, created);
    const folderId = typeof e.folderId === "string" && folderIds.has(e.folderId) ? e.folderId : null;
    // "imported" may be an old CSV marker or a user label. The original format
    // cannot distinguish those cases, so keep it like every other tag.
    const tags = Array.isArray(e.tags) ? (e.tags as unknown[]).filter((t): t is string => typeof t === "string").map((t) => str(t, 100)) : [];
    entries.push({
      id,
      type,
      title: str(e.title, 2000) || defaultEntryTitle(type, url),
      url,
      username: str(e.username, 2000),
      password: str(e.password, 10_000),
      notes: str(e.notes, 200_000),
      folderId,
      tags,
      favorite: e.favorite === true || e.isFavorite === true,
      icon: normalizeIcon(typeof e.icon === "string" ? e.icon : null),
      passwordHistory: [],
      createdAt: created,
      updatedAt: updated,
      deletedAt: typeof e.deletedAt === "string" && time(e.deletedAt) > 0 ? new Date(time(e.deletedAt)).toISOString() : null,
      rev: 1,
      deviceId,
    });
    const count = typeof e.usedCount === "number" && Number.isFinite(e.usedCount) ? Math.max(0, Math.floor(e.usedCount)) : 0;
    if (count > 0) usage[id] = { count, lastUsedAt: null };
  }

  const settings = (s.settings ?? {}) as Record<string, unknown>;
  const sync = (settings.sync ?? {}) as Record<string, unknown>;
  const webdav = legacyDavHint(sync.webdav);
  const lock = typeof settings.lockAfterMinutes === "number" && settings.lockAfterMinutes >= 1 ? Math.min(240, Math.round(settings.lockAfterMinutes)) : null;

  const doc = { ...emptyDoc(), entries, folders: rootedFolders(folders), usage };
  return {
    doc,
    webdav,
    autoLockMinutes: lock,
    stats: {
      entries: entries.filter((e) => !e.deletedAt).length,
      trashed: entries.filter((e) => e.deletedAt).length,
      folders: folders.length,
    },
  };
}

function hasReadableFields(value: unknown, fields: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return fields.every((key) => row[key] == null || typeof row[key] === "string");
}

export async function importLegacyText(text: string, password: string, deviceId: string): Promise<LegacyImport> {
  const enc = extractLegacyEncrypted(text);
  if (!enc) throw new Error("Это не файл Pandora 0.x");
  const state = await decryptLegacy(enc, password) as { version?: unknown; entries?: unknown; folders?: unknown } | null;
  // A readable but unrelated JSON document must never become a new empty vault.
  if (!state || (state.version !== undefined && state.version !== 1) || !Array.isArray(state.entries)) {
    throw new Error("Не удалось подтвердить структуру старого хранилища. Исходная копия сохранена");
  }
  if (state.folders != null && (!Array.isArray(state.folders) || state.folders.some(folder =>
    !hasReadableFields(folder, ["id", "name", "parentId"]) || !folder.id))) {
    throw new Error("Не удалось прочитать папки старого хранилища. Исходная копия сохранена");
  }
  for (const row of state.entries) {
    if (!hasReadableFields(row, ["title", "url", "username", "password", "notes", "folderId"]) ||
      (row.tags != null && (!Array.isArray(row.tags) || row.tags.some((tag: unknown) => typeof tag !== "string")))) {
      throw new Error("Не удалось прочитать все поля старой записи. Исходная копия сохранена");
    }
  }
  return convertLegacyState(state, deviceId);
}
