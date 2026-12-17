import { describe, expect, it, vi } from "vitest";
import { VaultKey, wrapVaultKey } from "../../core/crypto";
import { blankEntry, emptyDoc, saveEntry } from "../../core/vault";
import type { HttpResponse } from "../../platform/types";
import { memoryPlatform } from "../../test/memoryPlatform";
import {
  KOOFR_ROOT, canonicalKoofrFolder, hasKoofrWriteProof, inspectKoofr, makeKoofrConfig,
  verifyKoofrWrites, type KoofrTransport,
} from "../koofr";
import { runSync } from "../sync";
import { createWebDav, validateWebDav } from "../webdav";

const id = "a1".repeat(16);
const fields = {folder:"My Pandora",email:"test@example.invalid",appPassword:" Synthetic app password "};
const config = () => makeKoofrConfig(fields);
const folderUrl = KOOFR_ROOT + "/My%20Pandora/";
const testUrl = folderUrl + "pandora-sync-check-" + id + ".tmp";
const snapshotUrl = folderUrl + "pandora-vault.v2.pdv";
const answer = (status:number, body = "", etag?:string): HttpResponse => ({status,body,headers:etag ? {etag} : {}});

function dav(mode?: "ignore-match" | "ignore-create" | "weak" | "lost-response" | "no-delete" | "other-bytes") {
  const contents = new Map<string, {body:string; etag:string}>();
  let n = 0;
  const http = vi.fn<KoofrTransport>(async ({method,url,headers,body}) => {
    expect(new URL(url).origin).toBe("https://app.koofr.net");
    expect(url.startsWith(folderUrl)).toBe(true);
    expect(new URL(url).search).toBe("");
    expect(headers.Authorization).toMatch(/^Basic /);
    if (method === "HEAD" && url === folderUrl) return answer(200);
    const existing = contents.get(url);
    if (method === "PUT") {
      if (mode !== "ignore-create" && headers["If-None-Match"] === "*" && existing) return answer(412);
      if (mode !== "ignore-match" && headers["If-Match"] && headers["If-Match"] !== existing?.etag) return answer(412);
      expect(headers["If-None-Match"] || headers["If-Match"]).toBeTruthy();
      expect(body).toBeDefined();
      const etag = (mode === "weak" ? "W/" : "") + '"' + ++n + '"';
      contents.set(url, {body:body!,etag});
      if (mode === "lost-response" && n === 1) throw new Error("synthetic disconnect");
      return answer(existing ? 204 : 201, "", etag);
    }
    if (method === "DELETE") {
      expect(url).toMatch(/pandora-sync-check-[a-f0-9]{32}\.tmp$/);
      expect(headers["If-Match"]).toBe(existing?.etag);
      expect(body).toBeUndefined();
      if (mode === "no-delete") return answer(403);
      contents.delete(url);
      return answer(204);
    }
    if (!existing) return answer(404);
    const payload = mode === "other-bytes" && existing.body.endsWith(" b") ? "not the canary" : existing.body;
    return answer(200, method === "HEAD" ? "" : payload, existing.etag);
  });
  return {contents,http};
}

describe("Koofr read-only setup", () => {
  it("fixes the hosted origin, canonical folder and app password", () => {
    expect(config()).toMatchObject({provider:"koofr",url:KOOFR_ROOT,remotePath:"My Pandora/pandora-vault.v2.pdv",password:fields.appPassword});
    expect(canonicalKoofrFolder(" Cafe\u0301 ")).toBe("Café");
    for (const folder of ["../folder","another/folder","x\\y","x%2Fy","x\r\n","x".repeat(61)]) {
      expect(() => makeKoofrConfig({...fields,folder})).toThrow();
    }
    expect(() => makeKoofrConfig({...fields,email:"mail@example.invalid:bad"})).toThrow();
  });

  it.each([
    {url:KOOFR_ROOT.replace("https:","http:")}, {url:KOOFR_ROOT + "/"},
    {url:"https://app.koofr.net.other.invalid/dav/Koofr"}, {url:"https://app.koofr.net:333/dav/Koofr"},
    {remotePath:"My Pandora/../pandora-vault.v2.pdv"}, {remotePath:"My Pandora/vault.txt"},
    {legacyRemotePath:"unrelated.pandora"},
  ])("rejects a noncanonical destination before any network operation", async change => {
    const {http} = dav();
    const altered = {...config(),...change};
    expect(validateWebDav(altered)).not.toBeNull();
    await expect(inspectKoofr(http,altered)).rejects.toThrow();
    expect(http).not.toHaveBeenCalled();
  });

  it("only uses HEAD and keeps remote text out of user-facing errors", async () => {
    const {http,contents} = dav();
    expect(await inspectKoofr(http,config())).toEqual({folderVerified:true,existingSnapshot:false});
    expect(http.mock.calls.map(([r]) => [r.method,r.url])).toEqual([["HEAD",folderUrl],["HEAD",snapshotUrl]]);
    contents.set(snapshotUrl,{body:"synthetic existing",etag:'W/"one"'});
    await expect(inspectKoofr(http,config())).rejects.toMatchObject({code:"unsafe-etag"});
    await expect(inspectKoofr(async () => answer(405),config())).resolves.toMatchObject({folderVerified:false});
    await expect(inspectKoofr(async () => answer(404),config())).rejects.toMatchObject({code:"missing-folder"});
    await expect(inspectKoofr(async () => answer(401,"untrusted text"),config())).rejects.toMatchObject({message:"auth"});
  });
});

