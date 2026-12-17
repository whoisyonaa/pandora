// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { buf, randomBytes, toBase64, utf8, wipe } from "../../core/bytes";
import { DEFAULT_KDF, VaultKey, sealEnvelope, wrapVaultKey, parseEnvelope } from "../../core/crypto";
import { emptyDoc, blankEntry, defaultLocal, saveEntry } from "../../core/vault";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { boot, commitDoc, createVault, lock, previewArchive, restoreArchive, setBiometric, setPin, unlockWithPassword, unlockWithPin, useStore } from "../store";

const pass = "Verified test copy • 3";
async function fixture() {
  const { p, state } = memoryPlatform();
  setPlatform(p);
  const key = VaultKey.generate();
  const wrap = await wrapVaultKey(key, pass, { m: 19456, t: 2, p: 1 });
  const doc = saveEntry(emptyDoc(), { ...blankEntry("qa"), title: "Blue ink" }, "qa");
  const local = defaultLocal();
  local.webdav = { url: "https://never.example", username: "test", password: "synthetic", remotePath: "file.pdv", legacyMerged: true,
    legacyRemotePath: null, lastEtag: null, lastSyncAt: null };
  const archive = JSON.stringify(await sealEnvelope({ key, wrap, kind: "local", payload: { doc, local }, deviceId: "qa" }));
  key.destroy();
  p.vaultFile.backups = async () => [{ name: "old.pdv", at: new Date().toISOString() }];
  p.vaultFile.readBackup = async () => archive;
  return { p, state, archive };
}

afterEach(async () => {
  if (useStore.getState().session) await lock();
});

describe("backup recovery", () => {
  it("never silently reinitializes an absent main file, previews a backup without writing or attaching its account", async () => {
    const { archive, state } = await fixture();
    await boot();
    expect(useStore.getState()).toMatchObject({ phase: "recover", diskIssue: "missing" });
    await expect(createVault(pass)).rejects.toThrow();
    await expect(previewArchive(archive, "wrong")).rejects.toThrow();
    const preview = await previewArchive(archive, pass);
    expect(preview.entries[0]?.title).toBe("Blue ink");
    expect(state.vault).toBeNull();
    expect(state.writes).toHaveLength(0);
    await restoreArchive(archive, pass);
    expect(state.writes).toHaveLength(1);
    const copy = parseEnvelope(state.vault!);
    expect(copy.keyId).not.toEqual(parseEnvelope(archive).keyId);
    expect(copy.kdf).toMatchObject(DEFAULT_KDF);
    expect(useStore.getState().session?.doc).toEqual(preview);
    expect(useStore.getState().session?.local.webdav).toBeNull();
    await lock();
    await unlockWithPassword(pass);
    expect(useStore.getState().session?.doc.entries[0]?.title).toBe("Blue ink");
  });
  it.each([null, "{old damaged copy"])("requires a new review if the damaged file changes after inspection (%s)", async initial => {
    const { state, archive } = await fixture();
    state.vault = initial;
    await boot();
    expect(useStore.getState().phase).toBe("recover");
    expect((await previewArchive(archive, pass)).entries[0]?.title).toBe("Blue ink");
    state.vault = "{another damaged copy";
    await expect(restoreArchive(archive, pass)).rejects.toThrow(/измен|повтор|проверь/iu);
    expect(state.writes).toHaveLength(0);
    expect(state.vault).toBe("{another damaged copy");
    await boot();
    await restoreArchive(archive, pass);
    expect(useStore.getState().session?.doc.entries[0]?.title).toBe("Blue ink");
  });
  it("does not replace a damaged file which disappeared during confirmation", async () => {
    const { state, archive } = await fixture();
    state.vault = "{moved aside";
    await boot();
    state.vault = null;
    await expect(restoreArchive(archive, pass)).rejects.toThrow(/измен|повтор|проверь/iu);
    expect(state.writes).toHaveLength(0);
    expect(state.vault).toBeNull();
  });
  it("keeps restored data separate from the backup's device shortcut if clearing the OS store fails", async () => {
    const { p, state } = memoryPlatform();
    setPlatform(p);
    await boot();
    await createVault(pass);
    await setPin("4906");
    const storedId = state.pin?.keyId;
    const archive = state.vault!;
    await lock();
    state.vault = null;
    p.unlock.clear = async () => { throw new Error("OS unavailable"); };
    await boot();
    await restoreArchive(archive, pass);
    expect(useStore.getState().toasts.some(({ tone }) => tone === "error")).toBe(true);
    await lock();
    expect(state.pin?.keyId).toBe(storedId);
    expect(useStore.getState().unlockStatus?.pin).not.toBe(true);
    await unlockWithPassword(pass);
  });
  it("requires an unlocked vault before acknowledging changes to quick entry", async () => {
    await fixture();
    await boot();
    await expect(setPin("4519")).rejects.toThrow(/заблокировано/);
    await expect(setBiometric(true)).rejects.toThrow(/заблокировано/);
  });
  it("distinguishes unreadable storage from malformed data, never writes without a confirmed restore", async () => {
    const { archive, p, state } = await fixture();
    state.vault = "{}";
    await boot();
    expect(useStore.getState().diskIssue).toBe("corrupt");
    p.vaultFile.read = async () => { throw new Error("IO"); };
    await boot();
    expect(useStore.getState().diskIssue).toBe("read");
    await expect(restoreArchive(archive, pass)).rejects.toThrow();
    expect(state.writes).toHaveLength(0);
  });
  it("keeps a wrong password on the lock screen, and an unreadable payload opens recovery", async () => {
    const { archive, state } = await fixture();
    state.vault = archive;
    await boot();
    await expect(unlockWithPassword("wrong")).rejects.toThrow();
    expect(useStore.getState().phase).toBe("locked");
    const incomplete = parseEnvelope(archive);
    incomplete.payload.ct = incomplete.payload.ct.slice(0, -12);
    state.vault = JSON.stringify(incomplete);
    await boot();
    await expect(unlockWithPassword(pass)).rejects.toThrow();
    expect(useStore.getState().phase).toBe("recover");
    expect(state.writes).toHaveLength(0);
  });
});

