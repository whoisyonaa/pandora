import type { Entry, Folder } from "./types";

/** Keep sibling matching identical in sync and selective restoration. */
export const folderLabel = (name: string) => name.trim().toLocaleLowerCase("ru").replace(/ё/g, "е");

const collator = new Intl.Collator("ru", { sensitivity: "base" });
const byName = (x: Folder, y: Folder) => collator.compare(x.name, y.name) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/** Keep every folder visible. A cycle has one deterministic root, independent of iteration order. */
export function rootedFolders(folders: Folder[]): Folder[] {
  const parents = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  const seen = new Set<string>();
  for (const { id } of folders) {
    if (seen.has(id)) continue;
    const path: string[] = [];
    const positions = new Map<string, number>();
    let node: string | null = id;
    while (node && !seen.has(node)) {
      const at = positions.get(node);
      if (at !== undefined) {
        const root = path.slice(at).reduce((a, b) => a < b ? a : b);
        parents.set(root, null);
        break;
      }
      positions.set(node, path.length);
      path.push(node);
      const next = parents.get(node);
      if (!next || !parents.has(next)) {
        parents.set(node, null);
        break;
      }
      node = next;
    }
    path.forEach((key) => seen.add(key));
  }
  return folders.map((f) => f.parentId === parents.get(f.id) ? f : { ...f, parentId: parents.get(f.id) ?? null });
}

function groups(folders: Folder[]) {
  const children = new Map<string | null, Folder[]>();
  for (const f of folders) {
    const group = children.get(f.parentId);
    if (group) group.push(f);
    else children.set(f.parentId, [f]);
  }
  return children;
}

/** Ordinals disambiguate identical names in this parent only. Never
 * rename data on disk, change CSV paths or include any account details. */
function siblingNames(children: ReturnType<typeof groups>) {
  const captions = new Map<string, string>();
  for (const siblings of children.values()) {
    if (siblings.length < 2) continue;
    const index = new Map<string, Folder[]>();
    for (const row of siblings) {
      const key = folderLabel(row.name);
      const group = index.get(key) ?? [];
      group.push(row);
      index.set(key, group);
    }
    for (const group of index.values()) {
      if (group.length < 2) continue;
      group.sort(byName).forEach((row,i) => captions.set(row.id, row.name + " · " + (i + 1) + "/" + group.length));
    }
  }
  return captions;
}

/** Bounded breadcrumb previews; an archive keeps full ancestry. No recursion on deep 0.x trees. */
export function folderRows(folders: Folder[], collapsed?: ReadonlySet<string>) {
  const children = groups(rootedFolders(folders));
  const titles = siblingNames(children);
  for (const group of children.values()) group.sort(byName).reverse();
  type Frame = { folder: Folder; depth: number; trail: string[] };
  const stack: Frame[] = (children.get(null) ?? []).map((folder) => ({ folder, depth: 0, trail: [] }));
  const rows: { folder: Folder; depth: number; hasChildren: boolean; title: string; label: string }[] = [];
  while (stack.length) {
    const {folder, depth, trail} = stack.pop()!;
    const nested = children.get(folder.id);
    const title = titles.get(folder.id) ?? folder.name;
    const parts = [...trail, title];
    const label = (depth > trail.length ? "… / " : "") + parts.join(" / ");
    rows.push({ folder, depth, title, label, hasChildren: !!nested });
    if (!nested || collapsed?.has(folder.id)) continue;
    const path = parts.slice(-3);
    for (const child of nested) stack.push({ folder: child, depth: depth + 1, trail: path });
  }
  return rows;
}

export function descendants(folders: Folder[], id: string): Set<string> {
  if (!folders.some(f => f.id === id)) return new Set<string>();
  const children = groups(rootedFolders(folders));
  const out = new Set([id]);
  for (const key of out) for (const child of children.get(key) ?? []) out.add(child.id);
  return out;
}

/** The sidebar includes descendants, just like opening the folder. Count each live row once. */
export function folderSummary(folders: Folder[], entries: Entry[]) {
  const byFolder = new Map(folders.map(f => [f.id, 0]));
  let all = 0, fav = 0, unfiled = 0;
  for (const entry of entries) {
    if (entry.deletedAt) continue;
    all++;
    if (entry.favorite) fav++;
    if (!entry.folderId || !byFolder.has(entry.folderId)) unfiled++;
    else byFolder.set(entry.folderId, byFolder.get(entry.folderId)! + 1);
  }
  const children = groups(rootedFolders(folders));
  const ordered = [...(children.get(null) ?? [])];
  for (const parent of ordered) {
    for (const child of children.get(parent.id) ?? []) ordered.push(child);
  }
  for (let i = ordered.length - 1; i >= 0; i--) {
    const { id, parentId } = ordered[i]!;
    if (parentId) byFolder.set(parentId, byFolder.get(parentId)! + byFolder.get(id)!);
  }
  return { all, fav, unfiled, trash: entries.length - all, byFolder };
}

/** Build a bounded caption index once per conflict list, not per row. */
export function captionLookup(folders: Folder[]) {
  const roots = rootedFolders(folders);
  const byId = new Map(roots.map(f => [f.id, f]));
  const titles = siblingNames(groups(roots));
  return (id?: string | null) => {
    if (!id) return "";
    const names: string[] = [];
    let node = byId.get(id);
    if (!node) return "Папка недоступна";
    while (node && names.length < 4) {
      names.push(titles.get(node.id) ?? node.name);
      node = node.parentId ? byId.get(node.parentId) : undefined;
    }
    return (node ? "… / " : "") + names.reverse().join(" / ");
  };
}

export function folderCaption(folders: Folder[], id?: string | null) {
  return id ? captionLookup(folders)(id) : "";
}

/** Build once per export, not once per record. Stop cycles even for imported input. */
export function pathLookup(folders: Folder[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  return (id: string | null) => {
    const names: string[] = [];
    const guard = new Set<string>();
    let cur = id;
    while (cur && !guard.has(cur)) {
      guard.add(cur);
      const folder = byId.get(cur);
      if (!folder) break;
      names.push(folder.name);
      cur = folder.parentId;
    }
    return names.reverse().join(" / ");
  };
}
