import { describe, expect, it, vi } from "vitest";
import { applyCsv, parseCsv, previewCsv, previewCsvInSlices, selectedCsv, exportCsv } from "../csv";
import { appendCodes, compareArchive, markCodeUsed, restoreCopies, ruleFor, saveCollection, saveRule } from "../features";
import { DEFAULT_PASSWORD, generatePassword } from "../generator";
import { exactHost, faviconHost, loadFavicon, openableUrl } from "../icon";
import { activePins, withPin } from "../collectionPins";
import { mergeDocs } from "../merge";
import { parseDoc } from "../schema";
import { filterEntries } from "../search";
import { blankEntry, defaultLocal, emptyDoc, purgeEntries, saveEntry, trashEntry } from "../vault";

describe("Cooperative CSV preview", () => {
  it("keeps the UI event loop available and preserves exact row classification", async () => {
    const doc = emptyDoc();
    const lines = Array.from({length:4096}, (_, i) => "Title " + i + ",user" + i + ',"  value ' + i + '  ","line 1\r\nline 2"');
    const data = ["name,username,password,notes", ...lines, lines[1], "bad,row", "Title 2,user2,changed,other"].join("\r\n");
    let ticks = 0;
    const timer = setInterval(() => { ticks++; }, 1);
    try {
      const start = performance.now();
      const original = previewCsv(doc, data, "qa");
      const syncTime = Math.round(performance.now() - start);
      expect(ticks).toBe(0);
      const controls = new AbortController();
      const progress: number[] = [];
      const next = performance.now();
      const result = await previewCsvInSlices({signal:controls.signal, onProgress: event => {
        expect(Object.keys(event).sort()).toEqual(["checked","rows","total"]);
        progress.push(event.rows);
      }}, doc, data, "qa");
      console.info("SCALE csvRows=" + result.rows.length + " synchronousMs=" + syncTime + " slicedMs=" +
        Math.round(performance.now() - next) + " parentTicks=" + ticks);
      expect(ticks).toBeGreaterThan(0);
      expect(progress[0]).toBe(0);
      expect(progress.at(-1)).toBeGreaterThan(0);
      expect(progress).toEqual([...progress].sort((a,b) => a - b));
      expect(result.rows.map(r => [r.line,r.status,r.reason])).toEqual(original.rows.map(r => [r.line,r.status,r.reason]));
      expect(result.rows.slice(-3).map(r => r.status)).toEqual(["duplicate","invalid","review"]);
      expect(result.rows[4095]?.entry).toMatchObject({password:"  value 4095  ", notes:"line 1\r\nline 2"});
      expect(selectedCsv(result).size).toBe(4096);
    } finally { clearInterval(timer); }
  });

  it("drops all partial choices as soon as the file selection changes", async () => {
    const control = new AbortController();
    const read = previewCsvInSlices({signal:control.signal}, emptyDoc(), "name,username\nsynthetic,qa", "qa");
    control.abort();
    await expect(read).rejects.toMatchObject({name:"AbortError"});
  });

  it("can stop during comparison with stored rows, before any imported choice is available", async () => {
    const control = new AbortController();
    const doc = emptyDoc();
    doc.entries = Array.from({length:4000}, (_, i) => ({ ...blankEntry("qa"), title:"Title " + i }));
    const progress = vi.fn((event:{checked:number;rows:number}) => {
      if (event.checked > 0) control.abort();
    });
    const read = previewCsvInSlices({ signal:control.signal, onProgress:progress }, doc, "name,username\nsynthetic,qa", "qa");
    await expect(read).rejects.toMatchObject({name:"AbortError"});
    expect(progress.mock.calls.every(([event]) => event.rows === 0)).toBe(true);
    expect(doc.entries).toHaveLength(4000);
  });

  it("accepts the same manual mapping, physical source positions and headerless settings", async () => {
    const controls = new AbortController();
    const text = '\uFEFF\r\nsep=;\r\nLogin;"  synthetic\r\nvalue  ";Title\r\nNext;second;New';
    const preview = await previewCsvInSlices({ signal:controls.signal }, emptyDoc(), text, "qa",
      { username:0, password:1, title:2 }, false, "semicolon");
    expect(preview.rows.map(r => r.line)).toEqual([3,5]);
    expect(preview.rows[0]?.entry).toMatchObject({username:"Login", password:"  synthetic\r\nvalue  ", title:"Title"});
    expect(preview.headers).toEqual(["","",""]);
  });
});

