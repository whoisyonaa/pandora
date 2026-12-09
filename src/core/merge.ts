import { time } from "./clock";
import type { Entry, Folder, Tombstone, VaultDoc } from "./types";
import { HISTORY_LIMIT, pruneTombstones } from "./vault";

export type MergeStats = { added: number; updated: number; removed: number };

type Versioned = { updatedAt: string; rev: number; deviceId: string };

/** Deterministic last-writer-wins order: time, then edit counter, then device id. Both sides pick the same winner. */
export function newer<T extends Versioned>(a: T, b: T): T {
  const ta = time(a.updatedAt);
  const tb = time(b.updatedAt);
  if (ta !== tb) return ta > tb ? a : b;
  if (a.rev !== b.rev) return a.rev > b.rev ? a : b;
  return a.deviceId >= b.deviceId ? a : b;
}

function mergeEntry(a: Entry, b: Entry): Entry {
  const winner = newer(a, b);
  const loser = winner === a ? b : a;
  const seen = new Set<string>([winner.password]);
  const history = [...winner.passwordHistory, ...(loser.password ? [{ password: loser.password, changedAt: loser.updatedAt }] : []), ...loser.passwordHistory]
    .filter((h) => (seen.has(h.password) ? false : (seen.add(h.password), true)))
    .sort((x, y) => time(y.changedAt) - time(x.changedAt))
    .slice(0, HISTORY_LIMIT);
  return { ...winner, passwordHistory: history };
}

function mergeTombstones(a: Tombstone[], b: Tombstone[]): Map<string, Tombstone> {
  const map = new Map<string, Tombstone>();
  for (const t of [...a, ...b]) {
    const prev = map.get(t.id);
    if (!prev || time(t.deletedAt) > time(prev.deletedAt)) map.set(t.id, t);
  }
  return map;
}

const folderKey = (f: Folder) => `${f.parentId ?? ""}\u0000${f.name.trim().toLocaleLowerCase("ru").replace(/ё/g, "е")}`;

/**
 * Folders that two devices created independently with the same name and parent are collapsed into one
 * (0.x created duplicates). The canonical folder is chosen deterministically so every device agrees.
 */
function dedupeFolders(folders: Folder[]): { folders: Folder[]; alias: Map<string, string> } {
  const alias = new Map<string, string>();
  let changed = true;
  let list = folders;
  while (changed) {
    changed = false;
    const groups = new Map<string, Folder[]>();
    for (const f of list) groups.set(folderKey(f), [...(groups.get(folderKey(f)) ?? []), f]);
    const keep: Folder[] = [];
    for (const group of groups.values()) {
      const sorted = [...group].sort((x, y) => time(x.createdAt) - time(y.createdAt) || (x.id < y.id ? -1 : 1));
      const canon = sorted[0]!;
      keep.push(canon);
      for (const dup of sorted.slice(1)) {
        alias.set(dup.id, canon.id);
        changed = true;
      }
    }
    if (changed) list = keep.map((f) => (f.parentId && alias.has(f.parentId) ? { ...f, parentId: resolve(alias, f.parentId) } : f));
  }
  return { folders: list, alias };
}

function resolve(alias: Map<string, string>, id: string): string {
  let cur = id;
  const guard = new Set<string>();
  while (alias.has(cur) && !guard.has(cur)) {
    guard.add(cur);
    cur = alias.get(cur)!;
  }
  return cur;
}

export function mergeDocs(local: VaultDoc, remote: VaultDoc): { doc: VaultDoc; stats: MergeStats } {
  const tombs = mergeTombstones(local.tombstones, remote.tombstones);
  const stats: MergeStats = { added: 0, updated: 0, removed: 0 };

  const folders = new Map<string, Folder>();
  for (const f of [...local.folders, ...remote.folders]) {
    const prev = folders.get(f.id);
    folders.set(f.id, prev ? newer(prev, f) : f);
  }
  for (const [id, t] of tombs) if (t.kind === "folder") folders.delete(id);
  const { folders: dedupedFolders, alias } = dedupeFolders(Array.from(folders.values()));
  const folderIds = new Set(dedupedFolders.map((f) => f.id));
  const finalFolders = dedupedFolders.map((f) => (f.parentId && !folderIds.has(f.parentId) ? { ...f, parentId: null } : f));

  const localById = new Map(local.entries.map((e) => [e.id, e]));
  const entries = new Map<string, Entry>(localById);
  for (const r of remote.entries) {
    const l = entries.get(r.id);
    if (!l) {
      entries.set(r.id, r);
      stats.added += 1;
    } else {
      const merged = mergeEntry(l, r);
      if (merged !== l && JSON.stringify(merged) !== JSON.stringify(l)) stats.updated += 1;
      entries.set(r.id, merged);
    }
  }
  for (const [id, t] of tombs) {
    if (t.kind !== "entry") continue;
    const e = entries.get(id);
    // An edit made after the permanent delete wins, otherwise the tombstone removes the entry everywhere.
    if (e && time(e.updatedAt) <= time(t.deletedAt)) {
      entries.delete(id);
      if (localById.has(id)) stats.removed += 1;
      else stats.added -= 1;
    }
  }
  const finalEntries = Array.from(entries.values()).map((e) => {
    if (!e.folderId) return e;
    const target = resolve(alias, e.folderId);
    if (!folderIds.has(target)) return { ...e, folderId: null };
    return target === e.folderId ? e : { ...e, folderId: target };
  });

  const usage: VaultDoc["usage"] = { ...local.usage };
  for (const [id, u] of Object.entries(remote.usage)) {
    const l = usage[id];
    usage[id] = l
      ? { count: Math.max(l.count, u.count), lastUsedAt: time(u.lastUsedAt) > time(l.lastUsedAt) ? u.lastUsedAt : l.lastUsedAt }
      : u;
  }
  for (const id of Object.keys(usage)) if (!entries.has(id)) delete usage[id];

  const doc = pruneTombstones({
    schema: 2,
    entries: finalEntries.sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || (a.id < b.id ? -1 : 1)),
    folders: finalFolders.sort((a, b) => time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : 1)),
    tombstones: Array.from(tombs.values()),
    usage,
  });
  stats.added = Math.max(0, stats.added);
  return { doc, stats };
}
