import { folderLabel, rootedFolders } from "./folders";
import { applyMarks, markers, usedCodes } from "./codeUsage";
import { mergeCodes } from "./features";
import { time } from "./clock";
import type { Entry, Folder, Tombstone, VaultDoc } from "./types";
import { HISTORY_LIMIT } from "./vault";

export type MergeStats = { added: number; updated: number; removed: number };

/** Account movements are relative to this device, after folder aliases,
 *  permanent deletes, spent codes and any explicit field choices are applied. */
export function entryChanges(previous: ReadonlyMap<string, Entry>, entries: readonly Entry[]): MergeStats {
  let added = 0, updated = 0;
  for (const row of entries) {
    const prior = previous.get(row.id);
    if (!prior) added++;
    else if (prior !== row && JSON.stringify(prior) !== JSON.stringify(row)) updated++;
  }
  return { added, updated, removed: previous.size + added - entries.length };
}

type Versioned = { updatedAt: string; rev: number; deviceId: string };

/** Deterministic last-writer-wins order: time, then edit counter, then device id. Both sides pick the same winner. */
export function newer<T extends Versioned>(a: T, b: T): T {
  const ta = time(a.updatedAt);
  const tb = time(b.updatedAt);
  if (ta !== tb) return ta > tb ? a : b;
  if (a.rev !== b.rev) return a.rev > b.rev ? a : b;
  if (a.deviceId !== b.deviceId) return a.deviceId > b.deviceId ? a : b;
  // A copied device profile or simultaneous, equal-revision edits may also
  // share a logical clock. The field-aware sync layer still asks about edits.
  return JSON.stringify(a) >= JSON.stringify(b) ? a : b;
}

function mergeEntry(a: Entry, b: Entry): Entry {
  if (JSON.stringify(a) === JSON.stringify(b)) return a;
  const winner = newer(a, b);
  const loser = winner === a ? b : a;
  const seen = new Set<string>([winner.password]);
  const history = [...winner.passwordHistory, ...(loser.password ? [{ password: loser.password, changedAt: loser.updatedAt }] : []), ...loser.passwordHistory]
    .filter((h) => (seen.has(h.password) ? false : (seen.add(h.password), true)))
    .sort((x, y) => time(y.changedAt) - time(x.changedAt))
    .slice(0, HISTORY_LIMIT);
  const backupCodes = mergeCodes(a.backupCodes, b.backupCodes);
  return { ...winner, passwordHistory: history, ...(backupCodes ? { backupCodes } : {}) };
}

function mergeTombstones(a: Tombstone[], b: Tombstone[]): Map<string, Tombstone> {
  const map = new Map<string, Tombstone>();
  for (const t of [...a, ...b]) {
    const key = t.kind + ":" + t.id;
    const prev = map.get(key);
    if (!prev || time(t.deletedAt) > time(prev.deletedAt) ||
        (time(t.deletedAt) === time(prev.deletedAt) && t.deletedAt < prev.deletedAt)) map.set(key, t);
  }
  return map;
}

/**
 * Normalize the forest first. Then collapse equivalent siblings parent-first,
 * including their children in the same next group. A duplicate maps directly to
 * its canonical sibling: no repeated full scans for each level of a deep tree.
 * Dates and IDs break ties independently of either device's iteration order.
 */
function dedupeFolders(folders: Folder[], coexisted: (a:string, b:string) => boolean) {
  const children = new Map<string | null, Folder[]>();
  for (const f of rootedFolders(folders)) {
    const group = children.get(f.parentId) ?? [];
    group.push(f);
    children.set(f.parentId, group);
  }
  const alias = new Map<string, string>();
  const canonical: Folder[] = [];
  const queue: {parentId: string | null; rows: Folder[]}[] = [{parentId: null, rows: children.get(null) ?? []}];
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const { parentId, rows } = queue[cursor]!;
    const groups = new Map<string, Folder[]>();
    for (const row of rows) {
      const key = folderLabel(row.name);
      const group = groups.get(key) ?? [];
      group.push(row);
      groups.set(key, group);
    }
    const keep = (group: Folder[]) => {
      const first = group.reduce((a, b) => {
        const delta = time(a.createdAt) - time(b.createdAt);
        return delta < 0 || (!delta && a.id < b.id) ? a : b;
      });
      canonical.push(first.parentId === parentId ? first : { ...first, parentId });
      const next: Folder[] = [];
      for (const row of group) {
        if (row.id !== first.id) alias.set(row.id, first.id);
        for (const child of children.get(row.id) ?? []) next.push(child);
      }
      if (next.length) queue.push({ parentId:first.id, rows:next });
    };
    for (const group of groups.values()) {
      // Two same-name siblings which already coexisted on one side are
      // different identities. Never guess which one another device meant.
      if (group.length === 2 && !coexisted(group[0]!.id, group[1]!.id)) keep(group);
      else for (const row of group) keep([row]);
    }
  }
  return { folders:canonical, alias };
}

