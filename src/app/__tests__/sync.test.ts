// @vitest-environment jsdom
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VaultKey, openEnvelope, parseEnvelope, sealEnvelope, wrapFingerprint, wrapVaultKey } from "../../core/crypto";
import { emptyDoc, blankEntry, createFolder, purgeEntries, recordUse, saveEntry, trashEntry } from "../../core/vault";
import type { VaultDoc, WebDavConfig } from "../../core/types";
import { setPlatform } from "../../platform";
import { memoryPlatform } from "../../test/memoryPlatform";
import { baseline, fields, mergeWithChoices } from "../conflicts";
import { boot, changeMasterPassword, commitDoc, previewArchive, resolveSync, unlockWithPassword, createVault, flushSaves, lock, mutate, saveSyncConfig, syncNow, testSyncConnection, updateLocal, useStore } from "../store";
import { runSync, type SyncInput } from "../sync";
import { normalizeServer, validateWebDav } from "../webdav";

const cfg = (): WebDavConfig => ({
  url: "https://storage.example", username: "qa", password: "example123!", remotePath: "vault.v2.pdv",
  legacyRemotePath: null, legacyMerged: true, lastSyncAt: null, lastEtag: null,
});
async function fixture() {
  const { p } = memoryPlatform();
  const key = VaultKey.generate();
  const wrap = await wrapVaultKey(key, "Example • synthetic", { m: 19456, p: 1, t: 2 });
  const input: SyncInput = { key, wrap, doc: emptyDoc(), config: cfg(), platform: p, deviceId: "a" };
  const seal = async (doc: VaultDoc) => JSON.stringify(await sealEnvelope({ key, wrap, kind: "sync", payload: { doc }, deviceId: "b" }));
  return { input, seal };
}

afterEach(async () => {
  if (useStore.getState().session) await lock();
});

