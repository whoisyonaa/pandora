import { newId } from "./bytes";
import { nowIso, time } from "./clock";
import type { Entry, Folder, LocalState, SecuritySettings, VaultDoc } from "./types";

export const HISTORY_LIMIT = 15;
export const TOMBSTONE_TTL_DAYS = 365;

export const DEFAULT_SECURITY: SecuritySettings = {
  autoLockMinutes: 5,
  lockOnBackground: true,
  clipboardClearSeconds: 30,
  screenProtection: true,
};

export function emptyDoc(): VaultDoc {
  return { schema: 2, entries: [], folders: [], tombstones: [], usage: {} };
}

export function defaultLocal(): LocalState {
  return { webdav: null, security: { ...DEFAULT_SECURITY }, legacy: { migratedAt: null, sourceEntries: 0 } };
}

export function blankEntry(deviceId: string, folderId: string | null = null): Entry {
  const now = nowIso();
  return {
    id: newId(),
    type: "login",
    title: "",
    url: "",
    username: "",
    password: "",
    notes: "",
    folderId,
    tags: [],
    favorite: false,
    icon: null,
    passwordHistory: [],
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    rev: 0,
    deviceId,
  };
}

const touch = <T extends { rev: number; updatedAt: string; deviceId: string }>(item: T, deviceId: string, now = nowIso()): T => ({
  ...item,
  rev: item.rev + 1,
  updatedAt: now,
  deviceId,
});

function cleanEntry(entry: Entry): Entry {
  return {
    ...entry,
    title: entry.title.trim() || entry.url.trim() || entry.username.trim() || "Без названия",
    url: entry.url.trim(),
    username: entry.username.trim(),
    tags: Array.from(new Set(entry.tags.map((t) => t.trim()).filter(Boolean))),
  };
}

/** Insert or update. Keeps the previous password in history so an accidental overwrite is recoverable. */
export function saveEntry(doc: VaultDoc, draft: Entry, deviceId: string): VaultDoc {
  const existing = doc.entries.find((e) => e.id === draft.id);
  const now = nowIso();
  let next = cleanEntry(draft);
  if (existing) {
    if (existing.password && existing.password !== next.password) {
      const history = [{ password: existing.password, changedAt: now }, ...existing.passwordHistory.filter((h) => h.password !== existing.password)];
      next = { ...next, passwordHistory: history.slice(0, HISTORY_LIMIT) };
    }
    next = touch({ ...next, createdAt: existing.createdAt, rev: existing.rev }, deviceId, now);
    return { ...doc, entries: doc.entries.map((e) => (e.id === next.id ? next : e)) };
  }
  next = touch({ ...next, createdAt: now, rev: 0 }, deviceId, now);
  return { ...doc, entries: [next, ...doc.entries] };
}

function patchEntry(doc: VaultDoc, id: string, deviceId: string, patch: (e: Entry) => Partial<Entry>): VaultDoc {
  const now = nowIso();
  return { ...doc, entries: doc.entries.map((e) => (e.id === id ? touch({ ...e, ...patch(e) }, deviceId, now) : e)) };
}

export const toggleFavorite = (doc: VaultDoc, id: string, deviceId: string) => patchEntry(doc, id, deviceId, (e) => ({ favorite: !e.favorite }));
export const moveEntry = (doc: VaultDoc, id: string, folderId: string | null, deviceId: string) => patchEntry(doc, id, deviceId, () => ({ folderId }));
export const trashEntry = (doc: VaultDoc, id: string, deviceId: string) => patchEntry(doc, id, deviceId, () => ({ deletedAt: nowIso() }));
export const restoreEntry = (doc: VaultDoc, id: string, deviceId: string) =>
  patchEntry(doc, id, deviceId, (e) => ({ deletedAt: null, folderId: e.folderId && doc.folders.some((f) => f.id === e.folderId) ? e.folderId : null }));

/** Permanent delete. A tombstone stops other devices from resurrecting the entry on the next sync (0.x bug). */
export function purgeEntries(doc: VaultDoc, ids: string[]): VaultDoc {
  const set = new Set(ids);
  const now = nowIso();
  const usage = { ...doc.usage };
  ids.forEach((id) => delete usage[id]);
  return {
    ...doc,
    entries: doc.entries.filter((e) => !set.has(e.id)),
    tombstones: [...doc.tombstones.filter((t) => !set.has(t.id)), ...ids.map((id) => ({ id, kind: "entry" as const, deletedAt: now }))],
    usage,
  };
}

export const emptyTrash = (doc: VaultDoc) => purgeEntries(doc, doc.entries.filter((e) => e.deletedAt).map((e) => e.id));

export function recordUse(doc: VaultDoc, id: string): VaultDoc {
  const prev = doc.usage[id] ?? { count: 0, lastUsedAt: null };
  return { ...doc, usage: { ...doc.usage, [id]: { count: prev.count + 1, lastUsedAt: nowIso() } } };
}

export function createFolder(doc: VaultDoc, name: string, parentId: string | null, deviceId: string): { doc: VaultDoc; folder: Folder } {
  const now = nowIso();
  const folder: Folder = { id: newId(), name: name.trim().slice(0, 200) || "Новая папка", parentId, createdAt: now, updatedAt: now, rev: 1, deviceId };
  return { doc: { ...doc, folders: [...doc.folders, folder] }, folder };
}

export function renameFolder(doc: VaultDoc, id: string, name: string, deviceId: string): VaultDoc {
  const trimmed = name.trim().slice(0, 200);
  if (!trimmed) return doc;
  const now = nowIso();
  return { ...doc, folders: doc.folders.map((f) => (f.id === id ? touch({ ...f, name: trimmed }, deviceId, now) : f)) };
}

export function descendants(folders: Folder[], id: string): Set<string> {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) {
      if (f.parentId && out.has(f.parentId) && !out.has(f.id)) {
        out.add(f.id);
        grew = true;
      }
    }
  }
  return out;
}

/** Deletes a folder and its subfolders. Entries inside are kept and moved out of the folder. */
export function deleteFolder(doc: VaultDoc, id: string, deviceId: string): VaultDoc {
  const gone = descendants(doc.folders, id);
  const now = nowIso();
  return {
    ...doc,
    folders: doc.folders.filter((f) => !gone.has(f.id)),
    entries: doc.entries.map((e) => (e.folderId && gone.has(e.folderId) ? touch({ ...e, folderId: null }, deviceId, now) : e)),
    tombstones: [...doc.tombstones, ...Array.from(gone, (fid) => ({ id: fid, kind: "folder" as const, deletedAt: now }))],
  };
}

export function folderPath(folders: Folder[], id: string | null): string {
  const names: string[] = [];
  let cur = id;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    guard.add(cur);
    const f = folders.find((x) => x.id === cur);
    if (!f) break;
    names.unshift(f.name);
    cur = f.parentId;
  }
  return names.join(" / ");
}

export function pruneTombstones(doc: VaultDoc, now = Date.now()): VaultDoc {
  const limit = now - TOMBSTONE_TTL_DAYS * 86_400_000;
  return { ...doc, tombstones: doc.tombstones.filter((t) => time(t.deletedAt) >= limit) };
}

export const activeEntries = (doc: VaultDoc) => doc.entries.filter((e) => !e.deletedAt);
export const trashedEntries = (doc: VaultDoc) => doc.entries.filter((e) => e.deletedAt);
