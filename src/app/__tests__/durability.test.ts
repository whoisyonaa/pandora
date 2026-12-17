// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { blankEntry, saveEntry } from "../../core/vault";
import { encryptVault } from "../../core/__tests__/legacyReference";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { boot, changeMasterPassword, changeScreenProtection, createVault, flushSaves, lock, markActivity, migrateLegacy, mutate, removeLegacyCopy, removeQuickUnlock, setPin, startLockWatch, unlockWithPassword, unlockWithPin, updateLocal, useStore } from "../store";

const old = "Test vault • semester 1";
const next = "Test vault • semester 2";

async function fixture() {
  const f = memoryPlatform();
  setPlatform(f.p);
  await boot();
  await createVault(old);
  return f;
}

afterEach(async () => {
  vi.restoreAllMocks();
  if (useStore.getState().session) await lock();
});

async function withWatch(onBackground: boolean, verify: (state: (active: boolean) => void, stop: () => void) => Promise<void>) {
  const { p } = await fixture();
  updateLocal(local => ({ ...local, security: { ...local.security, autoLockMinutes: 1, lockOnBackground: onBackground } }));
  await flushSaves();
  let activity!: (active: boolean) => void;
  p.onAppState = cb => { activity = cb; return () => undefined; };
  vi.useFakeTimers();
  markActivity();
  const stop = startLockWatch();
  try {
    await verify(activity, stop);
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    stop();
    vi.useRealTimers();
  }
}

describe("pre-login operations", () => {
  it("always protects login fields after lock and restores the device preference only after a fresh unlock", async () => {
    const { p } = await fixture();
    const apply = vi.fn(async (_value: boolean) => undefined);
    p.setScreenProtection = apply;
    await changeScreenProtection(false);
    await lock();
    expect(apply.mock.calls).toEqual([[false], [true]]);
    expect(useStore.getState().phase).toBe("locked");
    await unlockWithPassword(old);
    expect(apply.mock.calls).toEqual([[false], [true], [false]]);
    expect(useStore.getState().session!.local.security.screenProtection).toBe(false);
  });
  it("does not expose a session or hide the warning if screen protection is unavailable during lock", async () => {
    const { p } = await fixture();
    await changeScreenProtection(false);
    p.setScreenProtection = async () => { throw new Error("Synthetic OS was not available"); };
    await lock();
    expect(useStore.getState()).toMatchObject({ phase:"locked", session:null });
    expect(useStore.getState().notice).toMatch(/защит.+экрана/i);
  });

  it("finishes a first write already handed to the device, but requires a fresh login after lock", async () => {
    const { p, state } = memoryPlatform();
    setPlatform(p);
    await boot();
    let release!: () => void, started!: () => void;
    const done = new Promise<void>(resolve => { release = resolve; });
    const dispatch = new Promise<void>(resolve => { started = resolve; });
    const original = p.vaultFile.write;
    p.vaultFile.write = async (...args) => { started(); await done; return original(...args); };
    const result = createVault(old).then(() => "opened", () => "interrupted");
    await dispatch;
    const interrupted = lock();
    release();
    expect(await result).toBe("interrupted");
    await interrupted;
    expect(state.writes).toHaveLength(1);
    expect(useStore.getState()).toMatchObject({ phase:"locked", session:null });
    await unlockWithPassword(old);
    expect(useStore.getState().phase).toBe("unlocked");
  });

  it("does not finish a device login that returned while the app was in the background", async () => {
    const { p } = await fixture();
    await setPin("0419");
    await lock();
    let active!: (visible: boolean) => void;
    p.onAppState = fn => { active = fn; return () => {}; };
    const stop = startLockWatch();
    const original = p.unlock.unlockPin;
    p.unlock.unlockPin = async pin => { const result = await original(pin); active(false); return result; };
    try {
      await expect(unlockWithPin("0419")).rejects.toThrow();
      expect(useStore.getState()).toMatchObject({ phase:"locked", session:null });
      active(true);
      p.unlock.unlockPin = original;
      await unlockWithPin("0419");
      expect(useStore.getState().phase).toBe("unlocked");
    } finally { stop(); }
  });
});