/** Synthetic 1.0 envelope: the old serializer encrypted { doc, local } directly. */
async function previousRelease() {
  const { p, state } = memoryPlatform();
  setPlatform(p);
  const oldPass = "  Карандаш • café 🐈  ";
  const key = VaultKey.generate();
  const doc = saveEntry(emptyDoc(), {
    ...blankEntry("pc"), title: "Линия · 1.0", password: "  café  ", notes: "Строка\n  ещё  ",
  }, "pc");
  const wrap = await wrapVaultKey(key, oldPass, { m: 19456, t: 2, p: 1 });
  const iv = randomBytes(12);
  const pt = utf8(JSON.stringify({ doc, local: defaultLocal() }));
  try {
    const aad = utf8("pandora-vault/2/payload/local/" + key.keyId);
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(aad) }, await key.cryptoKey(), buf(pt));
    state.vault = JSON.stringify({
      format: "pandora-vault", version: 2, kind: "local", ...wrap, updatedAt: new Date().toISOString(), deviceId: "pc",
      payload: { iv: toBase64(iv), ct: toBase64(new Uint8Array(ciphertext)) },
    });
    await p.unlock.enrollPin(key.exportRaw(), key.keyId, "412856");
  } finally {
    wipe(pt);
    key.destroy();
  }
  await boot();
  return { doc, state, oldPass };
}

describe("1.0 device enrollment transition", () => {
  it("opens a real-format 1.0 file, offers renewal without writing and accepts a new four-digit PIN", async () => {
    const { doc, state, oldPass } = await previousRelease();
    await unlockWithPin("412856");
    expect(useStore.getState().session?.doc).toEqual(doc);
    expect(useStore.getState().offerQuickUnlock).toBe(true);
    expect(state.writes).toHaveLength(0);
    await setPin("4087");
    expect(state.pin?.keyId).toMatch(/^wrap-v3\//);
    await commitDoc((d) => d);
    await lock();
    await unlockWithPin("4087");
    expect(useStore.getState().offerQuickUnlock).toBe(false);
    expect(useStore.getState().session?.doc).toEqual(doc);
    await lock();
    await unlockWithPassword(oldPass.normalize("NFD"));
    expect(useStore.getState().session?.doc).toEqual(doc);
  });
  it("asks for the current master password if the old shortcut was not renewed on upgrade", async () => {
    const { doc, oldPass } = await previousRelease();
    await unlockWithPassword(oldPass);
    expect(useStore.getState().offerQuickUnlock).toBe(true);
    await commitDoc((d) => d);
    await lock();
    await expect(unlockWithPin("412856")).rejects.toThrow(/мастер-паролю/);
    expect(useStore.getState()).toMatchObject({ phase: "locked", unlockStatus: null });
    await unlockWithPassword(oldPass);
    expect(useStore.getState().session?.doc).toEqual(doc);
  });
});
