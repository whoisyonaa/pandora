// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { vaultRevision } from "../../core/bytes";
import { openEnvelope, parseEnvelope } from "../../core/crypto";
import { createFolder } from "../../core/vault";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { boot, changeMasterPassword, commitCollection, commitDoc, connectionWarning, createVault, flushSaves, lock, resumeSync, startLockWatch,
  syncNow, unlockWithPassword, updateLocal, useStore } from "../store";

const master = "Fiction only • Cedar forest 4378";
const nextMaster = "Fiction only • New planet 68";
const state = useStore.getState;
const session = () => state().session!;
const local = () => session().local.webdav!;

async function ready() {
  const memory = memoryPlatform();
  const p = memory.p;
  // No artificial clock delay: later tests control timers explicitly.
  p.vaultFile.write = async (text, _keep, expected) => {
    if (await vaultRevision(memory.state.vault) !== expected) throw new Error("Changed synthetic copy");
    memory.state.vault = text; memory.state.writes.push(text);
  };
  setPlatform(p);
  await boot();
  await createVault(master);
  updateLocal(s => ({ ...s, webdav:{
    provider:"webdav", url:"https://sync.example.test/dav", remotePath:"archive.pdv",
    username:"qa", password:"synthetic-only", legacyMerged:true, legacyRemotePath:null,
    lastSyncAt:null, lastEtag:null,
  } }));
  await flushSaves();
  return memory;
}

const addFolder = () => commitDoc(doc => createFolder(doc, "Synthetic path", null, "pc").doc);