describe("background and resume", () => {
  it("locks after the first background transition even if multiple native events arrive", async () => {
    await withWatch(true, async state => {
      state(false);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(useStore.getState().session).not.toBeNull();
      state(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(useStore.getState().session).toBeNull();
    });
  });

  it("lets a short file picker return cancel a pending lock and starts a new grace period", async () => {
    await withWatch(true, async state => {
      state(false);
      await vi.advanceTimersByTimeAsync(13_000);
      state(true);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(useStore.getState().session).not.toBeNull();
      state(false);
      await vi.advanceTimersByTimeAsync(14_999);
      expect(useStore.getState().session).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(useStore.getState().session).toBeNull();
    });
  });

  it.each([15_000, -90_000])("masks a suspended session synchronously on return after a clock change of %i ms", async elapsed => {
    await withWatch(true, async state => {
      state(false);
      vi.setSystemTime(Date.now() + elapsed);
      state(true);
      expect(useStore.getState().session).toBeNull();
    });
  });

  it("honours the ordinary inactivity deadline even with the short background lock disabled", async () => {
    await withWatch(false, async state => {
      state(false);
      await vi.advanceTimersByTimeAsync(20_000);
      state(true);
      expect(useStore.getState().session).not.toBeNull();
      state(false);
      vi.setSystemTime(Date.now() + 60_001);
      state(true);
      expect(useStore.getState().session).toBeNull();
    });
  });

  it("ignores late native callbacks from a disposed watcher", async () => {
    await withWatch(true, async (state, stop) => {
      state(false);
      stop();
      await vi.advanceTimersByTimeAsync(22_000);
      state(true);
      expect(useStore.getState().session).not.toBeNull();
    });
  });
});

describe("durable local changes", () => {
  it("requires an exact confirmation from the device before reporting a shortcut disabled", async () => {
    const { p, state } = await fixture();
    await setPin("8051");
    const clear = p.unlock.clear;
    p.unlock.clear = async () => undefined;
    await expect(removeQuickUnlock()).rejects.toThrow(/подтвер/);
    expect(useStore.getState().unlockStatus?.pin).toBe(true);
    expect(state.pin).not.toBeNull();
    p.unlock.clear = clear;
    await removeQuickUnlock();
    expect(state.pin).toBeNull();
    expect(useStore.getState().unlockStatus?.pin).toBe(false);
  });

  it("does not claim a PIN change on a device that cannot read the resulting status", async () => {
    const { p } = await fixture();
    await setPin("8051");
    const status = p.unlock.status;
    p.unlock.status = async () => { throw new Error("Device offline"); };
    await expect(removeQuickUnlock()).rejects.toThrow();
    p.unlock.status = status;
    await lock();
    expect(useStore.getState().unlockStatus?.pin).not.toBe(true);
  });

  it("does not remove a shortcut from the login screen without an active vault", async () => {
    const { state } = await fixture();
    await setPin("8051");
    await lock();
    await expect(removeQuickUnlock()).rejects.toThrow(/заблокировано/);
    expect(state.pin).not.toBeNull();
  });

  it("never acknowledges a failed password change and keeps the old key wrap", async () => {
    const { p, state } = await fixture();
    const original = state.vault;
    const before = useStore.getState().session!.wrap;
    vi.spyOn(p.vaultFile, "write").mockRejectedValueOnce(new Error("Disk full"));
    await expect(changeMasterPassword(old, next)).rejects.toThrow(/Disk full|сохранить/);
    expect(state.vault).toBe(original);
    expect(useStore.getState().session!.wrap).toEqual(before);
    await lock();
    await unlockWithPassword(old);
  });

  it("declares success only when the new password reopens the exact document", async () => {
    await fixture();
    const entry = { ...blankEntry("phone"), title: "Station", password: "  spaces matter  " };
    mutate((d) => saveEntry(d, entry, "phone"));
    await changeMasterPassword(old, next);
    await lock();
    await expect(unlockWithPassword(old)).rejects.toThrow();
    await unlockWithPassword(next);
    expect(useStore.getState().session!.doc.entries[0]?.password).toBe(entry.password);
  });

  it("revokes a previously enrolled device wrap after password rotation even when OS deletion fails", async () => {
    const { p, state } = await fixture();
    await setPin("4529");
    const id = state.pin?.keyId;
    expect(id).toMatch(/^wrap-v3\//);
    vi.spyOn(p.unlock, "clear").mockRejectedValueOnce(new Error("Device unavailable"));
    await changeMasterPassword(old, next);
    await lock();
    expect(state.pin?.keyId).toBe(id);
    expect(useStore.getState().unlockStatus?.pin).not.toBe(true);
    await unlockWithPassword(next);
  });

  it("re-reads the disk and locks after a native acknowledgement is lost after rename", async () => {
    const { p, state } = await fixture();
    vi.spyOn(p.vaultFile, "write").mockImplementationOnce(async (text) => {
      state.vault = text;
      throw new Error("Lost write acknowledgement");
    });
    await expect(changeMasterPassword(old, next)).rejects.toThrow(/подтвердить/);
    await vi.waitFor(() => expect(useStore.getState().phase).toBe("locked"));
    await unlockWithPassword(next);
  });

  it("keeps a concurrent replacement between preflight and native write", async () => {
    const { p, state } = await fixture();
    const original = p.vaultFile.write;
    // Another tool replaces the file during the final IPC handoff, after the
    // preflight read. Even a metadata-only update requires fresh inspection.
    const replacement = JSON.stringify({ ...JSON.parse(state.vault!), migratedBy: "QA backup" });
    const previousWrites = state.writes.length;
    vi.spyOn(p.vaultFile, "write").mockImplementationOnce(async (...args) => {
      state.vault = replacement;
      await original(...args);
    });
    await expect(changeMasterPassword(old, next)).rejects.toThrow();
    expect(state.vault).toBe(replacement);
    expect(state.writes).toHaveLength(previousWrites);
  });

  it("does not overwrite a file that went missing while this copy was open", async () => {
    const { p, state } = await fixture();
    state.vault = null;
    const write = vi.spyOn(p.vaultFile, "write");
    await expect(changeMasterPassword(old, next)).rejects.toThrow(/подтвердить/);
    await vi.waitFor(() => expect(useStore.getState().phase).not.toBe("boot"));
    expect(write).not.toHaveBeenCalled();
    expect(state.vault).toBeNull();
  });

  it("rejects an oversized field before publishing or writing a new session", async () => {
    const { state } = await fixture();
    const before = state.vault;
    const e = { ...blankEntry("phone"), title: "x".repeat(2001) };
    expect(() => mutate((d) => saveEntry(d, e, "phone"))).toThrow();
    await flushSaves();
    expect(state.vault).toBe(before);
    expect(useStore.getState().session?.doc.entries).toEqual([]);
  });

  it("still saves in order if browser preferences become unavailable after startup", async () => {
    const { state } = await fixture();
    const entry = { ...blankEntry("phone"), title: "Before" };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("Preferences unavailable"); });
    mutate((doc) => saveEntry(doc, entry, "phone"));
    mutate((doc) => saveEntry(doc, { ...entry, title: "After" }, "phone"));
    await flushSaves();
    expect(state.writes.length).toBeGreaterThan(1);
    await lock();
    await unlockWithPassword(old);
    expect(useStore.getState().session?.doc.entries[0]?.title).toBe("After");
  });

  it("never treats an unreadable local 0.x container as an empty device", async () => {
    const { p, state } = memoryPlatform({ legacy: "unreadable copy" });
    setPlatform(p);
    await boot();
    expect(useStore.getState()).toMatchObject({ phase: "recover", diskIssue: "corrupt" });
    await expect(createVault(old)).rejects.toThrow();
    expect(state.writes).toHaveLength(0);
    expect(state.legacy).toBe("unreadable copy");
  });

  it("retains the on-device 0.x copy when only an unrelated external file was migrated", async () => {
    const file = async (name: string) => JSON.stringify(await encryptVault({ version: 1, entries: [{ id: name, title: name }] } as never, old));
    const original = await file("device");
    const { p, state } = memoryPlatform({ legacy: original });
    setPlatform(p);
    await boot();
    await migrateLegacy(old, await file("external"));
    await expect(removeLegacyCopy(old)).rejects.toThrow(/перенос|другая|отдельн/i);
    expect(state.legacy).toBe(original);
  });

  it("requires the current password, the exact migrated source and a verified main file before 0.x cleanup", async () => {
    const original = JSON.stringify(await encryptVault({ version: 1, entries: [{ id: "demo", title: "demo" }] } as never, old));
    const { p, state } = memoryPlatform({ legacy: original });
    setPlatform(p);
    await boot();
    await migrateLegacy(old);
    expect(useStore.getState().session?.local.legacy.sourceDigest).toBeTruthy();
    await expect(removeLegacyCopy(next)).rejects.toThrow();
    expect(state.legacy).toBe(original);
    state.legacy = original + " ";
    await expect(removeLegacyCopy(old)).rejects.toThrow(/изменил|сверить/);
    expect(state.legacy).toBe(original + " ");
    state.legacy = original;
    const disk = state.vault;
    state.vault = null;
    await expect(removeLegacyCopy(old)).rejects.toThrow();
    expect(state.legacy).toBe(original);
    state.vault = disk;
  });

  it("does not reopen a previous WebDAV session after a 0.x migration", async () => {
    const source = { version: 1, folders: [{ id: "work", name: "Работа", parentId: null }], entries: [
      { id: "a", title: "Legacy", folderId: "work", password: "  ё  ", favorite: true },
    ], settings: { sync: { webdav: { username: "test", password: "old", url: "https://storage.example" } } } };
    const { p } = memoryPlatform({ legacy: JSON.stringify(await encryptVault(source as never, old)) });
    setPlatform(p);
    const http = vi.spyOn(p, "http");
    await boot();
    await migrateLegacy(old);
    const s = useStore.getState();
    expect(s.session?.local.webdav).toBeNull();
    expect(s.session?.local.legacy.webdavHint).toEqual({
      origin: "https://storage.example", legacyRemotePath: "pandora-vault.pandora", remotePath: "pandora-vault.v2.pdv",
    });
    expect(s.session?.doc.entries[0]).toMatchObject({ folderId: "work", password: "  ё  ", favorite: true });
    expect(s.sync.status).toBe("off");
    expect(http).not.toHaveBeenCalled();
  });
});