describe("CSV preview and exact import", () => {
  it.each([[";", "\r\n"], ["\t", "\n"], [",", "\r"]] as const)(
    "understands a spreadsheet separator line and counts original physical lines (%s)", (sep, nl) => {
      const secret = '  X,;\t"one"' + nl + 'second  ';
      const csv = ["\uFEFF", "SeP=" + sep, ["name","username","password","note"].join(sep),
        ["Mail", " member ", '"' + secret.replaceAll('"', '""') + '"', '""'].join(sep),
        ["Other", "two", "trailing", ""].join(sep)].join(nl);
      const preview = previewCsv(emptyDoc(), csv, "a");
      expect(preview.rows.map(row => [row.line, row.status])).toEqual([[4, "new"], [6, "new"]]);
      expect(preview.rows[0]?.entry).toMatchObject({ password:secret, username:" member ", notes:"" });
      expect(applyCsv(emptyDoc(), preview, selectedCsv(preview), "a").doc.entries).toHaveLength(2);
    });

  it("does not infer comma from a leading blank line; keeps quoted and headerless fields exact with an explicit delimiter", () => {
    expect(parseCsv("\r\n \t\r\nname;password\r\nA;B")).toEqual([["name","password"], ["A","B"]]);
    const text = "Alpha;  user ;a,,,b,,c\nBeta;other;second";
    const rows = previewCsv(emptyDoc(), text, "a", {title:0, username:1, password:2}, false, "semicolon").rows;
    expect(rows[0]?.entry).toMatchObject({title:"Alpha", username:"  user ", password:"a,,,b,,c"});
    expect(rows[1]?.entry?.password).toBe("second");
    expect(parseCsv('"sep=;"\n"ordinary;cell"')).toEqual([["sep=;"],["ordinary;cell"]]);
  });

  it("handles escaped quotes, trailing blanks, mixed newlines and an invalid row without leaking values", () => {
    const preview = previewCsv(emptyDoc(), ['title;password;note', 'A;"""";""', 'B;"bad"after;secret',
      'C;"  abc\n\r\nd"" ";""', 'D;;"last"'].join("\r"), "a");
    expect(preview.rows.map(row => [row.line, row.status])).toEqual([[2,"new"],[3,"invalid"],[4,"new"],[7,"new"]]);
    expect(preview.rows.map(row => row.entry?.password)).toEqual(['"', undefined, '  abc\n\r\nd" ', ""]);
    expect(JSON.stringify(preview.rows[1])).not.toMatch(/bad|after|secret/);
  });

  it("round-trips many combinations of exact punctuation and multiline values across all separators", () => {
    const alphabet = ["", " ", "\r", "\n", "\r\n", "Ё", '"', '""', "\\", "\t", ",", ";", "🌱"];
    const rows = alphabet.flatMap(a => alphabet.flatMap(b => alphabet.map(c => ["QA", a + b + c, "", c + a + b])));
    const quote = (v:string) => '"' + v.replaceAll('"','""') + '"';
    for (const sep of [",", ";", "\t"]) {
      const all = [["title", "username", "note", "password"], ...rows];
      const csv = all.map(row => row.map(quote).join(sep)).join("\r\n") + "\r\n";
      expect(parseCsv(csv)).toEqual(all);
    }
  });

  it("does not use a private login, query or URL credential as a generated title", () => {
    const csv = [
      "name,url,username,password,note",
      ",,account@qa.test,fake,",
      ",https://a:b@qa.test/private,member,fake,",
      ",https://www.example.test/private?token=fake#demo,other,fake,",
      ",,,,Synthetic note",
    ].join("\r\n");
    const read = previewCsv(emptyDoc(), csv, "qa");
    expect(read.rows.map(r => r.entry?.title)).toEqual(["Без названия", "Без названия", "example.test", "Заметка"]);
    const restored = applyCsv(emptyDoc(), read, selectedCsv(read), "qa").doc;
    expect(restored.entries[1]).toMatchObject({ username: "member", url: "https://a:b@qa.test/private" });
    const added = saveEntry(emptyDoc(), { ...blankEntry("qa"), username: "  private-user  " }, "qa");
    expect(added.entries[0]).toMatchObject({ title: "Без названия", username: "  private-user  " });
  });

  it("preserves spaces, multiline notes, distinct notes and offers both matching logins", () => {
    const csv = 'name,url,username,password,note\r\nMail,mail.example, user ,"  p,  ","line 1\r\nline 2"\r\nMail,mail.example, user ,other,\r\nMemo,,,,one\r\nMemo,,,,two\r\n';
    const preview = previewCsv(emptyDoc(), csv, "a");
    expect(preview.rows.map((r) => [r.line, r.status])).toEqual([[2,"new"],[4,"review"],[5,"new"],[6,"new"]]);
    const selected = selectedCsv(preview);
    expect(selected.size).toBe(3);
    selected.add(4);
    const result = applyCsv(emptyDoc(), preview, selected, "a");
    expect(result.added).toBe(4);
    expect(result.doc.entries[0]).toMatchObject({ password: "  p,  ", username: " user ", notes: "line 1\r\nline 2" });
    expect(result.doc.entries.slice(2).map((e) => e.notes)).toEqual(["one","two"]);
  });

  it("lets the user disambiguate columns and flags invalid records rather than truncating", () => {
    const csv = "title;email;login;password\nAlpha;user@demo;alt;pass\nBeta;u;login;" + "p".repeat(10001) + "\nToo;few\nBad;a;b;\"unfinished";
    const unresolved = previewCsv(emptyDoc(), csv, "a");
    expect(unresolved.ambiguous).toEqual(["username"]);
    expect(() => applyCsv(emptyDoc(), unresolved, new Set([2]), "a")).toThrow();
    const chosen = previewCsv(emptyDoc(), csv, "a", { username: 2 });
    expect(chosen.rows.map((r) => r.status)).toEqual(["new","invalid","invalid","invalid"]);
    expect(chosen.rows[1]?.reason).toContain("10000");
    const result = applyCsv(emptyDoc(), chosen, selectedCsv(chosen), "a");
    expect(result.doc.entries.map((e) => e.username)).toEqual(["alt"]);
    expect(() => parseCsv(csv)).toThrow(/кавычки/);
  });

  it("identifies the differing columns without showing account secrets, including folder-only changes", () => {
    const input = "name,url,username,password,note,folder\nMail,mail.example,login-x,first-hidden,memo-hidden,Work";
    const initial = previewCsv(emptyDoc(), input, "pc");
    const doc = applyCsv(emptyDoc(), initial, selectedCsv(initial), "pc").doc;
    const changed = input + "\nMail,mail.example,login-x,second-hidden,different-hidden,work\nMail,mail.example,login-x,first-hidden,memo-hidden,Home";
    const preview = previewCsv(doc, changed, "pc");
    expect(preview.rows.map((r) => r.status)).toEqual(["duplicate", "review", "review"]);
    expect(preview.rows[1]?.reason).toMatch(/пароль.*заметка/);
    expect(preview.rows[2]?.reason).toMatch(/папка/);
    expect(preview.rows.map(({ reason }) => reason).join(" ")).not.toMatch(/hidden|login-x/);
    expect(selectedCsv(preview).size).toBe(0);
    const applied = applyCsv(doc, preview, new Set([3, 4]), "pc");
    expect(applied.doc.folders).toHaveLength(2);
    expect(applied.doc.entries.map((e) => e.password)).toEqual(["second-hidden", "first-hidden", "first-hidden"]);
  });

  it("never guesses a destination among duplicated CSV folder paths; explicit import is unfiled", () => {
    const folder = { id:"a",name:"Work",parentId:null,createdAt:"2026-02-01",updatedAt:"2026-02-01",rev:1,deviceId:"qa" };
    const doc = {...emptyDoc(), folders:[folder,{...folder,id:"b"}]};
    const csv = "name,username,password,folder\nItem,qa,unused,Work/Studio";
    const preview = previewCsv(doc,csv,"qa");
    expect(preview.rows[0]).toMatchObject({status:"review",folders:[]});
    expect(preview.rows[0]?.reason).toMatch(/несколько папок.*без папки/i);
    expect(selectedCsv(preview).size).toBe(0);
    const chosen = applyCsv(doc,preview,new Set([2]),"qa");
    expect(chosen.doc.folders).toEqual(doc.folders);
    expect(chosen.doc.entries[0]?.folderId).toBeNull();
    const old = previewCsv({...doc,folders:[folder]},csv,"qa");
    expect(() => applyCsv(doc,old,new Set([2]),"qa")).toThrow(/папк/i);
  });

  it("recognises Firefox metadata without displaying arbitrary headers and reports unassigned non-empty columns", () => {
    const csv = "url,username,password,httpRealm,formActionOrigin,secret-header\nlocal.test,a,b,,origin,other";
    const preview = previewCsv(emptyDoc(), csv, "pc");
    expect(preview.source).toBe("Firefox");
    expect(preview.headers).not.toContain("secret-header");
    expect(preview.unmapped).toEqual([5, 6]);
    const changed = previewCsv(emptyDoc(), csv, "pc", { notes: 5 });
    expect(changed.unmapped).toEqual([5]);
    expect(changed.rows[0]?.entry?.notes).toBe("other");
  });

  it("asks before importing credentials into a note or another unsupported kind", () => {
    const csv = "name,type,username,password,note\nMemo,note,user,private,details\nOther,custom,,,details\nActual,secure note,,,details";
    const preview = previewCsv(emptyDoc(), csv, "pc");
    expect(preview.rows.map((r) => r.status)).toEqual(["review", "review", "new"]);
    expect(preview.rows[0]?.entry?.type).toBe("login");
    expect(preview.rows[0]?.reason).not.toMatch(/user|private|details/);
    expect([...selectedCsv(preview)]).toEqual([4]);
  });

  it("never removes the protective spreadsheet prefix on re-import", () => {
    const input = saveEntry(emptyDoc(), { ...blankEntry("x"), password: "  =1+1", username: "@test" }, "x");
    const exported = exportCsv(input, () => "");
    const row = parseCsv(exported)[1]!;
    expect(row[2]).toBe("'@test");
    expect(row[3]).toBe("'  =1+1");
  });
});

