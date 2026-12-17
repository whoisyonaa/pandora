import { createSHA256 } from "hash-wasm";
import { newId, toBase64 } from "../core/bytes";
import { nowIso, time, versionTime } from "../core/clock";
import { captionLookup } from "../core/folders";
import { entryChanges, mergeDocs } from "../core/merge";
import { parseDoc } from "../core/schema";
import type { Entry, SplitPair, SyncBase, VaultDoc } from "../core/types";
import { HISTORY_LIMIT } from "../core/vault";

/** Append-only ordering: indexes are part of the encrypted, device-local sync baseline. */
export const fields = [
  "title", "username", "password", "notes", "tags", "url", "folderId", "favorite", "type", "icon", "deletedAt",
] as const;
export type ConflictField = typeof fields[number];
export const fieldNames: Record<ConflictField, string> = {
  title: "Название", username: "Логин", password: "Пароль", notes: "Заметка", tags: "Метки",
  url: "Адрес", folderId: "Папка", favorite: "Избранное", type: "Тип", icon: "Иконка", deletedAt: "Корзина",
};
export type Conflict = { id: string; fields: ConflictField[]; local: Entry; remote: Entry; folders?: { local: string; remote: string } };
export type Resolution = { id: string; keepBoth?: boolean; take: Partial<Record<ConflictField, "local" | "remote">> };
export type Decisions = { etag: string; items: Resolution[] };

// Only conflict fields use this comparator: primitives and ordered tag lists.
// Avoid allocating a second JSON-sized copy of long notes or inline icons.
const same = (a: unknown, b: unknown) => a === b ||
  (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((value, i) => value === b[i]));
const byId = <T extends { id: string }>(a: T, b: T) => a.id < b.id ? -1 : a.id === b.id ? 0 : 1;

// The position identifies the default value unambiguously. Never shorten a
// digest: each non-default field still has all 256 bits. Old local hexadecimal
// baselines remain comparable and are compacted on the next successful sync.
const defaults: Pick<Entry, ConflictField> = {
  title: "", username: "", password: "", notes: "", tags: [], url: "", folderId: null,
  favorite: false, type: "login", icon: null, deletedAt: null,
};
async function makeDigest() {
  const hash = await createSHA256();
  return (field: ConflictField, value: Entry[ConflictField], previous?: string) => {
    const hex = previous?.length === 64;
    if (!hex && same(value, defaults[field])) return "~";
    hash.init().update(JSON.stringify(value));
    return hex ? hash.digest("hex") : toBase64(hash.digest("binary"));
  };
}

async function checkpoint(check?: () => void) {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
  check?.();
}

/** No copy of the previous password, notes or other fields. Hashes never enter the server payload. */
export async function baseline(doc: VaultDoc, check?: () => void): Promise<SyncBase> {
  const digest = await makeDigest();
  check?.();
  const out: SyncBase = [];
  for (const e of doc.entries) {
    out.push({ id: e.id, hashes: fields.map(field => digest(field, e[field])) });
    if (out.length % 400 === 0) await checkpoint(check);
  }
  return out;
}

function stable(doc: VaultDoc) {
  return JSON.stringify({
    entries: [...doc.entries].sort(byId), folders: [...doc.folders].sort(byId),
    tombstones: [...doc.tombstones].sort((a, b) => byId(a, b) || a.kind.localeCompare(b.kind)),
    usage: Object.entries(doc.usage).sort(([a], [b]) => a.localeCompare(b, "en")),
    usedCodes: [...(doc.usedCodes ?? [])].sort(byId),
    generatorRules: [...(doc.generatorRules ?? [])].sort(byId), collections: [...(doc.collections ?? [])].sort(byId),
  });
}

export const documentsEqual = (a: VaultDoc, b: VaultDoc) => stable(a) === stable(b);

function changedPasswordHistory(selected: string, left: Entry, right: Entry) {
  const seen = new Set([selected, ""]);
  return [
    { password: left.password, changedAt: left.updatedAt },
    { password: right.password, changedAt: right.updatedAt },
    ...left.passwordHistory, ...right.passwordHistory,
  ].sort((a, b) => time(b.changedAt) - time(a.changedAt) || (a.password < b.password ? -1 : 1))
    .filter((item) => {
      if (seen.has(item.password)) return false;
      seen.add(item.password);
      return true;
    }).slice(0, HISTORY_LIMIT);
}