describe("Koofr safe writes", () => {
  it("verifies both conditions, cleans up its own object and binds the result to device credentials and destination", async () => {
    const {http,contents} = dav();
    contents.set(snapshotUrl,{body:"preserved",etag:'"other"'});
    const proof = await verifyKoofrWrites(http,config(),undefined,id);
    const bound = {...config(),koofrProof:proof};
    expect(http.mock.calls.map(([r]) => r.url)).toEqual(Array(12).fill(testUrl));
    expect(http.mock.calls.map(([r]) => r.method)).toEqual(["GET","PUT","GET","PUT","GET","PUT","GET","PUT","GET","GET","DELETE","GET"]);
    expect(http.mock.calls.filter(([r]) => r.method === "PUT").map(([r]) => [r.headers["If-None-Match"],r.headers["If-Match"]]))
      .toEqual([["*",undefined],["*",undefined],[undefined,'"pandora-probe-miss"'],[undefined,'"1"']]);
    expect(contents.get(snapshotUrl)?.body).toBe("preserved");
    expect(contents.has(testUrl)).toBe(false);
    expect(await hasKoofrWriteProof(bound)).toBe(true);
    for (const change of [{password:"replacement"}, {username:"different@example.invalid"}, {remotePath:"Other/pandora-vault.v2.pdv"}]) {
      expect(await hasKoofrWriteProof({...bound,...change})).toBe(false);
    }
  });

  it.each(["ignore-match","ignore-create"] as const)("does not certify a compliant-looking server that ignores %s", async mode => {
    const {http,contents} = dav(mode);
    await expect(verifyKoofrWrites(http,config(),undefined,id)).rejects.toMatchObject({code:"unsafe-write"});
    expect(contents.has(testUrl)).toBe(false);
  });

  it("leaves a pre-existing file alone even if the random name collides", async () => {
    const {http,contents} = dav();
    contents.set(testUrl,{body:"existing data",etag:'"old"'});
    await expect(verifyKoofrWrites(http,config(),undefined,id)).rejects.toThrow();
    expect(http.mock.calls.map(([r]) => r.method)).toEqual(["GET"]);
    expect(contents.get(testUrl)?.body).toBe("existing data");
  });

  it("can safely clean up its own test file if the creation acknowledgement was lost", async () => {
    const {http,contents} = dav("lost-response");
    await expect(verifyKoofrWrites(http,config(),undefined,id)).rejects.toMatchObject({code:"network"});
    expect(contents.has(testUrl)).toBe(false);
  });

  it.each(["weak","no-delete","other-bytes"] as const)("does not enable if cleanup is unconfirmed (%s)", async mode => {
    const {http,contents} = dav(mode);
    await expect(verifyKoofrWrites(http,config(),undefined,id)).rejects.toMatchObject({
      code:"cleanup",cleanupFile:"pandora-sync-check-" + id + ".tmp",
    });
    expect(contents.has(testUrl)).toBe(true);
    if (mode !== "no-delete") expect(http.mock.calls.some(([r]) => r.method === "DELETE")).toBe(false);
  });

  it("blocks vault writes until proof is present but allows the read-only check", async () => {
    const {http} = dav();
    const {p} = memoryPlatform();
    p.http = req => http(req as Parameters<KoofrTransport>[0]);
    const client = createWebDav(p,config());
    await expect(client.get(config().remotePath)).resolves.toBeNull();
    await expect(client.put(config().remotePath,"do not send",null,true)).rejects.toThrow(/Koofr/);
    expect(http.mock.calls.map(([r]) => r.method)).toEqual(["GET"]);
  });

  it("round-trips an encrypted synthetic snapshot between two independently verified devices", async () => {
    const {http,contents} = dav();
    const first = config();
    const second = {...config(),password:"Second test credential"};
    first.koofrProof = await verifyKoofrWrites(http,first,undefined,id);
    second.koofrProof = await verifyKoofrWrites(http,second,undefined,"b2".repeat(16));
    expect(first.koofrProof).not.toBe(second.koofrProof);
    const platformA = memoryPlatform().p;
    const platformB = memoryPlatform().p;
    platformA.http = platformB.http = req => http(req as Parameters<KoofrTransport>[0]);
    const key = VaultKey.generate();
    const wrap = await wrapVaultKey(key,"Synthetic master password",{m:19456,t:2,p:1});
    try {
      const doc = saveEntry(emptyDoc(),{...blankEntry("a"),title:"Private synthetic entry"},"a");
      await expect(runSync({config:first,deviceId:"a",platform:platformA,key,wrap,doc})).resolves.toMatchObject({kind:"done",uploaded:true});
      expect(contents.get(snapshotUrl)?.body).not.toMatch(/Private synthetic entry|Synthetic master password/);
      await expect(runSync({config:second,deviceId:"b",platform:platformB,key,wrap,doc:emptyDoc()}))
        .resolves.toMatchObject({kind:"done",doc:{entries:[{title:"Private synthetic entry"}]}});
    } finally { key.destroy(); }
  });
});
