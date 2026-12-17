import { describe, expect, it } from "vitest";
import { LegacyPasswordError, convertLegacyState, extractLegacyEncrypted, importLegacyText } from "../legacy";
import { parseDoc } from "../schema";
import { encryptVault } from "./legacyReference";

// A VaultState exactly as Pandora 0.2.0 wrote it.
const legacyState = {
  version: 1,
  folders: [
    { id: "root", name: "Все", parentId: null, createdAt: "2026-06-01T10:00:00.000Z" },
    { id: "work", name: "Работа", parentId: "root", createdAt: "2026-06-02T10:00:00.000Z" },
    { id: "loop-a", name: "A", parentId: "loop-b", createdAt: "2026-06-02T10:00:00.000Z" },
    { id: "loop-b", name: "B", parentId: "loop-a", createdAt: "2026-06-02T10:00:00.000Z" },
  ],
  entries: [
    { id: "e1", title: "GitHub", url: "github.com", username: "yona", password: "s3cr3t-Пароль", icon: "https://www.google.com/s2/favicons?domain=github.com", folderId: "work", tags: ["imported"], notes: "многострочная\nзаметка", createdAt: "2026-06-03T10:00:00.000Z", updatedAt: "2026-06-04T10:00:00.000Z", usedCount: 7 },
    { id: "e2", title: "", url: "", username: "old", password: "x", folderId: "root", tags: [], notes: "", createdAt: "bad-date", updatedAt: "2026-06-04T10:00:00.000Z", deletedAt: "2026-06-05T10:00:00.000Z", usedCount: 0 },
    { id: "e3", title: "Demo", url: "", username: "", password: "change-me-after-unlock", folderId: "gone", tags: [], notes: "", createdAt: "2026-06-03T10:00:00.000Z", updatedAt: "2026-06-03T10:00:00.000Z", usedCount: 0 },
  ],
  settings: {
    lockAfterMinutes: 15,
    sync: { googleDriveEnabled: false, lastSyncAt: "2026-06-05T10:00:00.000Z", webdav: { provider: "koofr", url: "https://app.koofr.net/dav/Koofr", username: "me@mail.ru", password: "app-pass", filePath: "pandora-vault.pandora" } },
  },
};

