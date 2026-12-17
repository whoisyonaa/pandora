import { newId } from "./bytes";
import { folderLabel } from "./folders";
import { MAX_FOLDERS } from "./schema";
import type { Folder, VaultDoc } from "./types";

type Draft = { name: string; parent: Target };
type Target = string | Draft | null;

const pathPart = (parent: string | null, name: string) => JSON.stringify([parent, folderLabel(name)]);
function childIndex(rows: Folder[]) {
  const index = new Map<string, string | null>();
  for (const row of rows) {
    const key = pathPart(row.parentId, row.name);
    index.set(key, index.has(key) ? null : row.id);
  }
  return index;
}

/** Only existing IDs are reused by default. The alternative is a separate,
 * explicit placement plan. It never revives deleted IDs or moves live folders.
 * Stock 0.x archives can be deep: resolve branches iteratively and cache even
 * failed paths. A slash in a folder name is just text, never a separator. */
export function folderRecovery(current: VaultDoc, archive: VaultDoc) {
  const deleted = new Set(current.tombstones.filter(t => t.kind === "folder").map(t => t.id));
  const live = current.folders.filter(f => !deleted.has(f.id));
  const existing = new Set(live.map(f => f.id));
  const archived = new Map(archive.folders.map(f => [f.id, f]));
  const currentChildren = childIndex(live), originalChildren = childIndex(archive.folders);
  const cache = new Map<string, Target>();
  const drafts: Draft[] = [];

  function resolve(id: string): Target {
    let cursor: string | null = id, target: Target = null;
    const stack: Folder[] = [], seen = new Set<string>();
    let valid = true;
    while (cursor !== null) {
      if (existing.has(cursor)) { target = cursor; break; }
      if (cache.has(cursor)) { target = cache.get(cursor) ?? null; valid = target !== null; break; }
      const source = archived.get(cursor);
      if (!source || seen.has(cursor)) { valid = false; break; }
      stack.push(source);
      seen.add(cursor);
      cursor = source.parentId;
    }
    while (stack.length) {
      const source = stack.pop()!;
      if (valid) {
        const candidate = target !== null && typeof target !== "string" ? undefined :
          currentChildren.get(pathPart(target, source.name));
        // Never co-opt a different archived identity that has since moved or
        // changed name. An ambiguous child also makes its descendants unsafe.
        valid = !!source.name.trim() && originalChildren.get(pathPart(source.parentId, source.name)) !== null &&
          candidate !== null && (!candidate || !archived.has(candidate));
        if (valid && candidate) target = candidate;
        else if (valid) {
          target = { name: source.name, parent: target };
          drafts.push(target);
        }
      }
      if (!valid) target = null;
      cache.set(source.id, target);
    }
    return valid ? target : null;
  }

  const absent = new Map<string, Target>();
  for (const entry of archive.entries) {
    if (entry.folderId && !existing.has(entry.folderId)) absent.set(entry.id, resolve(entry.folderId));
  }
  return (selected: ReadonlySet<string>) => {
    let affected = 0, recoverable = 0;
    const needed = new Set<Draft>();
    for (const id of selected) {
      if (!absent.has(id)) continue;
      affected++;
      let node = absent.get(id);
      if (!node) continue;
      recoverable++;
      while (node && typeof node !== "string" && !needed.has(node)) {
        needed.add(node);
        node = node.parent;
      }
    }
    const overLimit = needed.size + current.folders.length > MAX_FOLDERS;
    return {
      affected, recoverable, add: needed.size, overLimit,
      materialize(recover: boolean, deviceId: string, now: string) {
        if (recover && overLimit) throw new Error("Превышен лимит папок. Можно вернуть записи без недостающих папок");
        const folders = [...current.folders];
        const made = new Map<Draft, string>();
        function destination(target: Target) {
          if (target === null || typeof target === "string") return target;
          const id = made.get(target);
          if (!id) throw new Error("Не удалось определить папку. Повторите проверку копии");
          return id;
        }
        if (recover) for (const draft of drafts) {
          if (!needed.has(draft)) continue;
          const id = newId();
          folders.push({ id, name: draft.name, parentId: destination(draft.parent),
            deviceId, createdAt: now, updatedAt: now, rev: 1 });
          made.set(draft, id);
        }
        return {
          folders,
          place(id: string | null) {
            if (!id) return null;
            if (existing.has(id)) return id;
            return recover ? destination(cache.get(id) ?? null) : null;
          },
        };
      },
    };
  };
}
