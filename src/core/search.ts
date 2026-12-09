import { time } from "./clock";
import { hostOf } from "./icon";
import type { Entry, EntryFilter, SortMode, VaultDoc } from "./types";
import { descendants } from "./vault";

const fold = (s: string) => s.toLocaleLowerCase("ru").replace(/ё/g, "е");

function score(e: Entry, tokens: string[]): number {
  const title = fold(e.title);
  const host = fold(hostOf(e.url));
  const user = fold(e.username);
  const rest = fold(`${e.url} ${e.notes} ${e.tags.join(" ")}`);
  let total = 0;
  for (const t of tokens) {
    if (title.startsWith(t) || host.startsWith(t)) total += 6;
    else if (title.includes(t) || host.includes(t)) total += 4;
    else if (user.includes(t)) total += 3;
    else if (rest.includes(t)) total += 1;
    else return 0;
  }
  return total;
}

export function filterEntries(doc: VaultDoc, filter: EntryFilter, query: string, sort: SortMode): Entry[] {
  let list: Entry[];
  switch (filter.kind) {
    case "trash":
      list = doc.entries.filter((e) => e.deletedAt);
      break;
    case "favorites":
      list = doc.entries.filter((e) => !e.deletedAt && e.favorite);
      break;
    case "unfiled":
      list = doc.entries.filter((e) => !e.deletedAt && !e.folderId);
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
      .sort((a, b) => b.s - a.s || a.e.title.localeCompare(b.e.title, "ru"))
      .map((x) => x.e);
  }
  const by: Record<SortMode, (a: Entry, b: Entry) => number> = {
    title: (a, b) => a.title.localeCompare(b.title, "ru", { sensitivity: "base" }),
    updated: (a, b) => time(b.updatedAt) - time(a.updatedAt),
    created: (a, b) => time(b.createdAt) - time(a.createdAt),
    used: (a, b) => (doc.usage[b.id]?.count ?? 0) - (doc.usage[a.id]?.count ?? 0) || time(doc.usage[b.id]?.lastUsedAt) - time(doc.usage[a.id]?.lastUsedAt),
  };
  const cmp = filter.kind === "trash" ? (a: Entry, b: Entry) => time(b.deletedAt) - time(a.deletedAt) : by[sort];
  return [...list].sort(cmp);
}