describe("site parsing and privacy", () => {
  it("normalizes bare names without revealing paths, accounts, notes or query strings to the loader", async () => {
    const fetchIcon = vi.fn(async (_host: string) => "data:image/png;base64,AA==");
    expect(openableUrl("microsoft.com")).toBe("https://microsoft.com/");
    expect(openableUrl("foo.example:8443/path")).toBe("https://foo.example:8443/path");
    expect(exactHost("HTTPS://MiCroSoft.com/account/path")).toBe("microsoft.com");
    expect(faviconHost("microsoft.com")).toBe("microsoft.com");
    expect(await loadFavicon("microsoft.com/private?x=token#hidden", fetchIcon)).toBeTruthy();
    expect(fetchIcon).toHaveBeenCalledExactlyOnceWith("microsoft.com");
    for (const value of ["127.0.0.1", "https://[::1]", "printer.local", "host.lan", "https://user:pass@site.com", "https://office.localhost", "file:///test", ""]) {
      expect(await loadFavicon(value, fetchIcon)).toBeNull();
    }
    expect(fetchIcon).toHaveBeenCalledTimes(1);
    const redirected = vi.fn(async (name:string) => name === "www.microsoft.com" ? "data:image/png;base64,AA==" : null);
    expect(await loadFavicon("microsoft.com/private", redirected)).toBeTruthy();
    expect(redirected.mock.calls).toEqual([["microsoft.com"],["www.microsoft.com"]]);
    expect(await loadFavicon("microsoft.com", async () => "data:image/svg+xml;base64,AA==")).toBeNull();
    expect(await loadFavicon("microsoft.com", async () => { throw new Error("offline"); })).toBeNull();
  });
});

