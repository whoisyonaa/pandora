// @vitest-environment node
import { readFileSync, existsSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { loopbackTLS } from "./loopback";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { oldArchive, previousEntryPassword, previousMaster } from "../../src/test/compatibility";
import { createWebDav } from "../../src/app/webdav";
import { openVerified, openEnvelope, parseEnvelope, VaultKey, wrapVaultKey, unlockEnvelope } from "../../src/core/crypto";
import { appendCodes, markCodeUsed, restoreCopies, saveRule, saveCollection } from "../../src/core/features";
import { DEFAULT_PASSWORD } from "../../src/core/generator";
import { writeVerified } from "../../src/app/persistence";
import { filterEntries } from "../../src/core/search";
import { blankEntry, createFolder, defaultLocal, deleteFolder, emptyDoc, folderPath, purgeEntries, renameFolder, saveEntry, trashEntry } from "../../src/core/vault";
import { inspectConnection, runSync, type SyncInput, type SyncOutcome } from "../../src/app/sync";
import { boot, commitDoc, createVault, lock, previewArchive, resolveSync, restoreArchive, resumeSync, saveSyncConfig, setPin, syncNow,
  unlockWithPassword, unlockWithPin, useStore } from "../../src/app/store";
import { setPlatform } from "../../src/platform";
import { vaultRevision } from "../../src/core/bytes";
import { memoryPlatform } from "../../src/test/memoryPlatform";
import type { HttpRequest, HttpResponse, Platform } from "../../src/platform/types";

const repo = resolve(process.env.PANDORA_SERVER_DIR || "pandora-local-server");
const cli = join(repo, "server.mjs");
let tls: ReturnType<typeof loopbackTLS>;
let dir: string, keyFile: string, cert: string;
const invoke = (...args: string[]) => execFileSync(process.execPath, [cli, ...args, "--data", dir], { encoding: "utf8", windowsHide: true }).trim();
const secret = "Only synthetic • E2E 12-marble";
const nextPassword = "Only synthetic • E2E 96-fern";
const sentinels = ["LOCAL_SENTINEL:Octopus-Blanket-083", "SYNTHETIC:Crane-711-entry"];
let server: ChildProcess;
let port = 0;
const logs: string[] = [];
const traces: string[] = [];
let saved: string[] = [];
let raceCount = 0;
let tokenA: string, tokenB: string;

async function start() {
  server = spawn(process.execPath, [cli, "serve", "--data", dir, "--host", "127.0.0.1", "--port", String(port), "--cert", cert, "--key", keyFile], { windowsHide: true });
  server.stderr!.on("data", (chunk) => logs.push(chunk.toString()));
  server.stdout!.on("data", (chunk) => logs.push(chunk.toString()));
  const [chunk] = await once(server.stdout!, "data", { signal: AbortSignal.timeout(10000) });
  const info = JSON.parse(chunk.toString());
  expect(info.tls).toBe(true);
  expect(info.host).toBe("127.0.0.1");
  port = info.port;
}
async function stop() {
  if (!server || server.exitCode !== null || server.signalCode) return;
  const exited = once(server, "exit");
  server.kill("SIGTERM");
  await exited;
}

async function http(req: HttpRequest): Promise<HttpResponse> {
  const health = new URL(req.url).pathname === "/healthz";
  if (health && (req.method !== "GET" || req.body || Object.keys(req.headers).some(k => k.toLowerCase() === "authorization")))
    throw new Error("Expected an anonymous health probe");
  traces.push(req.method + (health ? " health" : " vault"));
  const response = await tls.send(req, port, health ? "/healthz" : "/v1/vault");
  if (response.status === 412) raceCount++;
  if (req.method === "PUT" && response.status < 300) saved.push(req.body!);
  return response;
}

async function device(deviceId: string, token: string): Promise<SyncInput> {
  const key = VaultKey.generate();
  const wrap = await wrapVaultKey(key, secret);
  const platform = memoryPlatform().p;
  platform.http = http;
  return {
    platform, deviceId, key, wrap, doc: emptyDoc(),
    config: { provider: "local", url: "127.0.0.1:" + port, username: "", password: token, remotePath: "v1/vault",
      legacyRemotePath: null, legacyMerged: true, lastSyncAt: null, lastEtag: null },
  };
}

function accept(client: SyncInput, result: SyncOutcome): Extract<SyncOutcome, { kind: "done" }> {
  if (result.kind !== "done") throw new Error("Expected completion but got " + result.kind);
  if (result.key !== client.key) client.key.destroy();
  Object.assign(client, { key: result.key, wrap: result.wrap, config: result.config, doc: result.doc });
  return result;
}
function edit(client: SyncInput, patch: object) {
  client.doc = saveEntry(client.doc, { ...client.doc.entries[0]!, ...patch }, client.deviceId);
}

function diskClient() {
  const local = memoryPlatform();
  // Independent temporary on-disk client files. No real installation or profile.
  const path = join(tls.dir, "synthetic-device.pdv");
  const write = (value: string) => {
    writeFileSync(path + ".tmp", value, { mode: 0o600, flag: "wx", flush: true });
    renameSync(path + ".tmp", path);
  };
  local.p.vaultFile.read = async () => existsSync(path) ? readFileSync(path, "utf8") : null;
  local.p.vaultFile.write = async (text, _keep, expected) => {
    const before = await local.p.vaultFile.read();
    if (await vaultRevision(before) !== expected || await local.p.vaultFile.read() !== before)
      throw new Error("Changed synthetic client revision");
    write(text);
  };
  local.p.http = http;
  setPlatform(local.p);
  return { local, path };
}

beforeEach(async () => {
  if (!existsSync(cli)) throw new Error("The standalone pandora-local-server source is missing");
  tls = loopbackTLS();
  dir = join(tls.dir, "server");
  ({ keyFile, cert } = tls);
  port = 0; raceCount = 0;
  traces.length = 0; logs.length = 0; saved = [];
  invoke("init");
  tokenA = invoke("issue");
  tokenB = invoke("issue");
  await start();
});

afterEach(async () => {
  if (useStore.getState().session) await lock();
  await stop();
  tls?.dispose();
});

describe("client ↔ real TLS Local Server CLI", () => {
  it("reads a 1.0 sync snapshot as-is, binds on edit and opens the new ciphertext on the second device", async () => {
    const a = await device("first", tokenA), b = await device("second", tokenB);
    try {
      const client = createWebDav(a.platform, a.config);
      await client.put(a.config.remotePath, oldArchive("sync"), null, true);
      expect(await runSync(a)).toMatchObject({ kind: "needs-password", reason: "foreign" });
      expect(accept(a, await runSync({ ...a, password: previousMaster })).uploaded).toBe(false);
      expect(saved).toHaveLength(1);
      expect((await openVerified(parseEnvelope(saved[0]!), a.key)).bound).toBe(false);
      const entry = a.doc.entries.find(e => e.id === "qa-v1-main")!;
      expect(entry.password).toBe(previousEntryPassword);
      a.doc = saveEntry(a.doc, { ...entry, favorite: false }, a.deviceId);
      expect(accept(a, await runSync(a)).uploaded).toBe(true);
      expect((await openVerified(parseEnvelope(saved[1]!), a.key)).bound).toBe(true);
      expect(accept(b, await runSync({ ...b, password: previousMaster })).uploaded).toBe(false);
      expect(b.doc.entries.find(e => e.id === entry.id)).toMatchObject({
        favorite: false, password: previousEntryPassword, passwordHistory: entry.passwordHistory,
      });
      expect(b.doc.tombstones).toEqual(a.doc.tombstones);
      expect(saved).toHaveLength(2);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ event: "verified", checked: 2, latest: 2 });
      for (const plain of [previousMaster, previousEntryPassword, entry.title]) {
        expect(saved.some(file => file.includes(plain))).toBe(false);
        expect(logs.some(log => log.includes(plain))).toBe(false);
      }
    } finally { a.key.destroy(); b.key.destroy(); }
  });

  it("pairs two vaults, merges offline edits, resolves conflicts, persists one-time use and rotates the master password", async () => {
    const a = await device("desktop", tokenA), b = await device("android", tokenB);
    const entry = { ...blankEntry("desktop"), title: sentinels[1]!, username: "test", password: sentinels[0]!, backupCodes: appendCodes([], "fake-code-1\nfake-code-2") };
    a.doc = saveEntry(a.doc, entry, "desktop");
    a.doc = saveRule(a.doc, "microsoft.com", { ...DEFAULT_PASSWORD, length: 28, allowedSymbols: "!@" }, a.deviceId);
    a.doc = saveCollection(a.doc, { name: "Studio", query: "", scope: "login", folderId: null, tag: "", untagged: true }, a.deviceId);
    const preflight = await inspectConnection(a.platform, a.config, () => {});
    expect(preflight.snapshot).toBeNull();
    expect(accept(a, await runSync({ ...a, preflight })).uploaded).toBe(true);
    expect(traces).toEqual(["GET health", "GET vault", "PUT vault"]);
    expect(a.config.lastRevision).toBe(1);
    expect((await runSync(b)).kind).toBe("needs-password");
    const paired = accept(b, await runSync({ ...b, password: secret }));
    expect(paired.keyReplaced).toBe(true);
    expect(paired.uploaded).toBe(false);
    expect(b.doc.generatorRules?.[0]?.options.allowedSymbols).toBe("!@");
    expect(b.doc.collections?.[0]?.name).toBe("Studio");
    expect(accept(a, await runSync(a)).uploaded).toBe(false);

    await stop();
    edit(a, { notes: "Desktop note" });
    edit(b, { username: "android name" });
    await expect(runSync(a)).rejects.toMatchObject({ status: 0 });
    await start();
    accept(a, await runSync(a));
    accept(b, await runSync(b));
    expect(b.doc.entries[0]).toMatchObject({ notes: "Desktop note", username: "android name" });
    accept(a, await runSync(a));

    edit(a, { notes: "a", tags: ["inbox"] });
    edit(b, { notes: "b", tags: ["phone"] });
    accept(a, await runSync(a));
    const conflict = await runSync(b);
    if (conflict.kind !== "conflict") throw new Error("Expected field-by-field comparison");
    expect(conflict.items[0]?.fields).toEqual(["notes", "tags"]);
    const decisions = { etag: conflict.etag, items: [{ id: entry.id, take: { notes: "remote" as const, tags: "local" as const } }] };
    // Another valid edit arrives while the conflict sheet is open. Never
    // apply the earlier confirmation to a value the person hasn't compared.
    edit(a, { notes: "a revised" });
    accept(a, await runSync(a));
    const before = saved.length;
    const refresh = await runSync({ ...b, decisions });
    if (refresh.kind !== "conflict") throw new Error("Expected fresh comparison");
    expect(refresh.etag).not.toBe(decisions.etag);
    expect(refresh.items[0]?.remote.notes).toBe("a revised");
    expect(saved).toHaveLength(before);
    accept(b, await runSync({ ...b, decisions: { ...decisions, etag: refresh.etag } }));
    accept(a, await runSync(a));
    expect(a.doc.entries[0]).toMatchObject({ notes: "a revised", tags: ["phone"] });
    a.doc = markCodeUsed(a.doc, entry.id, entry.backupCodes[0]!.id, a.deviceId);
    edit(b, { url: "microsoft.com" });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let arrived = 0;
    const racing: Platform["http"] = async (req) => {
      const res = await http(req);
      if (req.method === "GET" && ++arrived <= 2) {
        if (arrived === 2) release();
        await gate;
      }
      return res;
    };
    a.platform.http = b.platform.http = racing;
    const [r1, r2] = await Promise.all([runSync(a), runSync(b)]);
    accept(a, r1); accept(b, r2);
    expect(raceCount).toBeGreaterThan(0);
    a.platform.http = b.platform.http = http;
    accept(a, await runSync(a));
    accept(b, await runSync(b));
    expect(b.doc.entries[0]?.backupCodes?.[0]?.usedAt).toBeTruthy();
    expect(a.doc.entries[0]?.url).toBe("microsoft.com");
    expect(accept(a, await runSync(a)).uploaded).toBe(false);

    a.wrap = await wrapVaultKey(a.key, nextPassword, undefined, a.wrap.wrapAt);
    expect(accept(a, await runSync(a)).uploaded).toBe(true);
    expect(accept(b, await runSync(b)).passwordChangedElsewhere).toBe(true);
    const remote = parseEnvelope(saved.at(-1)!);
    await expect(unlockEnvelope(remote, secret)).rejects.toThrow();
    const current = await unlockEnvelope(remote, nextPassword);
    current.key.destroy();
    expect(Object.keys(await openEnvelope(remote, b.key) as object)).toEqual(["doc"]);
    expect(saved.every((body) => parseEnvelope(body).kind === "sync")).toBe(true);
    expect([...saved, ...logs].some((row) => [tokenA, tokenB, ...sentinels, secret, nextPassword].some((value) => row.includes(value)))).toBe(false);
    expect(JSON.parse(invoke("verify"))).toEqual({ event: "verified", checked: saved.length, oldest: 1, latest: saved.length });
    expect(JSON.parse(invoke("revoke", "--id", tokenB.slice(5, 21)))).toEqual({ event: "revoked" });
    await expect(runSync(b)).rejects.toMatchObject({ status: 401 });
    const replacement = invoke("issue");
    b.config = { ...b.config, password: replacement };
    const reauthorized = await inspectConnection(b.platform, b.config, () => {});
    expect(accept(b, await runSync({ ...b, preflight: reauthorized })).uploaded).toBe(false);
    expect(b.config.lastRevision).toBe(a.config.lastRevision);
    expect([...saved, ...logs].some(row => row.includes(replacement))).toBe(false);
    const copy = JSON.parse(invoke("backup"));
    const file = readFileSync(join(dir, "backups", copy.name), "utf8");
    expect(file).toBe(saved.at(-1));
    const archive = await unlockEnvelope(parseEnvelope(file), nextPassword);
    archive.key.destroy();
    a.key.destroy();
    b.key.destroy();
  }, 90_000);

  it("keeps same-named folders, memberships and a saved filter intact through first pairing and a rename", async () => {
    const desk = await device("desk",tokenA), phone = await device("phone",tokenB);
    try {
      const first = createFolder(emptyDoc(),"Проект",null,"desk");
      const second = createFolder(first.doc,"Проект",null,"desk");
      const owners = [first.folder.id,second.folder.id];
      const records = owners.map((key,i) => ({...blankEntry("desk",key),title:"Folder sample " + i}));
      desk.doc = saveCollection({...second.doc,entries:records}, {name:"Second",id:"two",scope:"folder",
        tag:"",query:"",untagged:false,folderId:owners[1]!}, "desk");
      accept(desk, await runSync(desk));
      const paired = accept(phone, await runSync({...phone,password:secret}));
      expect(paired.doc.folders).toHaveLength(2);
      expect(paired.uploaded).toBe(false);
      expect(saved).toHaveLength(1);
      phone.doc = renameFolder(phone.doc,owners[1]!,"Второй проект","phone");
      accept(phone,await runSync(phone));
      await stop();
      await start();
      accept(desk,await runSync(desk));
      for (const client of [desk,phone]) {
        expect(new Set(client.doc.folders.map(f => f.id))).toEqual(new Set(owners));
        expect(client.doc.folders.find(f => f.id === owners[1])?.name).toBe("Второй проект");
        expect(filterEntries(client.doc,{kind:"smart",id:"two"},"","title").map(row => row.id)).toEqual([records[1]!.id]);
      }
      expect(saved).toHaveLength(2);
    } finally { desk.key.destroy(); phone.key.destroy(); }
  });

  it("converges matching offline folder trees and smart filters before keeping two genuine moves", async () => {
    const desk = await device("desk", tokenA), phone = await device("phone", tokenB);
    const entry = { ...blankEntry("desk"), title: sentinels[1]!, password: sentinels[0]! };
    const makePath = (client: SyncInput, first: boolean) => {
      const parent = createFolder(client.doc, first ? "Счёт" : "СЧЕТ", null, client.deviceId);
      const child = createFolder(parent.doc, first ? "Сервисы" : "сервисы", parent.folder.id, client.deviceId);
      const stamp = first ? "2024-01-01T01:00:00.000Z" : "2024-02-01T01:00:00.000Z";
      client.doc = { ...child.doc, folders: child.doc.folders.map(f => ({ ...f, createdAt: stamp })) };
      return child.folder.id;
    };
    try {
      desk.doc = saveEntry(desk.doc, entry, desk.deviceId);
      accept(desk, await runSync(desk));
      expect(accept(phone, await runSync({ ...phone, password:secret })).uploaded).toBe(false);
      await stop();
      const canonical = makePath(desk, true), alternate = makePath(phone, false);
      edit(desk, {folderId:canonical, favorite:true});
      edit(phone, {folderId:alternate, username:"shared-fixture"});
      phone.doc = saveCollection(phone.doc, {name:"Linked folder", query:"", scope:"folder", folderId:alternate,
        tag:"", untagged:false}, phone.deviceId);
      await start();
      accept(desk, await runSync(desk));
      const paired = accept(phone, await runSync(phone));
      expect(paired.config.lastRevision).toBe(3);
      expect(accept(desk, await runSync(desk)).uploaded).toBe(false);
      for (const client of [desk, phone]) {
        expect(client.doc.folders).toHaveLength(2);
        expect(client.doc.entries[0]).toMatchObject({folderId:canonical, favorite:true, username:"shared-fixture"});
        const filter = client.doc.collections![0]!;
        expect(filter.folderId).toBe(canonical);
        expect(filterEntries(client.doc, {kind:"smart",id:filter.id}, "", "updated").map(e => e.id)).toEqual([entry.id]);
      }
      const a = createFolder(desk.doc, "Personal", null, desk.deviceId);
      const b = createFolder(phone.doc, "Travel", null, phone.deviceId);
      desk.doc = a.doc;
      phone.doc = b.doc;
      edit(desk, {folderId:a.folder.id, notes:"desk-only-note"});
      edit(phone, {folderId:b.folder.id, notes:"phone-only-note"});
      accept(desk, await runSync(desk));
      const review = await runSync(phone);
      if (review.kind !== "conflict") throw new Error("Two different destination folders require a choice");
      expect(review.items[0]?.fields).toEqual(["notes", "folderId"]);
      expect(review.items[0]?.folders).toEqual({ local:"Travel", remote:"Personal" });
      expect(saved).toHaveLength(4);
      accept(phone, await runSync({ ...phone, decisions:{ etag:review.etag, items:[{id:entry.id, take:{}, keepBoth:true}] } }));
      for (const client of [desk, phone, desk]) {
        expect(accept(client, await runSync(client)).uploaded).toBe(false);
        expect(client.doc.entries).toHaveLength(2);
        expect(client.doc.entries.find(e => e.notes === "desk-only-note")?.folderId).toBe(a.folder.id);
        expect(client.doc.entries.find(e => e.notes === "phone-only-note")?.folderId).toBe(b.folder.id);
        expect(filterEntries(client.doc, {kind:"smart", id:client.doc.collections![0]!.id}, "", "updated")).toHaveLength(0);
      }
      expect(saved).toHaveLength(5);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ event:"verified", checked:5, latest:5 });
      const hidden = [secret, tokenA, tokenB, ...sentinels, "shared-fixture", "phone-only-note", "desk-only-note", "Linked folder", "Сервисы"];
      expect([...saved, ...logs].some(row => hidden.some(value => row.includes(value)))).toBe(false);
    } finally { desk.key.destroy(); phone.key.destroy(); }
  });

  it("does not publish a disconnected password over the server based on a later timestamp alone", async () => {
    const desk = await device("desk",tokenA), phone = await device("phone",tokenB);
    const fresh = phone.config;
    try {
      desk.doc = saveEntry(desk.doc, { ...blankEntry("desk"), title:"Offline device", password:sentinels[0]! }, "desk");
      accept(desk, await runSync(desk));
      accept(phone, await runSync({...phone,password:secret}));
      desk.wrap = await wrapVaultKey(desk.key, nextPassword, undefined, desk.wrap.wrapAt);
      accept(desk, await runSync(desk));
      phone.config = fresh;
      phone.wrap = await wrapVaultKey(phone.key, "Unlinked synthetic • 07", undefined, "2051-01-02T00:00:00.000Z");
      const pending = await runSync(phone);
      expect(pending.kind).toBe("needs-password");
      expect(saved).toHaveLength(2);
      expect(phone.config.lastWrap).toBeUndefined();
      await stop();
      await start();
      const confirmed = accept(phone, await runSync({...phone,password:nextPassword}));
      expect(confirmed.uploaded).toBe(false);
      expect(confirmed.passwordChangedElsewhere).toBe(true);
      expect(confirmed.config.lastRevision).toBe(2);
      expect(confirmed.config.lastWrap).toBe(desk.config.lastWrap);
      expect(accept(desk, await runSync(desk)).uploaded).toBe(false);
      expect(saved).toHaveLength(2);
      expect(JSON.parse(invoke("verify"))).toMatchObject({event:"verified", checked:2, latest:2});
    } finally { desk.key.destroy(); phone.key.destroy(); }
  });

  it("keeps intentional edits and removals when an earlier snapshot came from a faster clock", async () => {
    const a = await device("desktop", tokenA), b = await device("phone", tokenB);
    try {
      const folder = createFolder(a.doc, "Original", null, a.deviceId);
      const entry = { ...blankEntry(a.deviceId, folder.folder.id), title: "Original" };
      a.doc = saveEntry(folder.doc, entry, a.deviceId);
      a.doc = saveRule(a.doc, "office.test", { ...DEFAULT_PASSWORD, length: 27 }, a.deviceId);
      a.doc = saveCollection(a.doc, { name:"Earlier", query:"", scope:"login", tag:"", untagged:true, folderId:null }, a.deviceId);
      // Use synthetic document metadata only; neither system clock changes.
      for (const row of [a.doc.entries[0]!, a.doc.folders[0]!, a.doc.generatorRules![0]!, a.doc.collections![0]!])
        row.updatedAt = "2051-01-01T10:15:20.000Z";
      accept(a, await runSync(a));
      accept(b, await runSync({ ...b, password:secret }));
      b.doc = renameFolder(b.doc, folder.folder.id, "Revised", b.deviceId);
      b.doc = saveRule(b.doc, "office.test", { ...DEFAULT_PASSWORD, length: 35 }, b.deviceId);
      b.doc = saveCollection(b.doc, { ...b.doc.collections![0]!, name:"Later" }, b.deviceId);
      edit(b, { notes: "edited after receiving initial snapshot" });
      expect(accept(b, await runSync(b)).uploaded).toBe(true);
      expect(accept(a, await runSync(a)).uploaded).toBe(false);
      expect(a.doc.folders[0]!.name).toBe("Revised");
      expect(a.doc.collections![0]!.name).toBe("Later");
      expect(a.doc.generatorRules![0]!.options.length).toBe(35);
      expect(a.doc.entries[0]!.notes).toBe("edited after receiving initial snapshot");
      a.doc = saveRule(a.doc, "office.test", null, a.deviceId);
      a.doc = saveCollection(a.doc, a.doc.collections![0]!, a.deviceId, true);
      expect(accept(a, await runSync(a)).uploaded).toBe(true);
      expect(accept(b, await runSync(b)).uploaded).toBe(false);
      expect(b.doc.collections![0]!.deletedAt).toBeTruthy();
      expect(b.doc.generatorRules![0]!.deletedAt).toBeTruthy();
      expect(accept(a, await runSync(a)).uploaded).toBe(false);
      expect(saved).toHaveLength(3);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ checked:3, latest:3 });
    } finally { a.key.destroy(); b.key.destroy(); }
  });

  it("syncs a selective restore into new parent and child IDs without reviving old folders or a used code", async () => {
    const a = await device("desktop", tokenA), b = await device("phone", tokenB);
    try {
      const parent = createFolder(a.doc, "Work", null, a.deviceId);
      const child = createFolder(parent.doc, "Archive", parent.folder.id, a.deviceId);
      const selected = { ...blankEntry(a.deviceId, child.folder.id), title: "Original QA", password: sentinels[0]!,
        backupCodes: appendCodes([], "fixture-only-101\nfixture-only-102") };
      a.doc = saveEntry(child.doc, selected, a.deviceId);
      accept(a, await runSync(a));
      accept(b, await runSync({ ...b, password: secret }));
      const archive = await previewArchive(saved[0]!, secret);
      b.doc = markCodeUsed(b.doc, selected.id, selected.backupCodes[0]!.id, b.deviceId);
      b.doc = purgeEntries(trashEntry(b.doc, selected.id, b.deviceId), [selected.id]);
      b.doc = deleteFolder(b.doc, parent.folder.id, b.deviceId);
      expect(accept(b, await runSync(b)).uploaded).toBe(true);
      expect(accept(a, await runSync(a)).uploaded).toBe(false);
      expect(a.doc.folders).toHaveLength(0);
      expect(a.doc.entries).toHaveLength(0);
      expect(a.doc.tombstones).toHaveLength(3);
      a.doc = restoreCopies(a.doc, archive, new Set([selected.id]), a.deviceId, { recoverFolders: true });
      expect(accept(a, await runSync(a)).uploaded).toBe(true);
      await stop();
      await start();
      expect(accept(b, await runSync(b)).uploaded).toBe(false);
      expect(accept(a, await runSync(a)).uploaded).toBe(false);
      for (const { doc } of [a, b]) {
        expect(doc.folders).toHaveLength(2);
        expect(doc.entries).toHaveLength(1);
        expect(doc.tombstones).toHaveLength(3);
        const record = doc.entries[0]!;
        expect(record.id).not.toBe(selected.id);
        expect(record.password).toBe(sentinels[0]);
        expect(doc.folders.every(f => ![parent.folder.id, child.folder.id].includes(f.id))).toBe(true);
        expect(folderPath(doc.folders, record.folderId)).toBe("Work / Archive");
        expect(record.backupCodes?.[0]?.usedAt).toBeTruthy();
        expect(record.backupCodes?.[1]?.usedAt).toBeNull();
      }
      expect(saved).toHaveLength(3);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ event: "verified", checked: 3, latest: 3 });
    } finally { a.key.destroy(); b.key.destroy(); }
  });

  it("converges three devices through trash, a delayed permanent deletion and a manual restore with two spent codes", async () => {
    const tokenC = invoke("issue");
    const a = await device("desk", tokenA), b = await device("phone", tokenB), c = await device("tablet", tokenC);
    const entry = { ...blankEntry("desk"), title: sentinels[1]!, username: "reader", password: sentinels[0]!,
      backupCodes: appendCodes([], "QA-only-code-desk\nQA-only-code-tablet") };
    try {
      a.doc = saveEntry(a.doc, entry, a.deviceId);
      accept(a, await runSync(a));
      for (const client of [b, c]) {
        expect(accept(client, await runSync({ ...client, password: secret })).uploaded).toBe(false);
        expect(client.config.lastRevision).toBe(1);
      }
      const archive = c.doc;
      // The phone edits a different field, and the tablet is offline until after deletion.
      a.doc = markCodeUsed(a.doc, entry.id, entry.backupCodes[0]!.id, a.deviceId);
      a.doc = trashEntry(a.doc, entry.id, a.deviceId);
      edit(b, { username: "phone-reader" });
      edit(c, { notes: "Offline tablet draft" });
      c.doc = markCodeUsed(c.doc, entry.id, entry.backupCodes[1]!.id, c.deviceId);
      accept(a, await runSync(a));

      const clash = await runSync(b);
      if (clash.kind !== "conflict") throw new Error("Trash versus an independent edit needs confirmation");
      expect(clash.items.map(item => item.fields)).toEqual([["deletedAt"]]);
      expect(saved).toHaveLength(2);
      accept(b, await runSync({ ...b, decisions: {
        etag: clash.etag, items: [{ id: entry.id, take: { deletedAt: "local" } }],
      } }));
      expect(accept(a, await runSync(a)).uploaded).toBe(false);
      expect(a.doc.entries[0]).toMatchObject({ id: entry.id, deletedAt: null, username: "phone-reader" });
      expect(a.doc.entries[0]!.backupCodes![0]!.usedAt).toBeTruthy();

      a.doc = purgeEntries(trashEntry(a.doc, entry.id, a.deviceId), [entry.id]);
      accept(a, await runSync(a));
      expect(a.config.lastRevision).toBe(4);
      // Reconnect after a real server restart. Keep the tablet's use marker,
      // but do not reintroduce a permanently removed account or its notes.
      await stop();
      await start();
      accept(c, await runSync(c));
      expect(c.config.lastRevision).toBe(5);
      expect(c.doc.entries).toHaveLength(0);
      expect(c.doc.usedCodes).toHaveLength(2);
      expect(c.doc.tombstones).toMatchObject([{ id: entry.id, kind: "entry" }]);
      expect(accept(b, await runSync(b)).uploaded).toBe(false);
      expect(b.doc.entries).toHaveLength(0);

      expect(archive.entries[0]!.backupCodes!.every(code => !code.usedAt)).toBe(true);
      c.doc = restoreCopies(c.doc, archive, new Set([entry.id]), c.deviceId);
      const newId = c.doc.entries[0]!.id;
      expect(newId).not.toBe(entry.id);
      accept(c, await runSync(c));
      for (const client of [a, b, c]) {
        expect(accept(client, await runSync(client)).uploaded).toBe(false);
        expect(client.config.lastRevision).toBe(6);
        expect(client.doc.entries).toHaveLength(1);
        expect(client.doc.entries[0]).toMatchObject({ id: newId, username: "reader", notes: "", deletedAt: null });
        const codes = client.doc.entries[0]!.backupCodes!;
        expect(codes).toHaveLength(2);
        expect(codes.every(code => !!code.usedAt)).toBe(true);
        expect(() => markCodeUsed(client.doc, newId, codes[0]!.id, client.deviceId)).toThrow(/уже использован/);
      }
      expect(saved).toHaveLength(6);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ event: "verified", checked: 6, latest: 6, oldest: 1 });
      const privateStrings = [tokenA, tokenB, tokenC, secret, ...sentinels, ...entry.backupCodes.map(code => code.value)];
      expect([...saved, ...logs].some(row => privateStrings.some(value => row.includes(value)))).toBe(false);
    } finally { for (const client of [a, b, c]) client.key.destroy(); }
  });

  it("restores an older CLI backup offline, confirms the newer password and merges without reviving a spent code", async () => {
    const desktop = await device("desk", tokenA);
    const { local, path } = diskClient();
    const entry = { ...blankEntry("desk"), title: "Binder", username: "fixture", password: "  synthetic recovery  ",
      notes: "Archive", backupCodes: appendCodes([], "synthetic-once") };
    try {
      desktop.doc = saveEntry(emptyDoc(), entry, "desk");
      accept(desktop, await runSync(desktop));
      const backup = JSON.parse(invoke("backup", "--revision", "1"));
      const bytes = readFileSync(join(dir, "backups", backup.name), "utf8");
      edit(desktop, { notes: "A more recent version" });
      desktop.doc = markCodeUsed(desktop.doc, entry.id, entry.backupCodes[0]!.id, "desk");
      desktop.wrap = await wrapVaultKey(desktop.key, nextPassword, undefined, desktop.wrap.wrapAt);
      accept(desktop, await runSync(desktop));
      expect(saved).toHaveLength(2);

      await stop();
      const networkCalls = traces.length;
      await boot();
      const preview = await previewArchive(bytes, secret);
      expect(preview.entries[0]?.id).toBe(entry.id);
      expect(existsSync(path)).toBe(false);
      await restoreArchive(bytes, secret);
      expect(useStore.getState().session?.local.webdav).toBeNull();
      expect(parseEnvelope(readFileSync(path, "utf8")).keyId).not.toBe(desktop.key.keyId);
      const offline = { ...blankEntry("mobile"), title: "Offline account", username: "fixture", password: "made-up offline" };
      await commitDoc((doc) => saveEntry(doc, offline, "mobile"));
      await setPin("4692");
      await lock();
      await unlockWithPin("4692");
      expect(traces.length).toBe(networkCalls);

      await start();
      await saveSyncConfig({ provider: "local", url: "127.0.0.1:" + port, username: "", password: tokenB, remotePath: "v1/vault",
        legacyRemotePath: null, legacyMerged: true, lastSyncAt: null, lastEtag: null });
      expect(useStore.getState().sync.needsPassword).toBe("foreign");
      // An outage while entering the password isn't a failed password proof.
      await stop();
      await syncNow({ password: nextPassword });
      expect(useStore.getState().sync).toMatchObject({ status: "error", needsPassword: null });
      expect(useStore.getState().sync.message).toMatch(/Нет связи/);
      expect(useStore.getState().session?.key.keyId).not.toBe(desktop.key.keyId);
      await start();
      await syncNow();
      expect(useStore.getState().sync.needsPassword).toBe("foreign");
      await syncNow({ password: secret });
      expect(useStore.getState().sync).toMatchObject({ status: "error", needsPassword: "foreign" });
      expect(saved).toHaveLength(2);
      await syncNow({ password: nextPassword });
      const pending = useStore.getState().conflicts;
      expect(pending?.items[0]?.fields).toEqual(["notes"]);
      expect(pending?.requiresPassword).toBe(true);
      expect(saved).toHaveLength(2);
      await resolveSync([{ id: entry.id, take: { notes: "remote" } }], secret);
      expect(useStore.getState().conflicts).toBe(pending);
      expect(useStore.getState().sync.needsPassword).toBe("foreign");
      expect(saved).toHaveLength(2);
      await resolveSync([{ id: entry.id, take: { notes: "remote" } }], nextPassword);
      expect(useStore.getState().sync.status).toBe("ok");
      expect(local.state.pin).toBeNull();
      expect(saved).toHaveLength(3);
      expect(parseEnvelope(readFileSync(path, "utf8")).keyId).toBe(desktop.key.keyId);
      expect(readFileSync(path, "utf8")).not.toContain(tokenB);
      await lock();
      await expect(unlockWithPassword(secret)).rejects.toThrow();
      await unlockWithPassword(nextPassword);
      const current = useStore.getState().session!;
      expect(current.doc.entries).toHaveLength(2);
      expect(current.doc.entries.find((e) => e.id === entry.id)?.backupCodes?.[0]?.usedAt).toBeTruthy();
      expect(current.doc.entries.find((e) => e.id === entry.id)?.password).toBe(entry.password);
      expect(current.doc.entries.find((e) => e.id === entry.id)?.notes).toBe("A more recent version");
      expect(current.doc.entries.find((e) => e.id === offline.id)?.password).toBe(offline.password);
      await lock();
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
      expect(desktop.doc.entries).toHaveLength(2);
      expect(desktop.doc.entries.find((e) => e.id === offline.id)?.password).toBe(offline.password);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ checked: 3, latest: 3 });
      expect([...saved, ...logs].some((row) => [tokenA, tokenB, secret, nextPassword, entry.password, offline.password]
        .some((value) => row.includes(value)))).toBe(false);
    } finally { desktop.key.destroy(); }
  });

  it.each([false,true])("after interrupted keep-both, reopens the two exact records from disk (further revision: %s)", async further => {
    const desktop = await device("desktop", tokenA);
    const { local, path } = diskClient();
    const entry = { ...blankEntry("desktop"), title:"Paired", password:sentinels[0]!, notes:"initial-note" };
    const session = () => useStore.getState().session!;
    try {
      desktop.doc = saveEntry(desktop.doc, entry, desktop.deviceId);
      accept(desktop, await runSync(desktop));
      await boot();
      await createVault(secret);
      await saveSyncConfig({ ...desktop.config, password:tokenB });
      expect(useStore.getState().sync.needsPassword).toBe("foreign");
      await syncNow({password:secret});
      expect(session().local.webdav?.lastRevision).toBe(1);
      await commitDoc(doc => saveEntry(doc, {...doc.entries[0]!, notes:"phone-fixture-note"}, "phone"));
      edit(desktop, {notes:"desktop-fixture-note"});
      accept(desktop, await runSync(desktop));
      await syncNow();
      expect(useStore.getState().conflicts?.items[0]?.fields).toEqual(["notes"]);
      let endOfWrite = false;
      local.p.http = async req => {
        const result = await http(req);
        if (req.method === "PUT" && result.status === 204) {
          endOfWrite = true;
          await stop();
          throw new Error("Connection closed before the client received the response");
        }
        return result;
      };
      await resolveSync([{id:entry.id, keepBoth:true, take:{}}]);
      expect(endOfWrite).toBe(true);
      expect(useStore.getState().sync.status).toBe("error");
      expect(session().doc.entries).toHaveLength(1);
      expect(session().local.webdav?.lastRevision).toBe(1);
      expect(saved).toHaveLength(3);
      await lock();
      local.p.http = http;
      if (further) {
        await start();
        expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
        expect(desktop.doc.entries).toHaveLength(2);
        desktop.doc = saveEntry(desktop.doc, { ...blankEntry("desktop"), title:"Other", notes:"peer-added-note" }, "desktop");
        accept(desktop, await runSync(desktop));
        await stop();
      }
      const revision = further ? 4 : 3;
      await boot();
      await unlockWithPassword(secret);
      await start();
      await syncNow();
      expect(useStore.getState().sync.status).toBe("ok");
      expect(useStore.getState().conflicts).toBeNull();
      expect(session().doc.entries.map(e => e.notes).sort()).toEqual(
        ["desktop-fixture-note", "phone-fixture-note", ...(further ? ["peer-added-note"] : [])].sort());
      expect(session().local.webdav?.lastRevision).toBe(revision);
      const ids = session().doc.entries.map(e => e.id).sort();
      expect(new Set(ids).size).toBe(further ? 3 : 2);
      await lock();
      await boot();
      await unlockWithPassword(secret);
      await syncNow();
      expect(session().doc.entries.map(e => e.id).sort()).toEqual(ids);
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
      expect(desktop.doc.entries.map(e => e.id).sort()).toEqual(ids);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ event:"verified", checked:revision, latest:revision });
      const hidden = [secret, tokenA, tokenB, entry.password, "peer-added-note", "phone-fixture-note", "desktop-fixture-note"];
      expect([...saved, ...logs, readFileSync(path, "utf8")].some(row => hidden.some(value => row.includes(value)))).toBe(false);
    } finally { desktop.key.destroy(); }
  });

  it("recovers lost write confirmation without a duplicate revision and never accepts a lower revision", async () => {
    const a = await device("desk", tokenA);
    const entry = { ...blankEntry("desk"), title: "Delivery", notes: "one" };
    try {
      a.doc = saveEntry(a.doc, entry, "desk");
      accept(a, await runSync(a));
      const earlier = await inspectConnection(a.platform, a.config, () => {});
      edit(a, { notes: "two" });
      let committed = false;
      a.platform.http = async req => {
        const result = await http(req);
        if (req.method === "PUT" && result.status === 204) {
          committed = true;
          throw new Error("Lost confirmation");
        }
        return result;
      };
      await expect(runSync(a)).rejects.toMatchObject({ status: 0 });
      expect(committed).toBe(true);
      expect(saved).toHaveLength(2);
      a.platform.http = http;
      await stop();
      await start();
      expect(accept(a, await runSync(a)).uploaded).toBe(false);
      expect(a.config.lastRevision).toBe(2);
      expect(a.doc.entries[0]?.notes).toBe("two");
      const stale = { config: a.config, snapshot: earlier.snapshot };
      await expect(runSync({ ...a, preflight: stale })).rejects.toThrow(/Версия сервера/);
      expect(saved).toHaveLength(2);
      expect(JSON.parse(invoke("verify"))).toMatchObject({ checked: 2, latest: 2 });
    } finally { a.key.destroy(); }
  });

  it("persists pending changes through a real outage and reconnects once after both processes restart", async () => {
    const peer = await device("peer", tokenA);
    const { path } = diskClient();
    const session = () => useStore.getState().session!;
    try {
      await boot();
      await createVault(secret);
      await saveSyncConfig({ ...peer.config, password:tokenB });
      expect(saved).toHaveLength(1);
      await stop();
      await commitDoc(doc => saveEntry(doc,
        { ...blankEntry("local"), title:"Offline sample", password:sentinels[1]! }, "local"));
      await syncNow({silent:true});
      expect(useStore.getState().sync.retry?.kind).toBe("network");
      expect(session().local.webdav?.pendingChanges).toBe(true);
      await lock();
      await boot();
      await unlockWithPassword(secret);
      await syncNow({silent:true});
      expect(session().local.webdav?.pendingChanges).toBe(true);
      expect(session().doc.entries[0]?.title).toBe("Offline sample");
      const disk = readFileSync(path, "utf8");
      expect(disk.includes("pendingChanges") || disk.includes(sentinels[1]!)).toBe(false);
      await start();
      traces.length = 0;
      await Promise.all([resumeSync(), resumeSync()]);
      expect(traces).toEqual(["GET vault","PUT vault"]);
      expect(saved).toHaveLength(2);
      expect(useStore.getState().sync.status).toBe("ok");
      expect(session().local.webdav?.pendingChanges).toBeUndefined();
      expect(session().local.webdav?.lastRevision).toBe(2);
      expect(accept(peer, await runSync({ ...peer, password:secret })).uploaded).toBe(false);
      expect(peer.doc.entries[0]?.title).toBe("Offline sample");
      expect(await openEnvelope(parseEnvelope(saved[1]!), peer.key)).not.toHaveProperty("local");
    } finally { peer.key.destroy(); }
  });

  it("revalidates across a server and client restart; a peer edit or a local filter forces full processing", async () => {
    const desktop = await device("desktop", tokenA);
    const { local, path } = diskClient();
    const session = () => useStore.getState().session!;
    try {
      desktop.doc = saveEntry(desktop.doc, { ...blankEntry("desktop"), title:"Renewal", password:sentinels[0]! }, "desktop");
      accept(desktop, await runSync(desktop));
      await boot();
      await createVault(secret);
      await saveSyncConfig({ ...desktop.config, password:tokenB });
      await syncNow({password:secret});
      expect(session().local.webdav?.lastRevision).toBe(1);
      const original = readFileSync(path, "utf8");
      await lock();
      await stop();
      await start();
      const responses: [string, boolean, number, boolean][] = [];
      local.p.http = async req => {
        const response = await http(req);
        responses.push([req.method, !!req.headers["If-None-Match"], response.status, !!response.body]);
        return response;
      };
      await boot();
      await unlockWithPassword(secret);
      await syncNow();
      expect(useStore.getState().sync.status).toBe("ok");
      expect(responses).toEqual([["GET",true,304,false]]);
      expect(readFileSync(path, "utf8") === original).toBe(true);
      edit(desktop, { notes:"Revised on desktop" });
      accept(desktop, await runSync(desktop));
      await syncNow();
      expect(responses.at(-1)).toEqual(["GET",true,200,true]);
      expect(session().doc.entries[0]?.notes).toBe("Revised on desktop");
      expect(session().local.webdav?.lastRevision).toBe(2);
      expect(readFileSync(path, "utf8") === original).toBe(false);
      await commitDoc(doc => saveCollection(doc,
        { name:"Recent", query:"Renewal", scope:"login", folderId:null, tag:"", untagged:false }, "phone"));
      await syncNow();
      expect(responses.slice(-2).map(a => a.slice(0,3))).toEqual([["GET",false,200],["PUT",false,204]]);
      expect(session().local.webdav?.lastRevision).toBe(3);
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
      expect(desktop.doc.collections?.[0]?.name).toBe("Recent");
      expect(saved).toHaveLength(3);
      const proof = desktop.config.confirmedState;
      expect(proof).toMatch(/^[a-f0-9]{64}$/);
      expect([...saved, ...logs, readFileSync(path, "utf8")].some(row => row.includes(proof!))).toBe(false);
      await syncNow();
      expect(responses.at(-1)).toEqual(["GET",true,304,false]);
    } finally { desktop.key.destroy(); }
  });

  it("synchronizes 2,048 entries with a multi-block upload, independent edits and a verified local readback", async () => {
    const desktop = await device("scale-desktop", tokenA), phone = await device("scale-phone", tokenB);
    const count = 2048;
    const start = performance.now();
    try {
      const template = { ...blankEntry(desktop.deviceId), rev: 1, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" };
      desktop.doc = { ...emptyDoc(), entries: Array.from({ length: count }, (_, i) => ({
        ...template, id: "fixture-entry-" + String(i).padStart(5, "0"), title: "Synthetic group " + i,
        username: "reader" + i + "@example.test", password: sentinels[0] + " " + i, url: "https://unit-" + i + ".example.test/",
        tags: i % 5 ? [] : ["work", "demo"], notes: i % 3 ? "" : "Вымышленные данные. ".repeat(12),
      })) };
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(true);
      expect(Buffer.byteLength(saved[0]!)).toBeGreaterThan(1024 * 1024);
      const fingerprintBytes = Buffer.byteLength(JSON.stringify(desktop.config.baseline));
      // The old all-hex baseline used 1,591,297 bytes for this fixture.
      expect(fingerprintBytes).toBeLessThan(800_000);
      const open = accept(phone, await runSync({ ...phone, password: secret }));
      expect(open.doc.entries.length).toBe(count);
      expect(open.uploaded).toBe(false);
      const picked = "fixture-entry-01927";
      const update = (client: SyncInput, changes: { notes?: string; username?: string }) => {
        const row = client.doc.entries.find(e => e.id === picked)!;
        client.doc = saveEntry(client.doc, { ...row, ...changes }, client.deviceId);
      };
      update(desktop, { notes: "Private scale note" });
      update(phone, { username: "other@example.test" });
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(true);
      expect(accept(phone, await runSync(phone)).uploaded).toBe(true);
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
      const verify = desktop.doc.entries.find(e => e.id === picked);
      expect(verify).toMatchObject({ notes: "Private scale note", username: "other@example.test" });
      expect(desktop.doc.entries).toHaveLength(count);
      const local = { ...defaultLocal(), webdav: desktop.config };
      await writeVerified(desktop.platform, desktop.deviceId,
        { doc: desktop.doc, key: desktop.key, wrap: desktop.wrap, local }, false, null);
      const text = await desktop.platform.vaultFile.read();
      const checked = await openEnvelope(parseEnvelope(text!), desktop.key) as { doc: { entries: unknown[] } };
      expect(checked.doc.entries.length).toBe(count);
      expect(saved).toHaveLength(3);
      expect(saved.every(s => !s.includes("Private scale note") && !s.includes(sentinels[0]!) && !s.includes(tokenA))).toBe(true);
      expect(JSON.parse(invoke("verify")).checked).toBe(3);
      let status = 0, download = -1;
      desktop.platform.http = async req => {
        const result = await http(req);
        status = result.status;
        download = Buffer.byteLength(result.body);
        return result;
      };
      const again = performance.now();
      expect(accept(desktop, await runSync(desktop)).uploaded).toBe(false);
      expect(status).toBe(304);
      expect(download).toBe(0);
      console.log("SCALE repeat=%d avoided=%d repeatMs=%d", download, Buffer.byteLength(saved.at(-1)!), Math.round(performance.now() - again));
      console.log("SCALE entries=%d fingerprints=%d local=%d transmitted=%d elapsedMs=%d", count,
        fingerprintBytes, Buffer.byteLength(text!), saved.reduce((n, body) => n + Buffer.byteLength(body), 0), Math.round(performance.now() - start));
    } finally {
      desktop.key.destroy();
      phone.key.destroy();
    }
  });
});
