import { describe, expect, it } from "vitest";
import { restoreCopies } from "../features";
import type { Folder, VaultDoc } from "../types";
import { blankEntry, emptyDoc, folderPath } from "../vault";

const date = "2026-05-01T12:00:00.000Z";
const folder = (id: string, name: string, parentId: string | null = null): Folder => ({
  id, name, parentId, rev: 2, deviceId: "archive", createdAt: date, updatedAt: date,
});
function archive(folders: Folder[], ids: string[]): VaultDoc {
  return { ...emptyDoc(), folders, entries: ids.map((folderId, i) => ({
    ...blankEntry("archive"), id: "selected-" + i, title: "QA " + i, folderId, password: "  synthetic " + i + "  ",
  })) };
}
const ids = (n: number) => new Set(Array.from({ length: n }, (_, i) => "selected-" + i));
const recover = (current: VaultDoc, snapshot: VaultDoc, n: number) =>
  restoreCopies(current, snapshot, ids(n), "phone", { recoverFolders: true });

describe("selective restore: folder placement", () => {
  it("does not add or guess a folder by default; restores only selected paths after opt-in", () => {
    const snapshot = archive([folder("a", "Lab"), folder("b", "Art", "a"), folder("ignored", "Other", "a")], ["b", "b", "ignored"]);
    const current: VaultDoc = { ...emptyDoc(), folders: [folder("live", "LAB")],
      tombstones: [{ id: "b", kind: "folder", deletedAt: date }] };
    const before = structuredClone(current);
    const fallback = restoreCopies(current, snapshot, ids(2), "phone");
    expect(fallback.entries.every(e => e.folderId === null)).toBe(true);
    expect(fallback.folders).toEqual(current.folders);
    const result = recover(current, snapshot, 2);
    expect(current).toEqual(before);
    expect(result.folders).toHaveLength(2);
    expect(result.folders[0]).toEqual(current.folders[0]);
    expect(result.folders[1]).toMatchObject({ name: "Art", parentId: "live", rev: 1, deviceId: "phone" });
    expect(result.folders[1]!.id).not.toBe("b");
    expect(result.tombstones).toEqual(current.tombstones);
    expect(result.entries.map(e => e.folderId)).toEqual([result.folders[1]!.id, result.folders[1]!.id]);
    expect(result.entries.map(e => e.password)).toEqual(["  synthetic 0  ", "  synthetic 1  "]);
    const again = recover(result, snapshot, 1);
    expect(again.folders).toEqual(result.folders);
    expect(again.entries[0]!.folderId).toBe(result.folders[1]!.id);
  });

  it("matches components, not slash-joined paths, and respects a folder deliberately moved on this device", () => {
    const snapshot = archive([folder("ab", "A / B"), folder("a", "A"), folder("b", "B", "a"),
      folder("stable", "Previous"), folder("moved", "Records", "stable")], ["ab", "b", "stable", "moved"]);
    const current = { ...emptyDoc(), folders: [folder("root", "A"), folder("leaf", "B", "root"),
      folder("label", "A / B"), folder("stable", "Today", "root")] };
    const result = recover(current, snapshot, 4);
    expect(result.entries.slice(0, 3).map(e => e.folderId)).toEqual(["label", "leaf", "stable"]);
    expect(result.folders).toHaveLength(5);
    expect(folderPath(result.folders, result.entries[3]!.folderId)).toBe("A / Today / Records");
  });

  it("keeps copies unfiled if a mapping would be ambiguous, orphaned or circular, and adds no empty ancestors", () => {
    const snapshot = archive([
      folder("duplicate", "Laboratory"), folder("parent", "Images"), folder("x", "Фото", "parent"), folder("y", "ФОТО", "parent"),
      folder("a", "First", "b"), folder("b", "Second", "a"), folder("gone", "Orphan", "unavailable"),
      folder("renamed", "Previous"), folder("other", "Studio"),
    ], ["duplicate", "x", "y", "a", "gone", "missing", "other"]);
    const current = { ...emptyDoc(), folders: [
      folder("duplicate-a", "Laboratory"), folder("duplicate-b", "LABORATORY"), folder("renamed", "Studio"),
    ] };
    const result = recover(current, snapshot, snapshot.entries.length);
    expect(result.entries).toHaveLength(7);
    expect(result.entries.every(e => e.folderId === null)).toBe(true);
    expect(result.folders).toEqual(current.folders);
  });

  it("rebuilds a deep tree once even when the file lists children first", () => {
    const n = 4_096;
    const tree = Array.from({length: n}, (_, i) => folder("source-" + i, "Section", i ? "source-" + (i - 1) : null)).reverse();
    const result = recover(emptyDoc(), archive(tree, ["source-4095", "source-4094"]), 2);
    expect(result.folders).toHaveLength(n);
    expect(result.folders[0]!.parentId).toBeNull();
    expect(result.folders.at(-1)!.id).toBe(result.entries[0]!.folderId);
    expect(result.folders.at(-1)!.parentId).toBe(result.entries[1]!.folderId);
  });

  it("does not partially insert a path over the folder limit; explicit unfiled restore still works", () => {
    const current = { ...emptyDoc(), folders: Array.from({length: 9_999}, (_, i) => folder("existing-" + i, "S" + i)) };
    const snapshot = archive([folder("a", "New"), folder("b", "Newer", "a")], ["b"]);
    expect(() => recover(current, snapshot, 1)).toThrow(/папок/);
    expect(current.folders).toHaveLength(9_999);
    expect(restoreCopies(current, snapshot, ids(1), "phone").entries[0]!.folderId).toBeNull();
  });
});