describe("WebDAV guards and merge policy", () => {
  it("rejects weak/missing ETags before any existing-file write and skips unchanged content", async () => {
    const { input, seal } = await fixture();
    const body = await seal(input.doc);
    const network = vi.fn(async () => ({ status: 200, headers: { etag: 'W/"1"' }, body }));
    input.platform.http = network;
    expect(await runSync(input)).toMatchObject({ kind: "done", uploaded: false });
    input.doc = saveEntry(emptyDoc(), { ...blankEntry("a"), title: "Local" }, "a");
    await expect(runSync(input)).rejects.toThrow(/ETag/);
    input.platform.http = async () => ({ status: 200, headers: {}, body });
    await expect(runSync(input)).rejects.toThrow(/ETag/);
    expect(network).toHaveBeenCalledTimes(2);
    input.key.destroy();
  });

  it.each([
    ["detached, local ahead", false, 2052, 2051],
    ["detached, server ahead", false, 2051, 2052],
    ["known but earlier", true, 2052, 2051],
    ["known but tied", true, 2052, 2052],
  ] as const)("requires explicit proof before adopting a different master password (%s)", async (_, linked, local, server) => {
    const { input } = await fixture();
    const params = {m:19456, t:2, p:1};
    const at = (year:number) => String(year) + "-03-31T08:30:00.000Z";
    const phrase = "Synthetic copy • 60";
    try {
      input.wrap = await wrapVaultKey(input.key, "Synthetic device • 96", params, at(local));
      const remote = await wrapVaultKey(input.key, phrase, params, at(server));
      if (linked) input.config.lastWrap = await wrapFingerprint(input.wrap);
      const body = JSON.stringify(await sealEnvelope({kind:"sync", key:input.key, wrap:remote, payload:{doc:input.doc},deviceId:"b"}));
      const requests: string[] = [];
      input.platform.http = async ({method}) => {
        requests.push(method);
        return {status:200,headers:{etag:'"remote"'},body};
      };
      const pending = await runSync(input);
      expect(pending.kind).toBe("needs-password");
      expect(pending.kind === "needs-password" && pending.reason).toBe("changed");
      expect(requests).toEqual(["GET"]);
      const approved = await runSync({...input,password:phrase});
      expect(approved.kind).toBe("done");
      if (approved.kind !== "done") throw new Error("expected approved change");
      expect(await wrapFingerprint(approved.wrap)).toBe(await wrapFingerprint(remote));
      expect(approved.passwordChangedElsewhere).toBe(true);
      expect(approved.uploaded).toBe(false);
      expect(requests).toEqual(["GET","GET"]);
    } finally { input.key.destroy(); }
  });

  it("re-reads after a lost race, without carrying abandoned data forward", async () => {
    const { input, seal } = await fixture();
    const v1 = await seal(saveEntry(emptyDoc(), { ...blankEntry("b"), title: "Abandoned" }, "b"));
    const v2 = await seal(saveEntry(emptyDoc(), { ...blankEntry("c"), title: "Remote" }, "c"));
    input.doc = saveEntry(emptyDoc(), { ...blankEntry("a"), title: "Local" }, "a");
    let reads = 0;
    input.platform.http = async (r) => {
      if (r.method === "GET") {
        reads++;
        return { status: 200, body: reads === 1 ? v1 : v2, headers: { etag: '"' + reads + '"' } };
      }
      expect(r.headers["If-Match"]).toBe('"' + reads + '"');
      return { status: reads === 1 ? 412 : 204, body: "", headers: { etag: '"3"' } };
    };
    const result = await runSync(input);
    expect(result.kind).toBe("done");
    if (result.kind === "done") {
      expect(result.doc.entries.map((e) => e.title).sort()).toEqual(["Local", "Remote"]);
      expect(result.config.lastEtag).toBe('"3"');
    }
    expect(reads).toBe(2);
    input.key.destroy();
  });

  it("won't send a vault to a server that did not confirm the Local Server protocol", async () => {
    const { input } = await fixture();
    input.config = { ...cfg(), provider: "local", remotePath: "v1/vault", username: "", password: "synthetic-device-token" };
    const network = vi.fn(async () => ({ body: "", headers: {}, status: 404 }));
    input.platform.http = network;
    await expect(runSync(input)).rejects.toThrow(/протокол/);
    expect(network).toHaveBeenCalledOnce();
    expect(normalizeServer("192.168.1.20:9443")).toBe("https://192.168.1.20:9443");
    expect(normalizeServer("https://vault.example/prefix/v1/vault")).toBe("https://vault.example/prefix");
    expect(() => normalizeServer("http://vault.example")).toThrow();
    input.key.destroy();
  });


  it("compacts field fingerprints without shortening SHA-256 and accepts older hexadecimal baselines", async () => {
    const entry = { ...blankEntry("a"), title: "User A", username: "demo", password: "synthetic login" };
    const source = saveEntry(emptyDoc(), entry, "a");
    const compact = await baseline(source);
    const old = [{ id: entry.id, hashes: fields.map(field => createHash("sha256")
      .update(JSON.stringify(source.entries[0]![field])).digest("hex")) }];
    expect(JSON.stringify(compact).length).toBeLessThan(JSON.stringify(old).length / 2);
    expect(compact[0]!.hashes[2]).toBe(Buffer.from(old[0]!.hashes[2]!, "hex").toString("base64"));
    expect(JSON.stringify(compact)).not.toContain(entry.password);
    const a = saveEntry(source, { ...entry, notes: "left", favorite: true, password: "one" }, "a");
    const b = saveEntry(source, { ...entry, username: "right", tags: ["two"], password: "two" }, "b");
    for (const map of [old, compact]) {
      const review = await mergeWithChoices(a, b, map, "a");
      expect(review.conflicts[0]!.fields).toEqual(["password"]);
      const result = await mergeWithChoices(a, b, map, "a", [{ id: entry.id, take: { password: "remote" } }]);
      expect(result.doc.entries[0]).toMatchObject({ notes: "left", favorite: true, username: "right", tags: ["two"], password: "two" });
    }
  });

  it("stops a large baseline at the next yield when a vault has been locked", async () => {
    const sample = blankEntry("a");
    const doc = { ...emptyDoc(), entries: Array.from({length: 1200}, (_, i) => ({ ...sample, id: "entry" + i })) };
    let times = 0;
    await expect(baseline(doc, () => { if (++times === 2) throw new Error("session ended"); })).rejects.toThrow("session ended");
    expect(times).toBe(2);
  });

  // Two unrelated devices independently made "Счёт / Сервисы". Dates set
  // the folder winner and the record winner on different devices.
  function siblingFixture() {
    const early = "2024-03-01T12:00:00.000Z", late = "2024-03-02T12:00:00.000Z";
    const folder = (id: string, name: string, parentId: string | null, createdAt: string) =>
      ({ id, name, parentId, createdAt, updatedAt: createdAt, rev: 1, deviceId: "fixture" });
    const root = folder("canonical", "Счёт", null, early);
    const child = folder("services", "Сервисы", root.id, early);
    const aliasRoot = folder("alternate", "СЧЕТ", null, late);
    const aliasChild = folder("otherservices", "сервисы", aliasRoot.id, late);
    const extra = folder("extra", "Отдельно", null, late);
    const entry = { ...blankEntry("seed"), title: "Phone", password: "fixture-only",
      createdAt: early, updatedAt: early, deviceId: "shared", rev: 1 };
    const source = { ...emptyDoc(), entries: [entry] };
    const left = { ...source, folders: [aliasChild, aliasRoot, extra], entries: [{
      ...entry, folderId: aliasChild.id, deviceId:"a", username:"account", rev:2,
    }] };
    const right = { ...source, folders: [root, child, extra], entries: [{
      ...entry, folderId: child.id, deviceId:"b", notes:"server", rev:2, updatedAt:late,
    }] };
    const moved = { ...right, entries: [{ ...right.entries[0]!, folderId: extra.id }] };
    return {source, left, right, moved, entry, child, extra, aliasChild};
  }

  it("can review two deliberate moves to different equally named folders", async () => {
    const { source, entry, child } = siblingFixture();
    const common = { ...source, folders:[{...child, id:"x", parentId:null},{...child, id:"y",parentId:null}] };
    const left = { ...common, entries:[{...entry,folderId:"x"}] };
    const right = { ...common, entries:[{...entry,folderId:"y"}] };
    const base = await baseline(common);
    const pending = await mergeWithChoices(left,right,base,"desk");
    expect(pending.conflicts).toHaveLength(1);
    expect(pending.conflicts[0]).toMatchObject({ fields:["folderId"], folders:{local:"Сервисы · 1/2",remote:"Сервисы · 2/2"} });
    const approved = await mergeWithChoices(left,right,base,"desk",[{id:entry.id, take:{folderId:"remote"}}]);
    expect(approved.conflicts).toHaveLength(0);
    expect(approved.doc.entries[0]?.folderId).toBe("y");
  });

  it("treats two equivalent nested folder moves as one choice while merging independent edits", async () => {
    const {source, left, right, child} = siblingFixture();
    for (const [one, two] of [[left, right], [right, left]] as const) {
      const merged = await mergeWithChoices(one, two, await baseline(source), "qa");
      expect(merged.conflicts).toEqual([]);
      expect(merged.doc.entries[0]).toMatchObject({ folderId: child.id, username:"account", notes:"server" });
      expect(merged.doc.folders).toHaveLength(3);
    }
  });

  it("keeps the user's selected folder after collapsing a different device's equivalent folder", async () => {
    const {source, left, moved, entry, child} = siblingFixture();
    const base = await baseline(source);
    const review = await mergeWithChoices(left, moved, base, "qa");
    expect(review.conflicts[0]?.fields).toEqual(["folderId"]);
    expect(review.conflicts[0]?.folders?.local).toMatch(/СЧЕТ.*сервисы/);
    const chosen = await mergeWithChoices(left, moved, base, "qa", [{ id:entry.id, take:{folderId:"local"} }]);
    expect(chosen.conflicts).toEqual([]);
    expect(chosen.doc.entries[0]).toMatchObject({folderId:child.id, username:"account", notes:"server"});
    const reversed = await mergeWithChoices(moved, left, base, "qa", [{ id:entry.id, take:{folderId:"remote"} }]);
    expect(reversed.doc.entries[0]?.folderId).toBe(child.id);
  });

  it("retains the canonical paths of both records when keeping two versions", async () => {
    const {source, left, moved, entry, child, extra} = siblingFixture();
    for (const [one, two] of [[left, moved], [moved, left]] as const) {
      const selected = await mergeWithChoices(one, two, await baseline(source), "qa",
        [{ id:entry.id, take:{}, keepBoth:true }]);
      expect(selected.conflicts).toEqual([]);
      expect(selected.doc.entries).toHaveLength(2);
      expect(selected.doc.entries.find(e => e.username === "account")?.folderId).toBe(child.id);
      expect(selected.doc.entries.find(e => e.notes === "server")?.folderId).toBe(extra.id);
    }
  });

  it("distinguishes a real move from a canonicalized baseline in modern and old local fingerprints", async () => {
    const {source, left, right, moved, entry, extra, aliasChild, child} = siblingFixture();
    for (const [prior, a, b] of [[aliasChild, {...moved, folders:left.folders}, right],
      [child, left, moved]] as const) {
      const original = { ...entry, folderId:prior.id };
      const hex = [{id:entry.id, hashes:fields.map(field => createHash("sha256").update(JSON.stringify(original[field])).digest("hex"))}];
      for (const base of [hex, await baseline({ ...source, entries:[original] })]) {
        const result = await mergeWithChoices(a, b, base, "qa");
        expect(result.conflicts).toEqual([]);
        expect(result.doc.entries[0]?.folderId).toBe(extra.id);
      }
    }
  });

  it("does not lose or republish a chosen field when the rejected copy's timestamp is ahead", async () => {
    const original = { ...blankEntry("a"), title: "Base", password: "QA" };
    const doc = { ...emptyDoc(), entries: [original] };
    const left = { ...doc, entries: [{ ...original, deviceId:"a", title:"Phone", rev:2 }] };
    const right = { ...doc, entries: [{ ...original, deviceId:"b", title:"Desktop", rev:2, updatedAt:"2050-10-10T10:10:10.000Z" }] };
    const selected = await mergeWithChoices(left, right, await baseline(doc), "a", [{id:original.id, take:{title:"local"}}]);
    expect(selected.conflicts).toEqual([]);
    expect(selected.doc.entries[0]?.title).toBe("Phone");
    expect(Date.parse(selected.doc.entries[0]!.updatedAt)).toBeGreaterThanOrEqual(Date.parse(right.entries[0]!.updatedAt));
    const accepted = await mergeWithChoices(right, selected.doc, await baseline(right), "b");
    expect(accepted.conflicts).toEqual([]);
    expect(accepted.doc.entries).toEqual(selected.doc.entries);
  });

  it("counts the fields the user selected, not a provisional timestamp winner", async () => {
    const entry = { ...blankEntry("a"), title:"Billing" };
    const source = { ...emptyDoc(), entries:[entry] };
    const left = { ...source, entries:[{ ...entry, notes:"one", updatedAt:"2026-02-01T00:00:00.000Z", rev:2 }] };
    const right = { ...source, entries:[{ ...entry, notes:"two", updatedAt:"2026-01-01T00:00:00.000Z", rev:2 }] };
    const review = await mergeWithChoices(left, right, await baseline(source), "a", [{id:entry.id,take:{notes:"remote"}}]);
    expect(review.doc.entries[0]?.notes).toBe("two");
    expect(review.stats).toEqual({added:0, updated:1, removed:0});
  });

  it("keeps both selected versions as separate accounts without losing edits", async () => {
    const e = { ...blankEntry("a"), password: "base" };
    const source = saveEntry(emptyDoc(), e, "a");
    const left = saveEntry(source, { ...e, password: "one", notes: "phone" }, "a");
    const right = saveEntry(source, { ...e, password: "two", notes: "desktop" }, "b");
    const map = await baseline(source);
    const pending = await mergeWithChoices(left, right, map, "a");
    expect(pending.conflicts[0]?.fields).toEqual(["password", "notes"]);
    const both = await mergeWithChoices(left, right, map, "a", [{ id: e.id, take: {}, keepBoth: true }]);
    expect(both.conflicts).toHaveLength(0);
    expect(both.doc.entries.map((x) => x.password).sort()).toEqual(["one","two"]);
    expect(new Set(both.doc.entries.map((x) => x.id)).size).toBe(2);
  });
});