describe("Pandora 0.x migration", () => {
  it("decrypts a localStorage vault written by 0.2.0 and converts every entry", async () => {
    const encrypted = await encryptVault(legacyState, "мой старый пароль");
    const text = JSON.stringify(encrypted);
    const result = await importLegacyText(text, "мой старый пароль", "dev-1");
    const doc = parseDoc(result.doc); // must satisfy the strict v2 schema
    expect(doc.entries).toHaveLength(3);
    const gh = doc.entries.find((e) => e.id === "e1")!;
    expect(gh.password).toBe("s3cr3t-Пароль");
    expect(gh.folderId).toBe("work");
    expect(gh.icon).toBeNull(); // remote favicon URLs are dropped
    expect(gh.tags).toEqual(["imported"]); // provenance is preserved, including the former CSV marker
    expect(gh.notes).toContain("\n");
    expect(doc.usage.e1?.count).toBe(7);
    const trashed = doc.entries.find((e) => e.id === "e2")!;
    expect(trashed.deletedAt).not.toBeNull();
    expect(trashed.folderId).toBeNull(); // root folder becomes "no folder"
    expect(trashed.username).toBe("old"); // never promote the username to a locked-preview title
    expect(trashed.title).toBe("Без названия");
    // 0.x silently deleted entries with this password; v2 keeps them.
    expect(doc.entries.find((e) => e.id === "e3")!.folderId).toBeNull();
    expect(doc.folders.map((f) => f.id).sort()).toEqual(["loop-a", "loop-b", "work"]);
    expect(doc.folders.some((f) => f.parentId === "root")).toBe(false);
    expect(result.stats).toEqual({ entries: 2, trashed: 1, folders: 3 });
    expect(result.webdav?.origin).toBe("https://app.koofr.net");
    expect(result.webdav?.remotePath).toBe("pandora-vault.v2.pdv");
    expect(result.webdav?.legacyRemotePath).toBe("pandora-vault.pandora");
    expect(result.webdav).not.toHaveProperty("password");
    expect(result.webdav).not.toHaveProperty("username");
    expect(result.autoLockMinutes).toBe(15);
  });

  it("keeps only the old HTTPS origin and file name, with no login, folder or access arguments", () => {
    const wd = { url: "https://dav.example:8443/private/account?sid=fixture#hint", username: "not-kept",
      password: "not-kept-either", filePath: "private/directory/Family.pandora" };
    const hint = (webdav: object) => convertLegacyState({ entries: [], settings: { sync: { webdav } } }, "qa").webdav;
    expect(hint(wd)).toEqual({ origin: "https://dav.example:8443",
      legacyRemotePath: "Family.pandora", remotePath: "Family.v2.pdv" });
    expect(hint({ ...wd, url: "http://old.example" })).toBeNull();
    expect(hint({ ...wd, filePath: "https://other.test/name?code=example" })).toBeNull();
  });

  it("reads 0.x sync payloads and rejects a wrong password", async () => {
    const encryptedVault = await encryptVault(legacyState, "pw12345678");
    const sync = JSON.stringify({ format: "pandora-sync-vault", version: 1, deviceId: "x", exportedAt: "2026-06-05T10:00:00.000Z", entryCount: 3, folderCount: 4, encryptedVault });
    expect(extractLegacyEncrypted(sync)).not.toBeNull();
    await expect(importLegacyText(sync, "pw12345678", "d")).resolves.toBeTruthy();
    await expect(importLegacyText(sync, "nope", "d")).rejects.toBeInstanceOf(LegacyPasswordError);
  });

  it("rejects readable but incomplete old containers instead of creating an empty or altered vault", async () => {
    const pw = "Synthetic migration fixture";
    for (const missing of [{ version: 1, folders: [] }, { version: 1, entries: [{ password: 123 }] }]) {
      const file = JSON.stringify(await encryptVault(missing, pw));
      await expect(importLegacyText(file, pw, "pc")).rejects.toThrow("Исходная копия сохранена");
    }
  });

  it("stops before migration instead of silently discarding unreadable tags or folder metadata", async () => {
    const password = "Isolated migration check";
    for (const input of [
      { entries: [{ title: "Example", password: "dummy", tags: ["label", 42] }] },
      { entries: [{ title: "Example", password: "dummy" }], folders: [{ id: "folder", name: { text: "Label" } }] },
    ]) {
      const file = JSON.stringify(await encryptVault({ version: 1, ...input }, password));
      await expect(importLegacyText(file, password, "test")).rejects.toThrow("Исходная копия сохранена");
    }
  });

  it("derives only safe titles without changing old values or combining duplicate entry IDs", () => {
    const rows = [
      { id: "same", username: "  first@qa.test  ", password: "  demo1 " },
      { id: "same", url: "https://team.example.test/private?code=qa", password: "  demo2 " },
      { url: "https://user:qa@example.test/path", password: "  demo3 " },
      { title: "  Explicit  ", type: "note", notes: "  test  " },
    ];
    const { doc } = convertLegacyState({ entries: rows }, "qa");
    expect(doc.entries.map(e => e.title)).toEqual(["Без названия", "team.example.test", "Без названия", "  Explicit  "]);
    expect(new Set(doc.entries.map(e => e.id)).size).toBe(rows.length);
    expect(doc.entries[0]).toMatchObject({ username: rows[0]!.username, password: rows[0]!.password });
    expect(doc.entries[2]).toMatchObject({ url: rows[2]!.url, password: rows[2]!.password });
  });

  it("does not guess between conflicting 0.x folders; repeated identical metadata is harmless", async () => {
    const password = "Isolated folder QA";
    const folder = { id: "same", name: "Work", parentId: null };
    const entries = [{ title: "Example", password: "  dummy  ", folderId: "same" }];
    const file = async (other: typeof folder) => JSON.stringify(await encryptVault({ version: 1, entries, folders: [folder, other] }, password));
    await expect(importLegacyText(await file({ ...folder, name: "Lab" }), password, "qa")).rejects.toThrow("Исходная копия сохранена");
    await expect(importLegacyText(await file({ ...folder, name: "Все" }), password, "qa")).rejects.toThrow("Исходная копия сохранена");
    const prior = await importLegacyText(await file({ ...folder }), password, "qa");
    expect(prior.doc.folders).toHaveLength(1);
    expect(prior.doc.entries[0]).toMatchObject({ folderId: "same", password: "  dummy  " });
  });

  it("never loses entries with missing fields", () => {
    const result = convertLegacyState({ entries: [{}, { id: 5 }, null], folders: "bad" }, "d");
    expect(result.doc.entries).toHaveLength(2);
    expect(() => parseDoc(result.doc)).not.toThrow();
  });
});
