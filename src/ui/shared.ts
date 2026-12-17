import type { Entry, Folder } from "../core/types";
import { useMemo } from "react";
import { startEdit, useStore } from "../app/store";
import { auditEntries } from "../core/audit";
import { filterEntries } from "../core/search";
import type { EntryFilter } from "../core/types";
import { blankEntry } from "../core/vault";
import { deviceId } from "../platform";
import { useDebounced } from "./hooks";

export function useVisibleEntries() {
  const doc = useStore((s) => s.session?.doc);
  const filter = useStore((s) => s.filter);
  const query = useDebounced(useStore((s) => s.query), 60);
  const sort = useStore((s) => s.sort);
  return useMemo(() => (doc ? filterEntries(doc, filter, query, sort) : []), [doc, filter, query, sort]);
}

/** Search confirmation must not use the previous, still-painted debounced rows. */
export function firstVisibleEntry() {
  const { session, filter, query, sort } = useStore.getState();
  return session && filterEntries(session.doc, filter, query, sort)[0];
}

export function useIssueCount() {
  const entries = useStore((s) => s.session?.doc.entries);
  return useMemo(() => (entries ? auditEntries(entries).issues : 0), [entries]);
}

export function newEntry(mobile: boolean) {
  const f = useStore.getState().filter;
  const folderId = f.kind === "folder" && useStore.getState().session?.doc.folders.some(row => row.id === f.folderId) ? f.folderId : null;
  const draft = { ...blankEntry(deviceId(), folderId), favorite: f.kind === "favorites" };
  startEdit(draft, { mobile });
}

export function filterTitle(filter: EntryFilter, folderName: (id: string) => string): string {
  switch (filter.kind) {
    case "favorites":
      return "Избранное";
    case "unfiled":
      return "Без папки";
    case "trash":
      return "Корзина";
    case "folder":
      return folderName(filter.folderId);
    case "smart":
      return "Подборка";
    default:
      return "Все записи";
  }
}

/** Stable empty arrays for store selectors: a fresh `[]` per call makes React re-render forever. */
export const NO_FOLDERS: Folder[] = [];
export const NO_ENTRIES: Entry[] = [];
