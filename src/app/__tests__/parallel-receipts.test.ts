import { describe, expect, it, vi } from "vitest";
import { defaultLocal, blankEntry, emptyDoc, purgeEntries, saveEntry } from "../../core/vault";
import { parseLocal } from "../../core/schema";
import { VaultKey, sealEnvelope, wrapVaultKey } from "../../core/crypto";
import type { PendingPublish, VaultDoc, WebDavConfig } from "../../core/types";
import { memoryPlatform } from "../../test/memoryPlatform";
import { baseline } from "../conflicts";
import { runSync } from "../sync";

const config: WebDavConfig = {
  url:"https://first.example.invalid/dav", username:"qa", password:"fixture", remotePath:"vault.pdv",
  legacyRemotePath:null, legacyMerged:true, lastSyncAt:null, lastEtag:null,
};

describe("parallel transport publication receipts", () => {
  it.each([false, true])("tracks ordinary pending writes only with opt-in: %s", async trackPublication => {
    const key = VaultKey.generate();
    try {
      const wrap = await wrapVaultKey(key,"Synthetic test password",{m:19456,t:2,p:1});
      const platform = memoryPlatform().p;
      platform.http = async ({method}) => ({status:method === "GET" ? 404 : 201,body:"",headers:{etag:'"created"'}});
      const rememberPublish = vi.fn(async (_receipt: PendingPublish) => {});
      const outcome = await runSync({platform,config,key,wrap,doc:emptyDoc(),deviceId:"a",trackPublication,rememberPublish});
      expect(outcome).toMatchObject({kind:"done",uploaded:true});
      expect(rememberPublish).toHaveBeenCalledTimes(trackPublication ? 1 : 0);
    } finally { key.destroy(); }
  });

  it.each(["unrelated", "same-row", "tombstone", "old", "remote-edited"] as const)(
    "does not widen an approved split past its exact originals (%s)", async kind => {
      const platform = memoryPlatform().p;
      const key = VaultKey.generate();
      try {
        const wrap = await wrapVaultKey(key,"Synthetic test password",{m:19456,t:2,p:1});
        const base = saveEntry(emptyDoc(),{...blankEntry("a"),title:"Original",notes:"Base"},"a");
        const row = base.entries[0]!;
        const local = saveEntry(base,{...row,notes:"Phone"},"phone");
        const peer = saveEntry(base,{...row,notes:"PC"},"pc");
        const seal = async (doc: VaultDoc) => JSON.stringify(await sealEnvelope({kind:"sync",key,wrap,payload:{doc},deviceId:"pc"}));
        let wire = await seal(peer);
        let etag = '"initial"';
        platform.http = async ({method,body}) => {
          if (method === "GET") return {status:200,body:wire,headers:{etag}};
          wire = body!;
          etag = '"next"';
          return {status:204,body:"",headers:{etag}};
        };
        const rememberPublish = vi.fn(async (_receipt: PendingPublish) => {});
        const first = {...config,baseline:await baseline(base)};
        const shared = {platform,key,wrap,deviceId:"phone"};
        const approved = await runSync({...shared,config:first,doc:local,trackPublication:kind !== "old",rememberPublish,
          decisions:{etag,items:[{id:row.id,take:{},keepBoth:true}]}});
        expect(approved).toMatchObject({kind:"done",uploaded:true});
        const pending = rememberPublish.mock.calls[0]![0];
        expect(pending.split?.originals?.length).toBe(kind === "old" ? undefined : 1);
        // Round-trip the encrypted local settings payload's schema, not the remote format.
        const retained = parseLocal({...defaultLocal(),webdav:{...first,pendingPublish:pending}}).webdav!;
        const other = saveEntry(local,{...blankEntry("other"),title:"Second transport edit"},"other");
        const incoming = kind === "same-row"
          ? saveEntry(other,{...other.entries.find(entry => entry.id === row.id)!,notes:"Later local notes"},"other")
          : kind === "tombstone" ? purgeEntries(other,[row.id]) : other;
        if (kind === "remote-edited" && approved.kind === "done") {
          wire = await seal(saveEntry(approved.doc,{...approved.doc.entries.find(entry => entry.id === row.id)!,notes:"Replacement"},"pc"));
          etag = '"replacement"';
        }
        const outcome = await runSync({...shared,config:retained,doc:incoming,trackPublication:true});
        if (kind === "unrelated") {
          expect(outcome).toMatchObject({kind:"done",recognisedSplits:1,recoveredPublish:false});
          if (outcome.kind === "done") {
            expect(outcome.doc.entries.map(entry => entry.title)).toContain("Second transport edit");
            expect(outcome.doc.entries).toHaveLength(3);
          }
        } else {
          expect(outcome.kind === "done" ? outcome.recognisedSplits : undefined).toBeUndefined();
          if (kind !== "tombstone") expect(outcome).toMatchObject({kind:"conflict"});
          if (kind === "tombstone" && outcome.kind === "done")
            expect(outcome.doc.entries.some(entry => entry.id === row.id)).toBe(false);
        }
      } finally { key.destroy(); }
    }
  );
});