describe("Preflight and identity-preserving settings", () => {
  const local: WebDavConfig = { ...cfg(), provider: "local", url: "host.test:9443/prefix", username: "", password: "device-token-for-tests", remotePath: "v1/vault" };
  const healthy = { status: 200, body: '{"status":"ok","protocol":1}', headers: { "x-pandora-protocol": "1" } };
  const fresh = async () => {
    const { p } = memoryPlatform();
    setPlatform(p);
    await boot();
    await createVault("Synthetic fixture only • 2026");
    return p;
  };

  it("revalidates only a confirmed, unchanged Local Server snapshot, never a pending operation or a DAV read", async () => {
    const { input, seal } = await fixture();
    const headers = { ...healthy.headers, etag: '"v1"', "x-pandora-revision": "7" };
    try {
      input.doc = saveEntry(emptyDoc(), { ...blankEntry("a"), title:"Notebook" }, "a");
      const body = await seal(input.doc);
      input.platform.http = async () => ({ status:200, headers, body });
      const initial = await runSync({ ...input, config:local });
      if (initial.kind !== "done") throw new Error("Expected initial sync");
      const config = initial.config;
      const sent: (string | undefined)[] = [];
      input.platform.http = async req => {
        sent.push(req.headers["If-None-Match"]);
        return { status:304, headers, body:"" };
      };
      const repeat = await runSync({ ...input, config });
      expect(sent).toEqual(['"v1"']);
      expect(repeat).toMatchObject({ kind:"done", uploaded:false, notModified:true });
      const edits: Partial<SyncInput>[] = [
        { doc:recordUse(input.doc, input.doc.entries[0]!.id) },
        { doc:createFolder(input.doc, "Studio", null, "a").doc },
        { config:{ ...config, url:"other.test" } },
        { config:{ ...config, lastRevision:8 } },
        { config:{ ...config, lastEtag:'"v2"' } },
        { config:{ ...config, lastWrap:"other" } },
        { config:{ ...config, lastSyncAt:null } },
        { config:{ ...config, pendingPublish:{source:"0".repeat(64), snapshot:"1".repeat(64)} } },
        { config:{ ...config, ...cfg(), provider:"webdav", lastEtag:config.lastEtag, lastSyncAt:config.lastSyncAt } },
        { password:"fixture" }, { decisions:{ etag:'"v1"', items:[] } },
      ];
      for (const patch of edits) {
        await expect(runSync({ ...input, config, ...patch })).rejects.toThrow(/304/);
        expect(sent.at(-1)).toBeUndefined();
      }
      expect(sent).toHaveLength(edits.length + 1);
    } finally { input.key.destroy(); }
  });

  it("never accepts 304 without the exact protocol, revision, ETag and empty body", async () => {
    const { input, seal } = await fixture();
    const headers = { ...healthy.headers, etag:'"v12"', "x-pandora-revision":"12" };
    try {
      const body = await seal(input.doc);
      input.platform.http = async () => ({ status:200, headers, body });
      const initial = await runSync({ ...input, config:local });
      if (initial.kind !== "done") throw new Error("Expected initial sync");
      for (const meta of [{ ...headers, etag:'"v13"' }, { ...headers, "x-pandora-revision":"13" },
        { ...headers, "x-pandora-protocol":"2" }, { ...headers, "x-pandora-revision":"" }, headers]) {
        input.platform.http = async () => ({ status:304, headers:meta, body:meta === headers ? "unexpected" : "" });
        await expect(runSync({ ...input, config:initial.config })).rejects.toThrow(/Сервер/);
      }
    } finally { input.key.destroy(); }
  });

  it("checks disk on unchanged sync without rewriting the encrypted file and cancels on a concurrent edit", async () => {
    const p = await fresh();
    const headers = { ...healthy.headers, "x-pandora-revision":"1", etag:'"one"' };
    p.http = async req => req.url.endsWith("/healthz") ? healthy :
      { status:req.method === "PUT" ? 201 : 404, body:"", headers };
    await saveSyncConfig(local);
    p.http = async () => ({ status:304, body:"", headers });
    const read = p.vaultFile.read;
    const writes = vi.spyOn(p.vaultFile, "write");
    const reads = vi.spyOn(p.vaultFile, "read");
    await syncNow();
    expect(useStore.getState().sync.status).toBe("ok");
    expect(reads).toHaveBeenCalledOnce();
    expect(writes).not.toHaveBeenCalled();
    expect(useStore.getState().sync.checkedAt).toBeTruthy();
    reads.mockRejectedValueOnce(new Error("Test storage unavailable"));
    await syncNow();
    expect(useStore.getState().sync.status).toBe("error");
    expect(useStore.getState().sync.checkedAt).toBeUndefined();
    expect(writes).not.toHaveBeenCalled();
    reads.mockImplementationOnce(async () => {
      mutate(doc => createFolder(doc, "In flight", null, "a").doc, { sync:false });
      await flushSaves();
      return read();
    });
    await syncNow();
    expect(useStore.getState().diskIssue).toBeNull();
    expect(useStore.getState().sync.status).toBe("idle");
    expect(useStore.getState().session?.doc.folders[0]?.name).toBe("In flight");
    expect(writes).toHaveBeenCalledOnce();
  });

  it("keeps the previous provider and its credentials when endpoint verification fails", async () => {
    const p = await fresh();
    updateLocal((state) => ({ ...state, webdav: cfg() }));
    await flushSaves();
    const calls: string[] = [];
    p.http = async (req) => {
      calls.push(req.method + " " + req.url);
      expect(req.headers?.Authorization).toBeUndefined();
      return { status: 200, body: "not Pandora", headers: {} };
    };
    await expect(saveSyncConfig(local)).rejects.toThrow(/протокол/);
    expect(calls).toEqual(["GET https://host.test:9443/prefix/healthz"]);
    expect(useStore.getState().session?.local.webdav).toEqual(cfg());
    p.http = async (req) => req.url.endsWith("/healthz") ? healthy : { status: 401, body: "", headers: {} };
    await expect(saveSyncConfig(local)).rejects.toThrow(/токен/);
    expect(useStore.getState().session?.local.webdav).toEqual(cfg());
  });

  it.each(["missing", "rollback", "replaced", "webdav-missing"] as const)(
    "leaves working credentials intact on a %s snapshot when checking or reconnecting the same destination", async mode => {
      const p = await fresh();
      const dav = mode === "webdav-missing";
      const oldConnection: WebDavConfig = {
        ...(dav ? cfg() : local), lastEtag: '"twelve"', lastSyncAt: "2026-01-01T00:00:00.000Z",
        ...(dav ? {} : { lastRevision: 12 }),
      };
      updateLocal(state => ({ ...state, webdav: oldConnection }));
      await flushSaves();
      const session = useStore.getState().session!;
      const body = JSON.stringify(await sealEnvelope({
        key: session.key, wrap: session.wrap, kind: "sync", payload: { doc: session.doc }, deviceId: "other-device",
      }));
      const write = vi.spyOn(p.vaultFile, "write");
      const calls: string[] = [];
      p.http = async req => {
        calls.push(req.method);
        if (req.url.endsWith("/healthz")) return healthy;
        if (mode.endsWith("missing")) return { status: 404, body: "", headers: healthy.headers };
        return { status: 200, body, headers: { ...healthy.headers, "x-pandora-revision": mode === "rollback" ? "11" : "12", etag: '"different"' } };
      };
      const edited: WebDavConfig = {
        ...(dav ? cfg() : local), password: "replacement-device-token",
        url: dav ? "https://storage.example/" : "https://host.test:9443/prefix/v1/vault/",
      };
      const issue = mode.endsWith("missing") ? /исчезла/ : /не совпадает/;
      await expect(testSyncConnection(edited)).rejects.toThrow(issue);
      await expect(saveSyncConfig(edited)).rejects.toThrow(issue);
      expect(useStore.getState().session).toBe(session);
      expect(write).not.toHaveBeenCalled();
      expect(calls).toEqual(Array(dav ? 2 : 4).fill("GET"));
    },
  );

  it("does not apply old revision metadata to a genuinely new connection", async () => {
    const p = await fresh();
    const previous = { ...local, lastRevision: 12, lastEtag: '"twelve"', lastSyncAt: "2026-01-01T00:00:00.000Z" };
    updateLocal(state => ({ ...state, webdav: previous }));
    await flushSaves();
    p.http = async req => req.url.endsWith("/healthz") ? healthy : { status: 404, headers: healthy.headers, body: "" };
    await expect(testSyncConnection({ ...previous, url: "another.test:9443" })).resolves.toMatch(/Копии пока нет/);
    expect(useStore.getState().session?.local.webdav).toEqual(previous);
  });

  it("sends the token only after anonymous health and reuses the credentialed read for the first sync", async () => {
    const p = await fresh();
    const requests: string[] = [];
    const auth: boolean[] = [];
    p.http = async (req) => {
      requests.push(req.method + " " + new URL(req.url).pathname);
      auth.push(req.headers?.Authorization === "Bearer " + local.password);
      if (req.url.endsWith("/healthz")) return healthy;
      if (req.method === "GET") return { status: 404, body: "", headers: healthy.headers };
      return { status: 201, body: "", headers: { ...healthy.headers, "x-pandora-revision": "1", etag: '"one"' } };
    };
    await saveSyncConfig(local);
    expect(requests).toEqual(["GET /prefix/healthz", "GET /prefix/v1/vault", "PUT /prefix/v1/vault"]);
    expect(auth).toEqual([false, true, true]);
    expect(useStore.getState().session?.local.webdav?.lastRevision).toBe(1);
    expect(useStore.getState().sync.status).toBe("ok");
  });

  it("does not continue a pending handshake after locking the vault", async () => {
    const p = await fresh();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let requests = 0;
    p.http = async () => { requests++; await gate; return healthy; };
    const inFlight = saveSyncConfig(local);
    expect(requests).toBe(1);
    await lock();
    release();
    await expect(inFlight).rejects.toThrow(/Сеанс|заблокировано|изменилось/);
    expect(requests).toBe(1);
    expect(useStore.getState().session).toBeNull();
  });

  it("validates the native URL size and distinct legacy paths before a request", () => {
    expect(validateWebDav({ ...cfg(), url: "https://vault.test/?" })).toMatch(/адреса/);
    expect(validateWebDav({ ...cfg(), url: "https://vault.test:0" })).toMatch(/порт/);
    expect(validateWebDav({ ...cfg(), remotePath: "ф".repeat(900) })).toMatch(/длин/);
    expect(validateWebDav({ ...cfg(), legacyRemotePath: " /vault.v2.pdv ", legacyMerged: false })).toMatch(/разные/);
    expect(validateWebDav({ ...cfg(), legacyRemotePath: " ", legacyMerged: false })).toMatch(/старого/);
    expect(validateWebDav({ ...local, url: "host.test/#" })).toMatch(/адрес/);
  });
});

