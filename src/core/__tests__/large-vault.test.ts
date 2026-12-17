import { describe, expect, it } from "vitest";
import { descendants, folderCaption, folderRows, folderSummary, pathLookup, rootedFolders } from "../folders";
import type { Folder } from "../types";
import { auditEntries } from "../audit";
import { blankEntry, deleteFolder, emptyDoc } from "../vault";
import { collectionCount, filterEntries } from "../search";
import { saveCollection, type CollectionDraft } from "../features";

const f = (id: string, parentId: string | null = null): Folder => ({
  id, parentId, name: id, createdAt: "2026-01-02", updatedAt: "2026-01-02", rev: 1, deviceId: "test",
});

describe("Large local vaults", () => {
  it("sorts siblings, preserves the hierarchy and handles cycles identically in either import order", () => {
    const folders = [f("c", "b"), f("b", "a"), f("a","c"), f("z","missing"), f("d","d"), f("e","b")];
    const expected = ["a", "a / b", "a / b / c", "a / b / e", "d", "z"];
    expect(folderRows(folders).map((r) => r.label)).toEqual(expected);
    expect(folderRows(folders).map(r => folderCaption(folders, r.folder.id))).toEqual(expected);
    expect(folderCaption(folders, "missing")).toBe("Папка недоступна");
    expect(folderRows([...folders].reverse()).map((r) => r.label)).toEqual(expected);
    expect(folderRows(folders, new Set(["b"])).map((r) => r.label)).toEqual(["a", "a / b", "d", "z"]);
    expect(descendants(folders, "a")).toEqual(new Set(["a", "b", "c", "e"]));
    expect(rootedFolders(folders).filter((r) => r.parentId === null)).toHaveLength(3);
    expect(folders[2]?.parentId).toBe("c");
  });

  it("disambiguates repeated siblings in the view and picker but never modifies the source or exported path", () => {
    const folders = [{...f("b"),name:"Work"},{...f("a"),name:"Work"},f("Child","b")];
    const titles = ["Work · 1/2","Work · 2/2","Work · 2/2 / Child"];
    expect(folderRows(folders).map(r => r.label)).toEqual(titles);
    expect(folderRows([...folders].reverse()).map(r => r.label)).toEqual(titles);
    expect(folderCaption(folders,"Child")).toBe(titles[2]);
    expect(pathLookup(folders)("Child")).toBe("Work / Child");
    expect(folders[0]!.name).toBe("Work");
  });

  it("handles a deeply nested legacy chain without recursion or losing the exact export path", () => {
    const folders = Array.from({ length: 10_000 }, (_, i) => f(String(i), i ? String(i - 1) : null)).reverse();
    const index = folderRows(folders);
    expect(index).toHaveLength(10_000);
    expect(index.at(-1)?.label).toBe("… / 9996 / 9997 / 9998 / 9999");
    expect(folderCaption(folders,"9999")).toEqual(index.at(-1)?.label);
    expect(descendants(folders, "16").size).toBe(9_984);
    expect(pathLookup(folders)("9999").split(" / ")).toHaveLength(10_000);
  });

  it("keeps sidebar counts, folder selection and deletion aligned for legacy cycles and disconnected entries", () => {
    const folders = [f("b", "a"), f("a","c"), f("c","b"), f("d", "gone")];
    const doc = { ...emptyDoc(), folders, entries: ["a", "b", "c", "d", "gone", null].map((id,i) => ({
      ...blankEntry("pc", id), favorite: i === 1, deletedAt: i === 3 ? "2026-02-09" : null,
    })) };
    const counts = folderSummary(folders, doc.entries);
    expect(counts).toMatchObject({all:5, fav:1, unfiled:2, trash:1});
    expect(counts.byFolder.get("a")).toBe(3);
    expect(counts.byFolder.get("b")).toBe(2);
    expect(counts.byFolder.get("c")).toBe(1);
    for (const {id} of folders) {
      expect(filterEntries(doc, {kind:"folder", folderId:id}, "", "title")).toHaveLength(counts.byFolder.get(id) ?? 0);
    }
    expect(filterEntries(doc, {kind:"folder", folderId:"gone"}, "", "title")).toHaveLength(0);
    expect(filterEntries(doc, {kind:"unfiled"}, "", "title")).toHaveLength(2);
    expect(deleteFolder(doc,"c","qa").folders.map(r => r.id)).toEqual(["b","a","d"]);
    expect(deleteFolder(doc,"gone","qa")).toEqual(doc);
  });

  it("previews the same live entries as a saved smart filter, including query, nested folders, notes and tags", () => {
    const folders = [f("a"), f("b","a")];
    const entries = ["a","b","gone",null,"b"].map((id,i) => ({
      ...blankEntry("pc",id), title: "Зелёный чай " + i, tags: i === 1 ? ["мёд"] : [], favorite: i === 1,
      type: i === 2 ? "note" as const : "login" as const, deletedAt: i === 4 ? "2026-02-09" : null,
    }));
    const doc = { ...emptyDoc(), folders, entries };
    for (const [scope, expected] of [["unfiled",2], ["all",4], ["favorites",1], ["note",1], ["login",3], ["folder",2]] as const) {
      const draft: CollectionDraft = {id:"qa", name:"Чай", query:" ЗЕЛЕНЫЙ ", tag:"", untagged:false, scope, folderId:"a"};
      for (const patch of [{}, {untagged:true}, {tag:" МЕД "}, {query:"нет"}]) {
        const options = { ...draft, ...patch };
        const saved = saveCollection(doc, options, "qa");
        const result = filterEntries(saved, {kind:"smart", id:"qa"}, "", "updated");
        expect(collectionCount(doc, options)).toBe(result.length);
        if (!Object.keys(patch).length) expect(result).toHaveLength(expected);
        expect(filterEntries(saved, {kind:"smart",id:"qa"}, " 1 ", "title")).toEqual(result.filter(x => x.title.endsWith("1")));
      }
    }
  });

  it("counts a 10,000-folder chain from the leaves without stack growth", () => {
    const folders = Array.from({ length: 10_000 }, (_, i) => f(String(i), i ? String(i - 1) : null)).reverse();
    const counts = folderSummary(folders, [blankEntry("qa","9999"),blankEntry("qa","487")]);
    expect([counts.byFolder.get("0"), counts.byFolder.get("487"), counts.byFolder.get("9999")]).toEqual([2,2,1]);
  });

  it("counts every affected login once, even when a large repeated group triggers multiple categories", () => {
    const fixture = blankEntry("pc");
    const rows = Array.from({ length: 5_000 }, (_, i) => ({ ...fixture, id: String(i), password: "test", url: "http://example.test/" }));
    const report = auditEntries(rows);
    expect(report.issues).toBe(5_000);
    expect(report.weak).toHaveLength(5_000);
    expect(report.reused[0]).toHaveLength(5_000);
    expect(report.insecure).toHaveLength(5_000);
  });
});
