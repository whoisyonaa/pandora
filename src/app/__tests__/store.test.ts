// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { encryptVault } from "../../core/__tests__/legacyReference";
import { parseEnvelope, unlockEnvelope } from "../../core/crypto";
import { parseDoc } from "../../core/schema";
import { saveEntry } from "../../core/vault";
import { deviceId, setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { boot, flushSaves, lock, migrateLegacy, mutate, removeLegacyCopy, setPin, unlockWithPassword, unlockWithPin, useStore } from "../store";

const OLD_PASSWORD = "старый пароль 0.x";

async function legacyBlob() {
  const state = {
    version: 1,
    folders: [{ id: "work", name: "Работа", parentId: null, createdAt: "2026-06-01T10:00:00.000Z" }],
    entries: [
      { id: "a", title: "Почта", url: "mail.ru", username: "me", password: "p1", folderId: "work", tags: [], notes: "", createdAt: "2026-06-01T10:00:00.000Z", updatedAt: "2026-06-01T10:00:00.000Z", usedCount: 2 },
      { id: "b", title: "Банк", url: "", username: "me", password: "p2", folderId: null, tags: [], notes: "", createdAt: "2026-06-01T10:00:00.000Z", updatedAt: "2026-06-01T10:00:00.000Z", usedCount: 0 },
    ],
    settings: { lockAfterMinutes: 10, sync: {} },
  };
  return JSON.stringify(await encryptVault(state as never, OLD_PASSWORD));
}

describe("store: upgrade from 0.x and everyday flows", () => {
  beforeEach(() => {
    localStorage.clear();
    useStore.setState({ phase: "boot", session: null, hasLegacy: false, unlockStatus: null });
  });

  it("finds the old vault, migrates it with the same password and keeps the old copy", async () => {
    const { p, state } = memoryPlatform({ legacy: await legacyBlob() });
    setPlatform(p);
    await boot();
    expect(useStore.getState().phase).toBe("welcome");
    expect(useStore.getState().hasLegacy).toBe(true);

    await expect(migrateLegacy("не тот пароль")).rejects.toThrow();
    expect(state.vault).toBeNull();

    const stats = await migrateLegacy(OLD_PASSWORD);
    expect(stats.entries).toBe(2);
    const s = useStore.getState();
    expect(s.phase).toBe("unlocked");
    expect(s.session!.doc.entries.map((e) => e.password).sort()).toEqual(["p1", "p2"]);
    expect(s.session!.local.security.autoLockMinutes).toBe(10);
    const envelope = parseEnvelope(state.vault!);
    expect(Object.keys(envelope).sort()).toEqual([
      "format", "version", "kind", "deviceId", "updatedAt", "kdf", "keyId", "wrappedKey", "wrapAt", "payload",
    ].sort());
    expect(Object.keys(envelope.payload).sort()).toEqual(["ct", "iv"]);
    const verified = await unlockEnvelope(envelope, OLD_PASSWORD);
    expect(parseDoc((verified.payload as { doc: unknown }).doc)).toEqual(s.session!.doc);
    verified.key.destroy();
    expect(state.legacy).not.toBeNull(); // old copy stays until the user removes it

    // Next start: the new vault opens with the same master password.
    await lock();
    expect(useStore.getState().phase).toBe("locked");
    await expect(unlockWithPassword("не тот пароль")).rejects.toThrow();
    await unlockWithPassword(OLD_PASSWORD);
    expect(useStore.getState().session!.doc.entries).toHaveLength(2);

    await removeLegacyCopy(OLD_PASSWORD);
    expect(state.legacy).toBeNull();
  });

  it("preserves duplicate-looking accounts, all tags and exact Unicode secrets through migration and reopen", async () => {
    // The legacy writer used the typed bytes. The new client must also accept
    // the composed version of the same master without normalising entry data.
    const typed = "  Кілт · E\u0301té 2026 · 🧭  ";
    const decomposed = typed.normalize("NFD");
    const composed = typed.normalize("NFC");
    expect(decomposed).not.toBe(composed);
    const date = "2026-02-02T02:02:02.000Z";
    const roots = [{ id: "0x-root", name: "Все", parentId: null, createdAt: date },
      { id: "0x-project", name: "Жоба", parentId: "0x-root", createdAt: date }];
    const a = { id: "unicode", title: "Кітапхана", username: "  qa-é  ", url: "example.test", folderId: "0x-project",
      createdAt: date, updatedAt: date, notes: "  бірінші\r\nекінші\n  ", password: "  \t e\u0301🐉 ".repeat(320),
      tags: ["imported", "Ғылым", "Été"], usedCount: 17 };
    const b = { ...a, id: "unicode-old", password: "  spaced \n\n 😺  ", deletedAt: date };
    const old = JSON.stringify(await encryptVault({ version: 1, folders: roots, entries: [a, b], settings: {} }, decomposed));
    const { p, state } = memoryPlatform({ legacy: old });
    let requests = 0;
    p.http = async () => { requests++; throw new Error("Unexpected migration request"); };
    setPlatform(p);
    await boot();
    await expect(migrateLegacy(composed)).resolves.toEqual({ entries: 1, trashed: 1, folders: 1 });
    await lock();
    await expect(unlockWithPassword(composed.trim())).rejects.toThrow();
    await unlockWithPassword(decomposed);
    const { doc, local } = useStore.getState().session!;
    expect(doc.entries).toHaveLength(2);
    for (const { usedCount, ...source } of [a, b]) {
      expect(doc.entries.find(e => e.id === source.id)).toMatchObject(source);
      expect(doc.usage[source.id]?.count).toBe(usedCount);
    }
    expect(doc.folders).toMatchObject([{ id: "0x-project", name: "Жоба", parentId: null }]);
    expect(local.webdav).toBeNull();
    expect(state.legacy === old).toBe(true);
    expect(requests).toBe(0);
    await lock();
  });

  it("serializes saves so the file always ends with the latest state", async () => {
    const { p, state } = memoryPlatform({ legacy: await legacyBlob() });
    setPlatform(p);
    await boot();
    await migrateLegacy(OLD_PASSWORD);
    const id = useStore.getState().session!.doc.entries[0]!.id;
    for (let i = 0; i < 12; i++) {
      mutate((doc) => saveEntry(doc, { ...doc.entries.find((e) => e.id === id)!, title: `v${i}` }, deviceId()));
    }
    await flushSaves();
    await flushSaves();
    await lock();
    await unlockWithPassword(OLD_PASSWORD);
    expect(useStore.getState().session!.doc.entries.find((e) => e.id === id)!.title).toBe("v11");
    expect(state.writes.length).toBeLessThan(12); // coalesced, not one KDF+write per keystroke
  });

  it("quick unlock with PIN restores the session without the master password", async () => {
    const { p, state } = memoryPlatform({ legacy: await legacyBlob() });
    setPlatform(p);
    await boot();
    await migrateLegacy(OLD_PASSWORD);
    await setPin("482913");
    expect(state.pin!.key).not.toContain(OLD_PASSWORD);
    await lock();
    expect(await unlockWithPin("000000")).toBe(4);
    await unlockWithPin("482913");
    expect(useStore.getState().phase).toBe("unlocked");
    expect(useStore.getState().session!.doc.entries).toHaveLength(2);
  });
});