describe("encrypted vault tools", () => {
  it("keeps device pins independent of the shared filter and leaves one free active slot", () => {
    const rows = Array.from({length:7}, (_,i) => ({
      id:"shortcut-" + i, name:"Title " + i, scope:"all" as const, folderId:null, tag:"", untagged:false, query:"",
      updatedAt:new Date().toISOString(), deviceId:"qa", rev:1, deletedAt:null,
    }));
    const doc = { ...emptyDoc(), collections:rows };
    const blank = defaultLocal();
    let local = blank;
    for (const c of rows.slice(0,5)) local = withPin(local, doc, c.id, true);
    const order = rows.slice(0,5).reverse().map(c => c.id);
    expect(local.collectionPins).toEqual(order);
    expect(activePins(local.collectionPins, doc.collections)).toEqual(order);
    expect(withPin(local, doc, rows[0]!.id, true)).toBe(local);
    expect(() => withPin(local, doc, rows[5]!.id, true)).toThrow(/открепите/);
    expect(() => withPin(local, doc, "missing", true)).toThrow(/удалена/);
    expect(blank.collectionPins).toBeUndefined();
    const deleted = { ...doc, collections:doc.collections.map((c,i) => i ? c : { ...c, deletedAt:c.updatedAt }) };
    expect(activePins(local.collectionPins, deleted.collections)).toEqual(order.slice(0,-1));
    expect(withPin(local, deleted, rows[5]!.id, true).collectionPins).toEqual([rows[5]!.id,...order.slice(0,-1)]);
    expect(JSON.stringify(doc)).not.toContain("collectionPins");
  });

  const codes = appendCodes([], "first\nsecond");
  const entry = { ...blankEntry("x"), title: "Bookcase", password: "synthetic", backupCodes: codes };
  const source = saveEntry(emptyDoc(), entry, "x");
  it("keeps one-time use monotonic in both merge directions and restores selected entries as new identities", () => {
    const used = markCodeUsed(source, entry.id, codes[0]!.id, "x");
    expect(() => markCodeUsed(used, entry.id, codes[0]!.id, "x")).toThrow();
    const other = markCodeUsed(source, entry.id, codes[1]!.id, "y");
    for (const merged of [mergeDocs(used, other), mergeDocs(other, used)]) {
      expect(merged.doc.entries[0]!.backupCodes?.every((c) => c.usedAt)).toBe(true);
    }
    const current = purgeEntries(used, [entry.id]);
    expect(compareArchive(current, source)[0]?.state).toBe("Удалена");
    const next = restoreCopies(current, source, new Set([entry.id]), "x");
    expect(next.entries[0]?.id).not.toBe(entry.id);
    expect(next.tombstones).toEqual(current.tombstones);
    expect(current.entries).toHaveLength(0);
    const fromOlder = restoreCopies(used, source, new Set([entry.id]), "x");
    expect(fromOlder.entries[0]?.backupCodes?.[0]?.usedAt).toBeTruthy();
    expect(fromOlder.entries[1]).toEqual(used.entries[0]);
  });

  it("never reactivates the same code in copies, a later restore after purge, or a second offline device", () => {
    const copy = restoreCopies(source, source, new Set([entry.id]), "pc");
    const copiedEntry = copy.entries[0]!;
    const first = codes[0]!;
    const changed = markCodeUsed(copy, copiedEntry.id, first.id, "pc");
    expect(changed.entries.every((e) => e.backupCodes?.[0]?.usedAt)).toBe(true);
    const purged = purgeEntries(changed, [entry.id, copiedEntry.id]);
    expect(purged.entries).toHaveLength(0);
    expect(purged.usedCodes).toEqual([{ id: first.id, at: changed.entries[0]!.backupCodes![0]!.usedAt }]);
    expect(JSON.stringify(purged.usedCodes)).not.toContain(first.value);
    const restored = restoreCopies(purged, source, new Set([entry.id]), "pc");
    expect(restored.entries[0]?.backupCodes?.[0]?.usedAt).toBeTruthy();
    expect(restored.entries[0]?.backupCodes?.[1]?.usedAt).toBeNull();
    const offline = restoreCopies(emptyDoc(), source, new Set([entry.id]), "phone");
    for (const merged of [mergeDocs(purged, offline), mergeDocs(offline, purged)]) {
      expect(merged.doc.entries[0]?.backupCodes?.[0]?.usedAt).toBeTruthy();
      expect(merged.doc.entries[0]?.backupCodes?.[1]?.usedAt).toBeNull();
    }
    const independent = saveEntry(offline, {...blankEntry("phone"),title:"Other", backupCodes:appendCodes([], first.value)}, "phone");
    const merged = mergeDocs(purged, independent).doc;
    expect(merged.entries.find((e) => e.title === "Other")?.backupCodes?.[0]?.usedAt).toBeNull();
  });

  it("uses the encrypted usage ledger when restoring linked codes without importing other accounts' marks", () => {
    const at = "2026-11-30T21:51:15.000Z";
    const archive = { ...source, usedCodes: [{ id: codes[0]!.id, at }, { id: "other-account", at }] };
    expect(parseDoc(archive).entries[0]?.backupCodes?.[0]?.usedAt).toBe(at);
    const restored = restoreCopies(source, archive, new Set([entry.id]), "pc");
    expect(restored.entries.every((e) => e.backupCodes?.[0]?.usedAt === at)).toBe(true);
    expect(restored.entries.every((e) => e.backupCodes?.[1]?.usedAt === null)).toBe(true);
    expect(restored.usedCodes).toEqual([{ id: codes[0]!.id, at }]);
    expect(source.entries[0]!.backupCodes![0]?.usedAt).toBeNull();
    expect(() => markCodeUsed(restored, entry.id, codes[0]!.id, "pc")).toThrow(/использован/);
  });

  it("retains both random IDs for one code added independently to the same account, even after purge", () => {
    const red = { ...entry, backupCodes: [{ id: "red", value: "same-code", usedAt: null, order: 0 }] };
    const blue = { ...entry, backupCodes: [{ id: "blue", value: "same-code", usedAt: null, order: 1 }] };
    const first = { ...source, entries: [red] }, second = { ...source, entries: [blue] };
    const together = mergeDocs(first, second).doc;
    expect(together).toEqual(mergeDocs(second, first).doc);
    expect(together.entries[0]?.backupCodes).toHaveLength(1);
    const changed = markCodeUsed(together, entry.id, together.entries[0]!.backupCodes![0]!.id, "pc");
    const removed = purgeEntries(changed, [entry.id]);
    expect(JSON.stringify(removed)).not.toContain("same-code");
    expect(removed.usedCodes?.map((marker) => marker.id)).toEqual(["blue", "red"]);
    for (const archive of [first, second]) {
      const revived = restoreCopies(removed, archive, new Set([entry.id]), "pc");
      expect(revived.entries[0]?.backupCodes?.[0]?.usedAt).toBeTruthy();
    }
  });

  it("does not merge different code values under a single stable ID", () => {
    const copy = { ...entry, id: "copy", backupCodes: [{ ...codes[0]!, value: "different" }] };
    expect(() => parseDoc({ ...source, entries: [entry, copy] })).toThrow(/код/i);
    expect(() => restoreCopies(source, { ...source, entries: [copy] }, new Set(["copy"]), "pc")).toThrow(/код/i);
  });

  it("does not flag technical metadata alone as a user-visible difference in a backup", () => {
    const archived = { ...source, entries: [{ ...source.entries[0]!, rev: 913, deviceId: "second" }] };
    expect(compareArchive(source, archived)[0]).toMatchObject({ state: "Без изменений", changes: [] });
  });

  it("persists exact-host generator settings, not generated secrets", () => {
    const options = { ...DEFAULT_PASSWORD, length: 24, allowedSymbols: "^!" };
    const ruled = saveRule(source, "login.example.org/ab", options, "x");
    expect(ruleFor(ruled, "https://login.example.org/next")).toEqual(options);
    expect(ruleFor(ruled, "other.example.org")).toBeUndefined();
    const result = generatePassword(options);
    expect(result).toMatch(/^[a-zA-Z0-9!^]{24}$/);
    expect(result).toMatch(/[!^]/);
    expect(JSON.stringify(ruled.generatorRules)).not.toContain(result);
    expect(ruleFor(saveRule(ruled, "login.example.org", null, "x"), "login.example.org")).toBeUndefined();
  });

  it("updates saved filters as accounts move in and out of their criteria", () => {
    const filtered = saveCollection(source, { name: "Books to label", query: "Book", scope: "login", folderId: null, tag: "", untagged: true }, "x");
    const filter = { kind: "smart" as const, id: filtered.collections![0]!.id };
    expect(filterEntries(filtered, filter, "", "updated")).toHaveLength(1);
    const labelled = saveEntry(filtered, { ...filtered.entries[0]!, tags: ["home"] }, "x");
    expect(filterEntries(labelled, filter, "", "updated")).toHaveLength(0);
    expect(filterEntries(trashEntry(filtered, entry.id, "x"), filter, "", "updated")).toHaveLength(0);
  });
});
