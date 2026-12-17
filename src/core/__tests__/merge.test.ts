import { describe, expect, it } from "vitest";
import { mergeDocs } from "../merge";
import { appendCodes, markCodeUsed, ruleFor, saveCollection, saveRule } from "../features";
import { DEFAULT_PASSWORD } from "../generator";
import { blankEntry, createFolder, emptyDoc, purgeEntries, renameFolder, restoreEntry, saveEntry, trashEntry } from "../vault";

const later = (iso: string, ms: number) => new Date(Date.parse(iso) + ms).toISOString();

describe("sync merge", () => {
  function futureCopy() {
    const future = "2051-01-07T09:01:02.123Z";
    const seed = createFolder(emptyDoc(), "Lab", null, "desk");
    const entry = { ...blankEntry("desk", seed.folder.id), title:"Archive", password:"preserve", backupCodes:appendCodes([], "sample") };
    let doc = saveEntry(seed.doc, entry, "desk");
    doc = saveRule(doc, "qa.test", { ...DEFAULT_PASSWORD, length: 30 }, "desk");
    doc = saveCollection(doc, { name: "Studio", query: "", scope: "login", folderId: null, tag: "", untagged: true }, "desk");
    for (const row of [doc.entries[0]!, doc.folders[0]!, doc.generatorRules![0]!, doc.collections![0]!]) row.updatedAt = future;
    return doc;
  }

  it("does not revert explicit updates after reading another device's later clock", () => {
    const source = futureCopy();
    let next = renameFolder(source, source.folders[0]!.id, "Work", "phone");
    next = saveCollection(next, { ...source.collections![0]!, name: "Revised" }, "phone");
    next = saveRule(next, "qa.test", { ...DEFAULT_PASSWORD, length: 36 }, "phone");
    next = saveEntry(next, { ...source.entries[0]!, notes: "local note" }, "phone");
    for (const doc of [mergeDocs(next, source).doc, mergeDocs(source, next).doc]) {
      expect(doc.folders[0]!.name).toBe("Work");
      expect(doc.collections![0]!.name).toBe("Revised");
      expect(ruleFor(doc, "qa.test")?.length).toBe(36);
      expect(doc.entries[0]!.notes).toBe("local note");
    }
  });

  it("honors later deletions, restores and code usage even when this clock is behind", () => {
    const source = futureCopy();
    const item = source.entries[0]!;
    let next = markCodeUsed(source, item.id, item.backupCodes![0]!.id, "phone");
    next = trashEntry(next, item.id, "phone");
    next = saveRule(next, "qa.test", null, "phone");
    next = saveCollection(next, source.collections![0]!, "phone", true);
    const deleted = mergeDocs(next, source).doc;
    expect(deleted.entries[0]!.deletedAt).toBeTruthy();
    expect(deleted.entries[0]!.backupCodes?.[0]?.usedAt).toBeTruthy();
    expect(ruleFor(deleted, "qa.test")).toBeUndefined();
    expect(deleted.collections![0]!.deletedAt).toBeTruthy();
    const restored = restoreEntry(deleted, item.id, "phone");
    const merged = mergeDocs(deleted, restored).doc;
    expect(merged.entries[0]!.deletedAt).toBeNull();
    expect(merged.entries[0]!.backupCodes?.[0]?.usedAt).toBeTruthy();
  });

  it("keeps a permanent marker after years offline and ignores clock skew on a returning device", () => {
    const base = saveEntry(emptyDoc(), { ...blankEntry("a"), title: "Archive" }, "a");
    const stale = base.entries[0]!;
    const deleted = purgeEntries(base, [stale.id]);
    deleted.tombstones[0]!.deletedAt = "2020-01-01T00:00:00.000Z";
    const left = mergeDocs(deleted, emptyDoc()).doc;
    expect(left.tombstones).toHaveLength(1);
    expect(mergeDocs(base, left).doc.entries).toEqual([]);
    expect(mergeDocs(left, base).doc.entries).toEqual([]);
  });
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

  it("converges on equal timestamps, counters and device IDs, including equivalent use dates", () => {
    const stamp = "2026-01-01T00:00:00.000Z", same = "2026-01-01T05:00:00.000+05:00";
    const parent = createFolder(emptyDoc(), "Team", null, "pc").doc;
    const entry = { ...blankEntry("pc"), title: "Temp", updatedAt: stamp };
    const version = (name: string, usedAt: string) => ({
      ...parent, folders: [{ ...parent.folders[0]!, name }],
      entries: [{ ...entry, title: name, backupCodes: [{ id: "blue", value: "once", usedAt }] }],
      usage: { [entry.id]: { count: 1, lastUsedAt: usedAt } },
      tombstones: [{ kind: "entry" as const, id: "old", deletedAt: usedAt }],
    });
    const a = version("East", stamp), b = version("West", same);
    const ab = mergeDocs(a, b).doc;
    expect(ab).toEqual(mergeDocs(b, a).doc);
    expect(mergeDocs(ab, ab).doc).toEqual(ab);
  });

  const folder = (id:string, name:string, parentId:string | null) => ({
    id, name, parentId, createdAt:"2026-01-01T00:00:00.000Z", updatedAt:"2026-01-01T00:00:00.000Z", rev:1, deviceId:"test",
  });

  it("preserves distinct siblings known to coexist before sync, including two subtrees and their smart filters", () => {
    const folders = [folder("a","Home",null), folder("b","Home", null),
      folder("c","Notes","a"),folder("d","Notes","b")];
    const source = saveCollection({...emptyDoc(), folders, entries:[
      {...blankEntry("a","c"),title:"One"}, {...blankEntry("b","d"),title:"Two"},
    ]}, {name:"Second path",id:"choice",scope:"folder",tag:"",query:"",untagged:false,folderId:"b"}, "qa");
    for (const next of [mergeDocs(source,emptyDoc()), mergeDocs(emptyDoc(),source), mergeDocs(source,source)]) {
      expect(next.folderAliases.size).toBe(0);
      expect(next.doc.folders.map(row => [row.id,row.parentId])).toEqual([["a",null],["b",null],["c","a"],["d","b"]]);
      expect(next.doc.entries.find(e => e.title === "Two")?.folderId).toBe("d");
      expect(next.doc.collections?.[0]?.folderId).toBe("b");
    }
  });

  it("never chooses arbitrarily between several duplicate paths or a sibling newly added beside a shared folder", () => {
    const folders = [folder("first","Работа",null),folder("second","работа",null)];
    const pair = {...emptyDoc(), folders};
    for (const id of ["first","third"]) {
      const one = {...emptyDoc(), folders:[folder(id,"Работа",null)]};
      const a = mergeDocs(pair,one), b = mergeDocs(one,pair);
      expect(a.doc.folders).toHaveLength(id === "third" ? 3 : 2);
      expect(a.doc).toEqual(b.doc);
      expect(a.folderAliases.size).toBe(0);
      expect(mergeDocs(a.doc,pair).doc).toEqual(a.doc);
    }
  });

  it("reports canonical membership changes even if the matching folder arrives without an entry", () => {
    const a = { ...emptyDoc(), folders:[folder("aa","Team",null)] };
    const b = { ...emptyDoc(), folders:[folder("bb","Team",null)],
      entries:[{ ...blankEntry("secondary", "bb"), title:"Billing" }] };
    const changed = mergeDocs(b,a);
    expect(changed.stats).toEqual({added:0, updated:1, removed:0});
    expect(mergeDocs(changed.doc,a).stats).toEqual({added:0, updated:0, removed:0});
  });

  it("canonicalizes a re-rooted orphan in one pass, without a second sync changing its folder", () => {
    const a = { ...emptyDoc(), folders: [folder("aa","Home",null)] };
    const b = { ...emptyDoc(), folders: [folder("bb","home","removed")],
      entries:[{ ...blankEntry("secondary", "bb"), title:"Billing" }] };
    for (const merged of [mergeDocs(a,b).doc, mergeDocs(b,a).doc]) {
      expect(merged.folders.map(f => f.id)).toEqual(["aa"]);
      expect(merged.entries[0]?.folderId).toBe("aa");
      expect(mergeDocs(merged, merged).doc).toEqual(merged);
    }
  });

  it("collapses two independent trees and keeps deep entries and smart collection filters aligned", () => {
    const depth = 4096;
    const tree = (prefix:string) => Array.from({ length:depth }, (_, i) =>
      folder(prefix + i, "Folder " + i, i ? prefix + (i - 1) : null));
    const end = String(depth - 1);
    const a = { ...emptyDoc(), folders:tree("a").reverse() };
    const b = { ...emptyDoc(), folders:tree("b"),
      entries:[{ ...blankEntry("secondary", "b" + end), title:"Billing" }],
      collections:[{id:"c", name:"Billing", scope:"folder" as const, folderId:"b" + end, query:"", tag:"", untagged:false,
        updatedAt:"2026-01-01T00:00:00.000Z", rev:1, deviceId:"b", deletedAt:null}],
    };
    const combined = mergeDocs(b,a).doc;
    expect(combined.folders).toHaveLength(depth);
    expect(combined.entries[0]?.folderId).toBe("a" + end);
    expect(combined.collections?.[0]?.folderId).toBe("a" + end);
    expect(mergeDocs(a,b).doc).toEqual(combined);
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