export async function mergeWithChoices(local: VaultDoc, remote: VaultDoc, base: SyncBase | undefined, device: string, choices?: Resolution[], check?: () => void) {
  const { doc, stats, folderAliases } = mergeDocs(local, remote);
  const localEntries = new Map(local.entries.map((e) => [e.id, e]));
  const remoteEntries = new Map(remote.entries.map((e) => [e.id, e]));
  const original = new Map(base?.map((b) => [b.id, b.hashes]));
  const resolutions = new Map(choices?.map((v) => [v.id, v]));
  const folderIds = new Set(doc.folders.map((f) => f.id));
  const digest = await makeDigest();
  const folder = (id: string | null) => {
    if (!id) return null;
    const resolved = folderAliases.get(id) ?? id;
    return folderIds.has(resolved) ? resolved : null;
  };
  // Old local fingerprints may name a folder that one peer has already
  // collapsed. Match both names as the same path without rewriting the base,
  // adding aliases to the wire format, or searching every folder per record.
  const canonicalByHash = new Map<string, string>();
  if (base?.length && folderAliases.size) {
    const column = fields.indexOf("folderId");
    const formats = new Map<number, string>();
    for (const row of base) {
      const hash = row.hashes[column];
      if (hash && hash !== "~") formats.set(hash.length, hash);
    }
    let i = 0;
    for (const [alias, id] of folderAliases) {
      for (const format of formats.values()) {
        canonicalByHash.set(digest("folderId", alias, format), id);
        canonicalByHash.set(digest("folderId", id, format), id);
      }
      if (++i % 400 === 0) await checkpoint(check);
    }
  }
  const unchanged = (entry: Entry, field: ConflictField, prior: string) => {
    if (field === "folderId" && canonicalByHash.has(prior)) return folder(entry.folderId) === canonicalByHash.get(prior);
    return digest(field, entry[field], prior) === prior;
  };
  const conflicts: Conflict[] = [];
  let localPath: ReturnType<typeof captionLookup> | undefined, remotePath: ReturnType<typeof captionLookup> | undefined;
  const copies: Entry[] = [];
  const pairs: SplitPair[] = [];
  check?.();
  const resolveEntry = (merged: Entry): Entry => {
    const left = localEntries.get(merged.id), right = remoteEntries.get(merged.id);
    if (!left || !right) return merged;
    const hashes = original.get(left.id);
    const auto: Partial<Entry> = {};
    const ambiguous: ConflictField[] = [];
    const decision = resolutions.get(left.id);
    let leftChanged = false, rightChanged = false;
    fields.forEach((field, index) => {
      if (same(left[field], right[field])) return;
      if (field === "folderId" && folder(left.folderId) === folder(right.folderId)) return;
      const originalHash = hashes?.[index];
      if (originalHash && unchanged(left, field, originalHash)) {
        Object.assign(auto, { [field]: right[field] });
        rightChanged = true;
      } else if (originalHash && unchanged(right, field, originalHash)) {
        Object.assign(auto, { [field]: left[field] });
        leftChanged = true;
      } else ambiguous.push(field);
    });
    // Trash vs an independent edit must not silently hide the edited record.
    if (left.deletedAt !== right.deletedAt && !ambiguous.includes("deletedAt") && (ambiguous.length || (leftChanged && rightChanged))) {
      ambiguous.push("deletedAt");
    }
    if (ambiguous.length && !decision?.keepBoth && !ambiguous.every((field) => decision?.take[field])) {
      const folders = ambiguous.includes("folderId")
        ? { local: (localPath ??= captionLookup(local.folders))(left.folderId), remote: (remotePath ??= captionLookup(remote.folders))(right.folderId) }
        : undefined;
      conflicts.push({ id: left.id, fields: ambiguous, local: left, remote: right, folders });
      return merged;
    }
    if (ambiguous.length && decision?.keepBoth) {
      const changedAt = nowIso();
      const copy = { ...left, id: newId(), deviceId: device, updatedAt: changedAt, createdAt: changedAt, rev: 1 };
      copy.folderId = folder(left.folderId);
      if (merged.backupCodes) copy.backupCodes = merged.backupCodes;
      copies.push(copy);
      pairs.push([left.id, copy.id]);
      const kept = { ...right, folderId: folder(right.folderId) };
      if (merged.backupCodes) kept.backupCodes = merged.backupCodes;
      return kept;
    }
    for (const field of ambiguous) {
      Object.assign(auto, { [field]: decision?.take[field] === "remote" ? right[field] : left[field] });
    }
    const chosen = { ...merged, ...auto };
    chosen.folderId = folder(chosen.folderId);
    if (fields.every((field) => same(merged[field], chosen[field])) && !ambiguous.length) return merged;
    if (left.password !== right.password) chosen.passwordHistory = changedPasswordHistory(chosen.password, left, right);
    return { ...chosen, rev: Math.max(left.rev, right.rev) + 1,
      updatedAt: versionTime(nowIso(), left.updatedAt, right.updatedAt), deviceId: device };
  };
  const entries: Entry[] = [];
  let changed = false;
  for (const row of doc.entries) {
    const chosen = resolveEntry(row);
    changed ||= chosen !== row;
    entries.push(chosen);
    if (entries.length % 400 === 0) await checkpoint(check);
  }
  const final = copies.length ? [...copies, ...entries] : entries;
  return { doc: parseDoc({ ...doc, entries: final }),
    stats: changed || copies.length ? entryChanges(localEntries, final) : stats, conflicts, pairs };
}
