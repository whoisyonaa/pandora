import { buf, fromBase64, fromUtf8, utf8 } from "./bytes";
import { nowIso, time } from "./clock";
import { normalizeIcon } from "./icon";
import type { Entry, Folder, VaultDoc, WebDavConfig } from "./types";
import { emptyDoc } from "./vault";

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
  webdav: WebDavConfig | null;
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
  const material = await crypto.subtle.importKey("raw", buf(utf8(password)), "PBKDF2", false, ["deriveKey"]);
  const key = await crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt: buf(salt), iterations: enc.iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(iv) }, key, buf(ct));
  return JSON.parse(fromUtf8(new Uint8Array(pt)));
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

const str = (v: unknown, max = 10_000) => (typeof v === "string" ? v.slice(0, max) : "");
const dateOr = (v: unknown, fallback: string) => (typeof v === "string" && time(v) > 0 ? new Date(time(v)).toISOString() : fallback);

/** Converts a decrypted 0.x VaultState into a v2 document. Tolerant: never drops an entry for a missing field. */
export function convertLegacyState(state: unknown, deviceId: string): LegacyImport {
  const now = nowIso();
  const s = (state ?? {}) as Record<string, unknown>;
  const rawFolders = Array.isArray(s.folders) ? (s.folders as Record<string, unknown>[]) : [];
  const rawEntries = Array.isArray(s.entries) ? (s.entries as Record<string, unknown>[]) : [];

  // 0.x had a synthetic root folder ("Все"). In v2 "no folder" is null.
  const rootIds = new Set<string>();
  const firstRoot = rawFolders.find((f) => f && f.parentId === null);
  if (firstRoot && typeof firstRoot.id === "string") rootIds.add(firstRoot.id);

  const folders: Folder[] = [];
  const seenFolder = new Set<string>();
  for (const f of rawFolders) {
    const id = str(f?.id, 100);
    if (!id || rootIds.has(id) || seenFolder.has(id)) continue;
    seenFolder.add(id);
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
  for (const f of folders) if (f.parentId && !folderIds.has(f.parentId)) f.parentId = null;
  // Break parent cycles, which 0.x never validated.
  for (const f of folders) {
    const seen = new Set<string>([f.id]);
    let p = f.parentId;
    while (p) {
      if (seen.has(p)) {
        f.parentId = null;
        break;
      }
      seen.add(p);
      p = folders.find((x) => x.id === p)?.parentId ?? null;
    }
  }

  const entries: Entry[] = [];
  const usage: VaultDoc["usage"] = {};
  const seenEntry = new Set<string>();
  for (const e of rawEntries) {
    if (!e || typeof e !== "object") continue;
    let id = str(e.id, 100);
    if (!id || seenEntry.has(id)) id = crypto.randomUUID();
    seenEntry.add(id);
    const created = dateOr(e.createdAt, now);
    const updated = dateOr(e.updatedAt, created);
    const folderId = typeof e.folderId === "string" && folderIds.has(e.folderId) ? e.folderId : null;
    const tags = Array.isArray(e.tags) ? (e.tags as unknown[]).filter((t): t is string => typeof t === "string" && t !== "imported").map((t) => t.slice(0, 100)).slice(0, 100) : [];
    entries.push({
      id,
      type: "login",
      title: str(e.title, 2000) || str(e.url, 2000) || str(e.username, 2000) || "Без названия",
      url: str(e.url, 2000),
      username: str(e.username, 2000),
      password: str(e.password, 10_000),
      notes: str(e.notes, 200_000),
      folderId,
      tags,
      favorite: false,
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
  const wd = (sync.webdav ?? null) as Record<string, unknown> | null;
  let webdav: WebDavConfig | null = null;
  if (wd && str(wd.username) && str(wd.password)) {
    const legacyPath = str(wd.filePath, 1000).trim() || "pandora-vault.pandora";
    webdav = {
      url: str(wd.url, 2000) || "https://app.koofr.net/dav/Koofr",
      username: str(wd.username, 500),
      password: str(wd.password, 2000),
      remotePath: legacyPath.replace(/\.pandora$/i, "") + ".v2.pdv",
      legacyRemotePath: legacyPath,
      legacyMerged: false,
      lastSyncAt: null,
      lastEtag: null,
    };
  }
  const lock = typeof settings.lockAfterMinutes === "number" && settings.lockAfterMinutes >= 1 ? Math.min(240, Math.round(settings.lockAfterMinutes)) : null;

  const doc = { ...emptyDoc(), entries, folders, usage };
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

export async function importLegacyText(text: string, password: string, deviceId: string): Promise<LegacyImport> {
  const enc = extractLegacyEncrypted(text);
  if (!enc) throw new Error("Это не файл Pandora 0.x");
  return convertLegacyState(await decryptLegacy(enc, password), deviceId);
}