afterEach(async () => {
  if (state().session) await lock();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("offline sync continuity", () => {
  it("keeps unconfirmed edits across a restart, clears them only after verified local commit and sends no local flags", async () => {
    const { p, state:disk } = await ready();
    expect(local().pendingChanges).toBeUndefined();
    await addFolder();
    expect(local().pendingChanges).toBe(true);
    expect(disk.vault).not.toContain("pendingChanges");
    await lock();
    await unlockWithPassword(master);
    expect(local().pendingChanges).toBe(true);
    let remote = "";
    p.http = async req => {
      if (req.method === "PUT") remote = req.body!;
      return { status:req.method === "PUT" ? 201 : remote ? 200 : 404, headers:{ etag:'"one"' }, body:remote };
    };
    vi.spyOn(p.vaultFile,"write").mockRejectedValueOnce(new Error("Failed local write"));
    await syncNow({silent:true});
    expect(state().sync.status).toBe("error");
    expect(local().pendingChanges).toBe(true);
    expect(await openEnvelope(parseEnvelope(remote), session().key)).not.toHaveProperty("local");
    await syncNow({silent:true});
    expect(state().sync.status).toBe("ok");
    expect(local().pendingChanges).toBeUndefined();
    await lock();
    await unlockWithPassword(master);
    expect(local().pendingChanges).toBeUndefined();
    await changeMasterPassword(master, nextMaster);
    expect(local().pendingChanges).toBe(true);
    await lock();
    await unlockWithPassword(nextMaster);
    expect(local().pendingChanges).toBe(true);
  });

  it("distinguishes a refreshed credential from a changed destination or abandoned legacy receipt", () => {
    const current = { provider:"webdav" as const, url:"https://demo.example/folder/", remotePath:"archive.pdv",
      username:"owner", password:"synthetic", lastSyncAt:null, lastEtag:null, legacyMerged:false, legacyRemotePath:"old.pandora",
      pendingPublish:{ source:"a".repeat(64), snapshot:"b".repeat(64) } };
    const renewed = { ...current, password:"synthetic-other", url:"https://demo.example:443/folder" };
    expect(connectionWarning(current, renewed)).toBeNull();
    expect(connectionWarning(current, { ...renewed, remotePath:"new.pdv" })).toBe("receipt");
    expect(connectionWarning(current, { ...renewed, legacyMerged:true })).toBe("receipt");
    expect(connectionWarning(current, { ...renewed, username:"other" })).toBe("receipt");
    const edits = { ...current, pendingPublish:undefined, pendingChanges:true };
    expect(connectionWarning(edits, renewed)).toBeNull();
    expect(connectionWarning(edits, { ...renewed, url:"https://elsewhere.example" })).toBe("edits");
  });

  it("does not start a network operation or advance a shared filter version just to pin it", async () => {
    const { p, state:disk } = await ready();
    const filter = { id:"shortcut", name:"Local", scope:"note" as const, tag:"", untagged:false, folderId:null,
      query:"", rev:1, deletedAt:null, updatedAt:new Date().toISOString(), deviceId:"pc" };
    await commitCollection(doc => ({ ...doc, collections:[filter] }), filter.id, true);
    let remote = "";
    const requests = vi.fn(async (req:Parameters<typeof p.http>[0]) => {
      if (req.method === "PUT") remote = req.body!;
      return { status:req.method === "PUT" ? 201 : remote ? 200 : 404, headers:{ etag:'"one"' }, body:remote };
    });
    p.http = requests;
    await syncNow({silent:true});
    expect(local().pendingChanges).toBeUndefined();
    const payload = await openEnvelope(parseEnvelope(remote), session().key);
    expect(JSON.stringify(payload)).not.toContain("collectionPins");
    expect(session().local.collectionPins).toEqual([filter.id]);
    const doc = session().doc;
    const before = disk.writes.length;
    requests.mockClear();
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    await commitCollection(d => d, filter.id, false);
    expect(session().doc).toBe(doc);
    expect(session().local.collectionPins).toBeUndefined();
    expect(local().pendingChanges).toBeUndefined();
    expect(disk.writes.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(requests).not.toHaveBeenCalled();
  });

  it("retries a network outage once per active recovery and never after locking", async () => {
    const { p } = await ready();
    const calls = vi.fn(async () => { throw new Error("Offline fixture"); });
    p.http = calls;
    await syncNow({silent:true});
    expect(state().sync.retry?.kind).toBe("network");
    await Promise.all([resumeSync(), resumeSync()]);
    expect(calls).toHaveBeenCalledTimes(2);
    expect(state().sync.retry?.kind).toBe("network");
    await lock();
    await resumeSync();
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it.each([429,503])("honours Retry-After on status %i even when the device reconnects and another edit arrives", async status => {
    const { p } = await ready();
    const calls = vi.fn(async () => ({ status, headers:{"retry-after":"120"}, body:"" }));
    p.http = calls;
    vi.useFakeTimers({ toFake:["setTimeout","clearTimeout"] });
    const start = Date.now();
    await syncNow({silent:true});
    expect(state().sync.retry?.kind).toBe("server");
    expect(state().sync.retry!.at - start).toBeGreaterThanOrEqual(120_000);
    const scheduled = state().sync.retry!.at;
    await resumeSync();
    await addFolder();
    expect(state().sync.retry?.at).toBe(scheduled);
    await vi.advanceTimersByTimeAsync(119_999);
    expect(calls).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    await vi.waitFor(() => expect(calls).toHaveBeenCalledTimes(2));
  });

  it.each([401,403])("does not retry rejected WebDAV access after a new edit or connection event (%i)", async status => {
    const { p } = await ready();
    const calls = vi.fn(async () => ({status, headers:{}, body:""}));
    p.http = calls;
    vi.useFakeTimers({toFake:["setTimeout","clearTimeout"]});
    await syncNow({silent:true});
    expect(state().sync.status).toBe("error");
    expect(state().sync.retry).toBeUndefined();
    await addFolder();
    await resumeSync();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(calls).toHaveBeenCalledOnce();
    await syncNow();
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it("does not initiate a retry during a background transition, or before the lock check on resume", async () => {
    const { p } = await ready();
    let active!: (value:boolean) => void;
    p.onAppState = cb => { active = cb; return () => {}; };
    const network = vi.fn(async () => { throw new Error("Offline fixture"); });
    p.http = network;
    const clock = vi.spyOn(Date,"now");
    const date = Date.now();
    const stop = startLockWatch();
    try {
      await syncNow({silent:true});
      active(false);
      await resumeSync();
      clock.mockReturnValue(date + 16_000);
      await syncNow({silent:true});
      expect(network).toHaveBeenCalledOnce();
      expect(state().session).toBeNull();
    } finally { stop(); }
  });
});
