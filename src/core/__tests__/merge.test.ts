import { describe, expect, it } from "vitest";
import { mergeDocs } from "../merge";
import { blankEntry, createFolder, emptyDoc, purgeEntries, saveEntry, trashEntry } from "../vault";

const later = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

describe("sync merge", () => {
  it("keeps a permanent delete from being resurrected by an older copy", () => {
    const base = saveEntry(emptyDoc(), { ...blankEntry("a"), title: "Bank", password: "1" }, "a");
    const id = base.entries[0]!.id;
    const deletedOnA = purgeEntries(base, [id]);
    const { doc } = mergeDocs(deletedOnA, base);
    expect(doc.entries).toHaveLength(0);
    const back = mergeDocs(base, deletedOnA).doc;
    expect(back.entries).toHaveLength(0);
  });

  it("is deterministic and keeps the losing password in history", () => {
    const base = saveEntry(emptyDoc(), { ...blankEntry("a"), title: "Mail", password: "base" }, "a");
    const e = base.entries[0]!;
    const onA = { ...base, entries: [{ ...e, password: "from-a", updatedAt: later(e.updatedAt, 1000), rev: 2, deviceId: "a" }] };
    const onB = { ...base, entries: [{ ...e, password: "from-b", updatedAt: later(e.updatedAt, 2000), rev: 2, deviceId: "b" }] };
    const ab = mergeDocs(onA, onB).doc;
    const ba = mergeDocs(onB, onA).doc;
    expect(ab.entries[0]!.password).toBe("from-b");
    expect(ba.entries[0]!.password).toBe("from-b");
    expect(ab.entries[0]!.passwordHistory.map((h) => h.password)).toContain("from-a");
  });

  it("syncs trash state and collapses duplicate folders created on two devices", () => {
    let a = createFolder(emptyDoc(), "Работа", null, "a").doc;
    let b = createFolder(emptyDoc(), "работа", null, "b").doc;
    a = saveEntry(a, { ...blankEntry("a", a.folders[0]!.id), title: "Jira" }, "a");
    b = saveEntry(b, { ...blankEntry("b", b.folders[0]!.id), title: "Slack" }, "b");
    a = trashEntry(a, a.entries[0]!.id, "a");
    const m1 = mergeDocs(a, b).doc;
    const m2 = mergeDocs(b, a).doc;
    expect(m1.folders).toHaveLength(1);
    expect(m2.folders.map((f) => f.id)).toEqual(m1.folders.map((f) => f.id));
    expect(new Set(m1.entries.map((e) => e.folderId))).toEqual(new Set([m1.folders[0]!.id]));
    expect(m1.entries.find((e) => e.title === "Jira")!.deletedAt).not.toBeNull();
  });
});