describe("store sync lifecycle", () => {
  async function pendingSync() {
    const { p } = memoryPlatform();
    setPlatform(p);
    await boot();
    await createVault("Private test stub • 2026");
    updateLocal((local) => ({ ...local, webdav: cfg() }));
    await flushSaves();
    let signal!: () => void, complete!: () => void;
    const started = new Promise<void>((resolve) => { signal = resolve; });
    const gate = new Promise<void>((resolve) => { complete = resolve; });
    const network = vi.fn(async () => { signal(); await gate; return { body: "", status: 404, headers: {} }; });
    p.http = network;
    const sync = syncNow();
    await started;
    return { sync, complete, network, p };
  }

  it("keeps the correct remote-change challenge when both devices changed the master password", async () => {
    const { p } = memoryPlatform();
    setPlatform(p);
    await boot();
    await createVault("Synthetic • local master 2026");
    const active = useStore.getState().session!;
    const params = { m: 19456, t: 2, p: 1 };
    const lastWrap = await wrapFingerprint(await wrapVaultKey(active.key, "previous", params));
    const remote = await wrapVaultKey(active.key, "remote passphrase", params, active.wrap.wrapAt);
    const body = JSON.stringify(await sealEnvelope({ kind: "sync", key: active.key, wrap: remote,
      payload: { doc: active.doc }, deviceId: "second" }));
    const requests: string[] = [];
    p.http = async ({ method }) => {
      requests.push(method);
      return { status: 200, headers: { etag: '"remote-change"' }, body };
    };
    updateLocal(local => ({ ...local, webdav: { ...cfg(), lastWrap } }));
    await flushSaves();
    await syncNow();
    expect(useStore.getState().sync.needsPassword).toBe("changed");
    await syncNow({ password: "previous" });
    expect(useStore.getState().sync).toMatchObject({ status: "error", needsPassword: "changed" });
    expect(useStore.getState().session!.wrap).toEqual(active.wrap);
    await syncNow({ password: "remote passphrase" });
    expect(useStore.getState().sync).toMatchObject({ status: "ok", needsPassword: null });
    expect(useStore.getState().session!.wrap).toEqual(remote);
    expect(requests).toEqual(["GET", "GET", "GET"]);
  });

  async function splitFixture(second = false) {
    const { p, state } = memoryPlatform();
    const master = "Synthetic recovery • paired 8019";
    setPlatform(p);
    await boot();
    await createVault(master);
    const entry = { ...blankEntry("a"), title:"Mixed", password:"demo-account", notes:"unchanged" };
    const source = saveEntry(emptyDoc(), entry, "a");
    const extra = { ...blankEntry("a"), title:"Other common row" };
    if (second) source.entries.push(extra);
    const common = await baseline(source);
    await commitDoc(() => {
      const local = second ? saveEntry(source, { ...extra, title:"Mobile edit" }, "a") : source;
      return saveEntry(local, { ...source.entries[0]!, notes:"mobile-only" }, "a");
    });
    updateLocal(l => ({ ...l, webdav: { ...cfg(), baseline:common, lastEtag:'"1"', lastSyncAt:"2026-01-01T01:00:00.000Z" } }));
    await flushSaves();
    const {key, wrap} = useStore.getState().session!;
    const other = async (notes:string) => JSON.stringify(await sealEnvelope({ kind:"sync", key, wrap, deviceId:"b",
      payload:{doc:saveEntry(source, {...source.entries[0]!, notes}, "b")} }));
    let body = await other("office-only"), revision = 2, fail = true;
    const writes:string[] = [];
    p.http = async req => {
      if (req.method === "PUT") {
        writes.push(req.body!);
        body = req.body!;
        revision++;
        if (fail) throw new Error("Transport closed");
      }
      return { status:req.method === "PUT" ? 204 : 200, body, headers:{etag:'"' + revision + '"'} };
    };
    await syncNow();
    expect(useStore.getState().conflicts?.items[0]?.fields).toEqual(["notes"]);
    return { p, state, master, writes, extra, decisions:[{ id:entry.id, take:{}, keepBoth:true }],
      advance: async (edit: (doc:VaultDoc) => VaultDoc) => {
        const previous = await openEnvelope(parseEnvelope(body), key) as {doc:VaultDoc};
        const doc = edit(previous.doc);
        body = JSON.stringify(await sealEnvelope({ kind:"sync", key, wrap, deviceId:"b", payload:{doc} }));
        revision++;
        return doc;
      },
      acknowledge:() => { fail = false; }, newer:async () => { body = await other("office-later"); revision++; } };
  }

  async function removalFixture() {
    const { p, state } = memoryPlatform();
    p.kind = "electron";
    setPlatform(p);
    await boot();
    const master = "Synthetic archived removal • 4169";
    await createVault(master);
    const original = { ...blankEntry("desk"), title: "QA account", password: "  synthetic only  " };
    const source = saveEntry(emptyDoc(), original, "desk");
    const local = saveEntry(source, { ...source.entries[0]!, notes: "pending note from desktop" }, "desk");
    await commitDoc(() => local);
    const common = await baseline(source);
    updateLocal(l => ({...l, webdav: { ...cfg(), baseline: common, lastEtag:'"1"', lastSyncAt: "2026-03-02T01:00:00.000Z" }}));
    await flushSaves();
    const {key, wrap} = useStore.getState().session!;
    const gone = purgeEntries(trashEntry(source, original.id, "phone"), [original.id]);
    const body = JSON.stringify(await sealEnvelope({ kind:"sync", key, wrap, deviceId:"phone", payload:{doc:gone} }));
    const requests: string[] = [];
    p.http = async req => {
      requests.push(req.method);
      return {status: 200, body, headers: {etag:'"2"'}};
    };
    const protectedCopies: string[] = [];
    const write = p.vaultFile.write;
    const disk = { available: true };
    p.vaultFile.write = async (text, preserve, expected) => {
      if (preserve) {
        if (!disk.available) throw new Error("Не удалось сохранить копию");
        protectedCopies.push(state.vault!);
      }
      await write(text, preserve, expected);
    };
    return { state, before: state.vault, local, disk, protectedCopies, master, requests };
  }

  it("keeps a recovery point for a local offline edit before adopting a remote deletion, including silent sync", async () => {
    const old = await removalFixture();
    await syncNow({ silent: true });
    expect(useStore.getState().sync.status).toBe("ok");
    expect(useStore.getState().session?.doc.entries).toHaveLength(0);
    expect(useStore.getState().session?.doc.tombstones).toHaveLength(1);
    expect(useStore.getState().toasts.at(-1)?.text).toMatch(/удалено.*копи/i);
    expect(old.protectedCopies).toEqual([old.before]);
    expect(await previewArchive(old.protectedCopies[0]!, old.master)).toEqual(old.local);
    await syncNow({ silent: true });
    expect(old.requests).toEqual(["GET", "GET"]);
    expect(old.protectedCopies).toHaveLength(1);
  });

  it("cannot adopt a remote removal when the protected history write fails; retry preserves the previous file", async () => {
    const old = await removalFixture();
    old.disk.available = false;
    await syncNow();
    expect(useStore.getState().sync.status).toBe("error");
    expect(old.state.vault).toBe(old.before);
    expect(useStore.getState().session?.doc).toEqual(old.local);
    old.disk.available = true;
    await syncNow();
    expect(useStore.getState().sync.status).toBe("ok");
    expect(old.protectedCopies).toEqual([old.before]);
    expect(useStore.getState().session?.doc.entries).toHaveLength(0);
  });

  it("protects the local side before replacing a field by an explicit choice", async () => {
    const { p, decisions, acknowledge } = await splitFixture();
    acknowledge();
    const writes = vi.spyOn(p.vaultFile, "write");
    await resolveSync([{ id: decisions[0]!.id, take: { notes: "remote" } }]);
    expect(useStore.getState().sync.status).toBe("ok");
    expect(useStore.getState().session?.doc.entries[0]!.notes).toBe("office-only");
    expect(writes.mock.calls.at(-1)?.[1]).toBe(true);
  });

  it("does not publish a manual choice if its recovery checkpoint cannot be saved", async () => {
    const {p, state, writes, decisions} = await splitFixture();
    const before = state.vault;
    vi.spyOn(p.vaultFile, "write").mockRejectedValueOnce(new Error("No room for local save"));
    await resolveSync(decisions);
    expect(writes).toEqual([]);
    expect(useStore.getState().sync.status).toBe("error");
    expect(state.vault).toBe(before);
    expect(useStore.getState().session?.local.webdav?.pendingPublish).toBeUndefined();
    expect(useStore.getState().conflicts?.items[0]?.fields).toEqual(["notes"]);
  });

  it("uses a verified local receipt after the server accepted a choice but final local save failed", async () => {
    const {p, writes, decisions, acknowledge, master} = await splitFixture();
    acknowledge();
    const save = p.vaultFile.write;
    vi.spyOn(p.vaultFile, "write").mockImplementationOnce(save).mockRejectedValueOnce(new Error("Disk full"));
    await resolveSync(decisions);
    expect(writes).toHaveLength(1);
    expect(useStore.getState().sync.status).toBe("error");
    expect(useStore.getState().session?.local.webdav?.pendingPublish?.snapshot)
      .toBe(createHash("sha256").update(writes[0]!).digest("hex"));
    expect(useStore.getState().session?.doc.entries).toHaveLength(1);
    await lock();
    await boot();
    await unlockWithPassword(master);
    await syncNow();
    expect(useStore.getState().sync.status).toBe("ok");
    expect(useStore.getState().session?.doc.entries.map(e => e.notes).sort()).toEqual(["mobile-only", "office-only"]);
    expect(useStore.getState().session?.local.webdav?.pendingPublish).toBeUndefined();
    expect(writes).toHaveLength(1);
  });

  it("keeps its committed receipt across token rotation and does not trust editable receipt fields", async () => {
    const {decisions, writes} = await splitFixture();
    await resolveSync(decisions);
    const config = useStore.getState().session!.local.webdav!;
    expect(config.pendingPublish).toBeDefined();
    expect(useStore.getState().conflicts).toBeNull();
    expect(useStore.getState().sync.message).toMatch(/подтвердить отправку/);
    await saveSyncConfig({ ...config, password:"renewed", pendingPublish:{source:"0".repeat(64), snapshot:"1".repeat(64)} });
    const restored = useStore.getState().session!;
    expect(useStore.getState().sync.status).toBe("ok");
    expect(restored.doc.entries).toHaveLength(2);
    expect(restored.local.webdav?.password).toBe("renewed");
    expect(restored.local.webdav?.pendingPublish).toBeUndefined();
    expect(writes).toHaveLength(1);
  });

  it("does not claim no changes when only server settings or folders arrived", async () => {
    const {p} = memoryPlatform();
    setPlatform(p);
    await boot();
    await createVault("Fixture for folder status • 8791");
    const {key, wrap} = useStore.getState().session!;
    const remote = createFolder(emptyDoc(), "New", null, "b").doc;
    const body = JSON.stringify(await sealEnvelope({kind:"sync", key, wrap, deviceId:"b", payload:{doc:remote}}));
    p.http = async () => ({status:200, headers:{etag:'"2"'}, body});
    updateLocal(l => ({...l, webdav:{...cfg(), lastEtag:'"1"'}}));
    await flushSaves();
    await syncNow();
    expect(useStore.getState().session?.doc.folders[0]?.name).toBe("New");
    expect(useStore.getState().toasts.at(-1)?.text).toBe("Синхронизация завершена");
    await syncNow();
    expect(useStore.getState().toasts.at(-1)?.text).toBe("Синхронизировано, изменений нет");
  });

  it("recognises the exact approved split in a later authenticated snapshot without granting the rest of the snapshot priority", async () => {
    const { decisions, writes, acknowledge, advance } = await splitFixture();
    await resolveSync(decisions);
    expect(writes).toHaveLength(1);
    const pending = useStore.getState().session!.local.webdav!.pendingPublish!;
    expect(JSON.stringify(pending)).not.toMatch(/office-only|mobile-only|demo-account|Mixed/);
    acknowledge();
    const agreed = await advance(doc => saveEntry(doc, { ...blankEntry("other"), title:"New unrelated record" }, "other"));
    await syncNow();
    const current = useStore.getState();
    expect(current.sync.status).toBe("ok");
    expect(current.conflicts).toBeNull();
    expect(current.session!.local.webdav?.pendingPublish).toBeUndefined();
    expect(current.session!.doc.entries.map(e => e.id).sort()).toEqual(agreed.entries.map(e => e.id).sort());
    expect(current.toasts.at(-1)?.text).toContain("Оба варианта уже сохранены");
    expect(writes).toHaveLength(1);
  });

  it("still asks about another unresolved row when an authenticated pair has already arrived", async () => {
    const { decisions, writes, acknowledge, advance, extra } = await splitFixture(true);
    await resolveSync(decisions);
    acknowledge();
    const agreed = await advance(doc => {
      const row = doc.entries.find(e => e.id === extra.id)!;
      expect(row.title).toBe("Mobile edit");
      return saveEntry(doc, { ...row, title:"Peer edit" }, "peer");
    });
    await syncNow();
    const pending = useStore.getState().conflicts?.items;
    expect(pending).toHaveLength(1);
    expect(pending![0]).toMatchObject({ id:extra.id, fields:["title"], local:{title:"Mobile edit"}, remote:{title:"Peer edit"} });
    expect(writes).toHaveLength(1);
    await resolveSync([{ id:extra.id, take:{title:"local"} }]);
    const done = useStore.getState();
    expect(done.sync.status).toBe("ok");
    expect(done.session!.doc.entries.map(e => e.id).sort()).toEqual(agreed.entries.map(e => e.id).sort());
    expect(done.session!.doc.entries.find(e => e.id === extra.id)?.title).toBe("Mobile edit");
    expect(writes).toHaveLength(2);
  });

  it.each(["changed original", "changed copy", "missing copy", "later local edit"] as const)(
    "keeps the ordinary comparison if a pending split cannot be confirmed (%s)", async variation => {
      const { decisions, writes, acknowledge, advance } = await splitFixture();
      await resolveSync(decisions);
      const original = decisions[0]!.id;
      acknowledge();
      await advance(doc => {
        const copy = doc.entries.find(e => e.id !== original)!;
        if (variation === "missing copy") return purgeEntries(doc, [copy.id]);
        if (variation === "later local edit") return doc;
        const target = variation === "changed original" ? doc.entries.find(e => e.id === original)! : copy;
        return saveEntry(doc, { ...target, title:"Changed" }, "peer");
      });
      if (variation === "later local edit")
        await commitDoc(doc => saveEntry(doc, { ...blankEntry("phone"), title:"New while offline" }, "phone"));
      await syncNow();
      expect(useStore.getState().sync.status).toBe("error");
      expect(useStore.getState().conflicts?.items[0]?.fields).toContain("notes");
      expect(writes).toHaveLength(1);
    });

  it.each(["source", "snapshot"] as const)("does not replay a lost response against another %s", async mode => {
    const {decisions, writes, newer, acknowledge} = await splitFixture();
    await resolveSync(decisions);
    expect(writes).toHaveLength(1);
    expect(useStore.getState().session?.local.webdav?.pendingPublish).toBeDefined();
    acknowledge();
    if (mode === "source")
      await commitDoc(doc => saveEntry(doc, {...doc.entries[0]!, notes:"later-local"}, "a"));
    else await newer();
    await syncNow();
    expect(useStore.getState().sync.status).toBe("error");
    expect(useStore.getState().conflicts?.items[0]).toMatchObject({fields:["notes"],
      local:{ notes:mode === "source" ? "later-local" : "mobile-only" },
      remote:{ notes:mode === "snapshot" ? "office-later" : "office-only" }});
    expect(writes).toHaveLength(1);
    expect(useStore.getState().session?.doc.entries).toHaveLength(1);
  });

  it("checks the local vault before publishing and stops on an unavailable disk", async () => {
    const { sync, complete, network, p } = await pendingSync();
    vi.spyOn(p.vaultFile, "read").mockRejectedValueOnce(new Error("Local storage unavailable"));
    complete();
    await sync;
    expect(network).toHaveBeenCalledOnce();
    expect(useStore.getState().sync.status).toBe("error");
    expect(useStore.getState().session?.local.webdav?.lastSyncAt).toBeNull();
  });

  it("does not leave sync stuck in progress when a simultaneous password change cannot be saved", async () => {
    const { sync, complete, network, p } = await pendingSync();
    const wrap = useStore.getState().session?.wrap;
    vi.spyOn(p.vaultFile, "write").mockRejectedValueOnce(new Error("Disk full"));
    try {
      await expect(changeMasterPassword("Private test stub • 2026", "Other synthetic lid • 2027")).rejects.toThrow(/Disk full/);
    } finally {
      complete();
      await sync;
    }
    expect(network).toHaveBeenCalledOnce();
    expect(useStore.getState().session?.wrap).toBe(wrap);
    expect(useStore.getState().sync.status).toBe("idle");
  });

  it("does not transmit, re-enable sync or resurrect credentials after disconnect", async () => {
    const { sync, complete, network } = await pendingSync();
    updateLocal((local) => ({ ...local, webdav: null }));
    complete();
    await sync;
    expect(network).toHaveBeenCalledOnce();
    expect(useStore.getState().sync.status).toBe("off");
    expect(useStore.getState().session!.local.webdav).toBeNull();
  });

  it("does not overwrite a user edit made during a read", async () => {
    const { sync, complete, network } = await pendingSync();
    mutate((doc) => saveEntry(doc, { ...blankEntry("a"), title: "Last change" }, "a"));
    complete();
    await sync;
    expect(network).toHaveBeenCalledOnce();
    expect(useStore.getState().session?.doc.entries[0]?.title).toBe("Last change");
  });

  it("masks the UI immediately on lock and ignores late responses", async () => {
    const { sync, complete, network } = await pendingSync();
    const locking = lock();
    expect(useStore.getState().session).toBeNull();
    complete();
    await Promise.all([locking, sync]);
    expect(network).toHaveBeenCalledOnce();
    expect(useStore.getState().phase).toBe("locked");
    expect(useStore.getState().sync.status).toBe("off");
  });
});

