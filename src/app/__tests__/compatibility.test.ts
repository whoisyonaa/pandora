// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { openVerified, parseEnvelope } from "../../core/crypto";
import type { VaultDoc } from "../../core/types";
import { saveEntry } from "../../core/vault";
import { setPlatform } from "../../platform";
import { oldArchive, previousEntryPassword, previousMaster } from "../../test/compatibility";
import { memoryPlatform } from "../../test/memoryPlatform";
import {
  boot, changeMasterPassword, commitDoc, lock, migrateLegacy, previewArchive, restoreArchive,
  setPin, unlockWithPassword, unlockWithPin, useStore,
} from "../store";

const current = () => useStore.getState().session!;
const original = (doc: VaultDoc) => doc.entries.find(e => e.id === "qa-v1-main")!;

function checkPrevious(doc: VaultDoc, favorite = true) {
  expect(doc.entries).toHaveLength(3);
  expect(original(doc)).toMatchObject({
    title: "Orion 1.0 QA", type: "login", folderId: "leaf-1", favorite,
    username: "  member+demo@example.test  ", password: previousEntryPassword,
    notes: "Первая строка\n  вторая строка  ", tags: ["work", "архив"],
    passwordHistory: [{ password: "  old-v1-sample  " }],
  });
  expect(doc.entries.find(e => e.type === "note")?.title).toBe("Memo 1.0 QA");
  expect(doc.entries.find(e => e.deletedAt)?.title).toBe("Bin 1.0 QA");
  expect(doc.folders.find(f => f.id === "leaf-1")?.parentId).toBe("parent-1");
  expect(doc.tombstones).toMatchObject([{ kind: "entry", id: "qa-removed" }]);
  expect(doc.usage["qa-v1-main"]?.count).toBe(7);
}

afterEach(async () => { if (useStore.getState().session) await lock(); });

describe("fixed encrypted snapshots emitted by the original 1980b96 writers", () => {
  it("opens a 1.0 profile without rewriting; binds on the first edit and survives PIN and password renewal", async () => {
    const { p, state } = memoryPlatform();
    state.vault = oldArchive("local");
    setPlatform(p);
    await boot();
    await unlockWithPassword(previousMaster.normalize("NFD"));
    checkPrevious(current().doc);
    expect(state.writes).toHaveLength(0);
    expect((await openVerified(parseEnvelope(state.vault), current().key)).bound).toBe(false);
    await setPin("4217");
    await commitDoc(doc => saveEntry(doc, { ...original(doc), favorite: false }, "fixture-test"));
    expect((await openVerified(parseEnvelope(state.vault), current().key)).bound).toBe(true);
    await lock();
    await boot();
    await unlockWithPin("4217");
    checkPrevious(current().doc, false);
    const next = "Only synthetic • E2E 96-fern";
    await changeMasterPassword(previousMaster, next);
    await lock();
    await boot();
    expect(useStore.getState().unlockStatus?.pin).not.toBe(true);
    await expect(unlockWithPassword(previousMaster)).rejects.toThrow();
    await unlockWithPassword(next);
    checkPrevious(current().doc, false);
  });

  it.each(["local", "sync"] as const)("previews then explicitly restores a 1.0 %s copy on a new device", async kind => {
    const { p, state } = memoryPlatform();
    setPlatform(p);
    await boot();
    const copy = oldArchive(kind);
    checkPrevious(await previewArchive(copy, previousMaster));
    expect(state.vault).toBeNull();
    expect(state.writes).toHaveLength(0);
    await restoreArchive(copy, previousMaster);
    expect(parseEnvelope(state.vault!).keyId).not.toBe(parseEnvelope(copy).keyId);
    checkPrevious(current().doc);
    expect(current().local.webdav).toBeNull();
    await lock();
    await boot();
    await unlockWithPassword(previousMaster);
    checkPrevious(current().doc);
  });

  it("migrates original 0.x ciphertext, leaves it untouched and keeps Unicode and spaces through a cold start", async () => {
    const legacy = oldArchive("legacy");
    const { p, state } = memoryPlatform({ legacy });
    setPlatform(p);
    await boot();
    expect(useStore.getState().hasLegacy).toBe(true);
    expect(state.writes).toHaveLength(0);
    expect(await migrateLegacy(previousMaster.normalize("NFD"))).toMatchObject({ entries: 1, folders: 1 });
    await lock();
    await boot();
    await unlockWithPassword(previousMaster);
    expect(state.legacy).toBe(legacy);
    const { doc, local } = current();
    expect(local.security.autoLockMinutes).toBe(7);
    expect(local.legacy.sourceEntries).toBe(1);
    expect(doc.folders).toMatchObject([{ name: "Работа", parentId: null }]);
    expect(doc.entries).toMatchObject([{
      title: "Vega 0.x QA", folderId: doc.folders[0]!.id, tags: ["imported", "архив"],
      password: "  v0-Complex-QA 🔐 e\u0301  ", notes: "Ёжик\n  пробел  ",
    }]);
    expect(doc.usage[doc.entries[0]!.id]?.count).toBe(4);
  });
});