function mergeStamped<T extends Versioned & { id: string }>(a?: T[], b?: T[]): T[] {
  const map = new Map<string, T>();
  for (const item of [...(a ?? []), ...(b ?? [])]) {
    const last = map.get(item.id);
    map.set(item.id, last ? newer(last, item) : item);
  }
  return Array.from(map.values()).sort((u, v) => u.id < v.id ? -1 : 1);
}

/** Folder aliases are ephemeral decision context. Never persist them in the document. */
export function mergeDocs(local: VaultDoc, remote: VaultDoc): {
  doc: VaultDoc; stats: MergeStats; folderAliases: ReadonlyMap<string, string>;
} {
  const tombs = mergeTombstones(local.tombstones, remote.tombstones);

  const folders = new Map<string, Folder>();
  for (const f of [...local.folders, ...remote.folders]) {
    const prev = folders.get(f.id);
    folders.set(f.id, prev ? newer(prev, f) : f);
  }
  for (const t of tombs.values()) if (t.kind === "folder") folders.delete(t.id);
  const left = new Set(local.folders.map(f => f.id)), right = new Set(remote.folders.map(f => f.id));
  const { folders: finalFolders, alias } = dedupeFolders(Array.from(folders.values()), (a,b) =>
    (left.has(a) && left.has(b)) || (right.has(a) && right.has(b)));
  const folderIds = new Set(finalFolders.map((f) => f.id));

  const localById = new Map(local.entries.map((e) => [e.id, e]));
  const entries = new Map<string, Entry>(localById);
  for (const r of remote.entries) {
    const l = entries.get(r.id);
    entries.set(r.id, l ? mergeEntry(l, r) : r);
  }
  // Permanent delete wins even on a long-offline device with a skewed clock.
  // Restores and intentional copies use fresh IDs.
  for (const t of tombs.values()) if (t.kind === "entry") entries.delete(t.id);
  const finalEntries = Array.from(entries.values()).map((e) => {
    if (!e.folderId) return e;
    const target = alias.get(e.folderId) ?? e.folderId;
    if (!folderIds.has(target)) return { ...e, folderId: null };
    return target === e.folderId ? e : { ...e, folderId: target };
  });

  const usage: VaultDoc["usage"] = { ...local.usage };
  for (const [id, u] of Object.entries(remote.usage)) {
    const l = usage[id];
    const a = l?.lastUsedAt, b = u.lastUsedAt;
    const lastUsedAt = a && b ? (time(a) > time(b) || (time(a) === time(b) && a < b) ? a : b) : a ?? b;
    usage[id] = l ? { count: Math.max(l.count, u.count), lastUsedAt } : u;
  }
  for (const id of Object.keys(usage)) if (!entries.has(id)) delete usage[id];

  const used = usedCodes(local, remote, { entries: finalEntries });
  const doc: VaultDoc = {
    schema: 2,
    ...markers(used),
    ...(local.generatorRules || remote.generatorRules ? { generatorRules: mergeStamped(local.generatorRules, remote.generatorRules) } : {}),
    ...(local.collections || remote.collections ? { collections: mergeStamped(local.collections, remote.collections).map((c) =>
      c.folderId && alias.has(c.folderId) ? { ...c, folderId: alias.get(c.folderId)! } : c) } : {}),
    entries: finalEntries.map((e) => applyMarks(e, used)).sort((a, b) => time(b.updatedAt) - time(a.updatedAt) || (a.id < b.id ? -1 : 1)),
    folders: finalFolders.sort((a, b) => time(a.createdAt) - time(b.createdAt) || (a.id < b.id ? -1 : 1)),
    tombstones: Array.from(tombs.values()).sort((a, b) => a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id)),
    usage,
  };
  return { doc, stats: entryChanges(localById, doc.entries), folderAliases: alias };
}
