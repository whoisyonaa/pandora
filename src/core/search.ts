import { time } from "./clock";
import { hostOf } from "./icon";
import type { Entry, EntryFilter, SortMode, VaultDoc } from "./types";
import type { CollectionDraft } from "./features";
import { descendants } from "./folders";

const fold = (s: string) => s.toLocaleLowerCase("ru").replace(/ё/g, "е");

const byTitle = new Intl.Collator("ru", { sensitivity: "base" });
const byMatch = new Intl.Collator("ru");

function score(e: Entry, tokens: string[]): number {
  const title = fold(e.title);
  const host = fold(hostOf(e.url));
  const user = fold(e.username);
  let rest: string | undefined;
  let total = 0;
  for (const t of tokens) {
    if (title.startsWith(t) || host.startsWith(t)) total += 6;
    else if (title.includes(t) || host.includes(t)) total += 4;
    else if (user.includes(t)) total += 3;
    else if ((rest ??= fold(`${e.url} ${e.notes} ${e.tags.join(" ")}`)).includes(t)) total += 1;
    else return 0;
  }
  return total;
}

type Criteria = Omit<CollectionDraft, "name" | "id">;

function unfiled(doc: VaultDoc) {
  const ids = new Set(doc.folders.map(f => f.id));
  return (e: Entry) => !e.deletedAt && (!e.folderId || !ids.has(e.folderId));
}

function collectionPredicate(doc: VaultDoc, { scope, folderId, tag, untagged }: Criteria) {
  const nested = scope === "folder" ? descendants(doc.folders, folderId ?? "") : null;
  const noFolder = scope === "unfiled" ? unfiled(doc) : null;
  const label = fold(tag.trim());
  return (entry: Entry) => {
    if (entry.deletedAt || (nested && (!entry.folderId || !nested.has(entry.folderId)))) return false;
    if (noFolder && !noFolder(entry)) return false;
    if (scope === "favorites" && !entry.favorite) return false;
    if ((scope === "login" || scope === "note") && entry.type !== scope) return false;
    if (untagged) return !entry.tags.length;
    return !label || entry.tags.some(t => fold(t) === label);
  };
}

/** Preview without sorting or putting matching account names into a second dialog. */
export function collectionCount(doc: VaultDoc, criteria: Criteria) {
  const matches = collectionPredicate(doc, criteria);
  const tokens = fold(criteria.query).split(/\s+/).filter(Boolean);
  let count = 0;
  for (const row of doc.entries) {
    if (matches(row) && (!tokens.length || score(row, tokens) > 0)) count++;
  }
  return count;
}

export function filterEntries(doc: VaultDoc, filter: EntryFilter, query: string, sort: SortMode): Entry[] {
  let list: Entry[];
  switch (filter.kind) {
    case "smart": {
      const c = doc.collections?.find((s) => s.id === filter.id && !s.deletedAt);
      if (!c) return [];
      list = doc.entries.filter(collectionPredicate(doc, c));
      query = [c.query, query].join(" ");
      break;
    }
    case "trash":
      list = doc.entries.filter((e) => e.deletedAt);
      break;
    case "favorites":
      list = doc.entries.filter((e) => !e.deletedAt && e.favorite);
      break;
    case "unfiled":
      list = doc.entries.filter(unfiled(doc));
      break;
    case "folder": {
      const ids = descendants(doc.folders, filter.folderId);
      list = doc.entries.filter((e) => !e.deletedAt && e.folderId && ids.has(e.folderId));
      break;
    }
    default:
      list = doc.entries.filter((e) => !e.deletedAt);
  }
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (tokens.length) {
    return list
      .map((e) => ({ e, s: score(e, tokens) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || byMatch.compare(a.e.title, b.e.title))
      .map((x) => x.e);
  }
  const by: Record<SortMode, (a: Entry, b: Entry) => number> = {
    title: (a, b) => byTitle.compare(a.title, b.title),
    updated: (a, b) => time(b.updatedAt) - time(a.updatedAt),
    created: (a, b) => time(b.createdAt) - time(a.createdAt),
    used: (a, b) => (doc.usage[b.id]?.count ?? 0) - (doc.usage[a.id]?.count ?? 0) || time(doc.usage[b.id]?.lastUsedAt) - time(doc.usage[a.id]?.lastUsedAt),
  };
  const cmp = filter.kind === "trash" ? (a: Entry, b: Entry) => time(b.deletedAt) - time(a.deletedAt) : by[sort];
  return list.sort(cmp);
}