it("receives into the device without publishing its own edits, then sends explicitly", async () => {
  const { input, seal } = await fixture();
  const remote = saveEntry(emptyDoc(), { ...blankEntry("b"), title:"Cloud" }, "b");
  input.doc = saveEntry(input.doc, { ...blankEntry("a"), title:"Phone" }, "a");
  const body = await seal(remote);
  const methods:string[] = [];
  input.platform.http = async req => {
    methods.push(req.method);
    return { status:200, headers:{etag:'"1"'}, body };
  };
  const result = await runSync({...input, direction:"receive"});
  expect(methods).toEqual(["GET"]);
  if (result.kind !== "done") throw Error(result.kind);
  expect(result.doc.entries.map(e=>e.title).sort()).toEqual(["Cloud","Phone"]);
  expect(result.config.pendingChanges).toBe(true);
  expect(result.config.baseline).toEqual(await baseline(remote));
  await expect(runSync({...input, direction:"send"})).rejects.toThrow();
  expect(methods).toEqual(["GET","GET"]);
  const sent = await runSync({...input, doc:result.doc, config:result.config, direction:"send"});
  expect(sent).toMatchObject({kind:"done",uploaded:true});
  expect(methods).toEqual(["GET","GET","GET","PUT"]);
  input.key.destroy();
});
