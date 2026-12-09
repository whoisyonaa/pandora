import { envelopeWrap, isEnvelope, openEnvelope, sealEnvelope, unlockEnvelope, type KeyWrap, type VaultKey } from "../core/crypto";
import { extractLegacyEncrypted, importLegacyText } from "../core/legacy";
import { mergeDocs, type MergeStats } from "../core/merge";
import { parseDoc } from "../core/schema";
import type { VaultDoc, WebDavConfig } from "../core/types";
import type { Platform } from "../platform/types";
import { SyncError, createWebDav } from "./webdav";

export type SyncInput = {
  platform: Platform;
  deviceId: string;
  config: WebDavConfig;
  key: VaultKey;
  wrap: KeyWrap;
  doc: VaultDoc;
  /** Only needed for files encrypted with another key (0.x file, or a vault created separately on another device). */
  password?: string;
};

export type SyncOutcome =
  | {
      kind: "done";
      doc: VaultDoc;
      key: VaultKey;
      wrap: KeyWrap;
      config: WebDavConfig;
      stats: MergeStats;
      /** The remote file used a newer master password; this device now uses it too. */
      passwordChangedElsewhere: boolean;
      /** The vault key changed (joined another device's vault). PIN and biometrics must be set up again. */
      keyReplaced: boolean;
    }
  | { kind: "needs-password"; reason: "legacy" | "foreign" };

function parseRemote(text: string) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new SyncError("Файл на сервере повреждён");
  }
  return parsed;
}

export async function runSync(input: SyncInput): Promise<SyncOutcome> {
  const dav = createWebDav(input.platform, input.config);
  let config = { ...input.config };
  let key = input.key;
  let wrap = input.wrap;
  let doc = input.doc;
  let passwordChangedElsewhere = false;
  let keyReplaced = false;
  const stats: MergeStats = { added: 0, updated: 0, removed: 0 };
  const add = (s: MergeStats) => {
    stats.added += s.added;
    stats.updated += s.updated;
    stats.removed += s.removed;
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const remote = await dav.get(config.remotePath);
    if (remote) {
      const parsed = parseRemote(remote.text);
      if (!isEnvelope(parsed)) {
        if (extractLegacyEncrypted(remote.text)) throw new SyncError("По этому пути лежит файл Pandora 0.x. Укажите для 1.x другое имя файла");
        throw new SyncError("Файл на сервере не похож на хранилище Pandora");
      }
      let remotePayload: unknown;
      if (parsed.keyId === key.keyId) {
        remotePayload = await openEnvelope(parsed, key);
        if (parsed.wrapAt > wrap.wrapAt) {
          wrap = envelopeWrap(parsed);
          passwordChangedElsewhere = true;
        }
      } else {
        if (!input.password) return { kind: "needs-password", reason: "foreign" };
        const opened = await unlockEnvelope(parsed, input.password);
        remotePayload = opened.payload;
        key = opened.key;
        wrap = envelopeWrap(parsed);
        keyReplaced = true;
      }
      const remoteDoc = parseDoc((remotePayload as { doc?: unknown })?.doc);
      const merged = mergeDocs(doc, remoteDoc);
      doc = merged.doc;
      if (attempt === 0) add(merged.stats);
    } else if (config.legacyRemotePath && !config.legacyMerged) {
      const legacy = await dav.get(config.legacyRemotePath);
      if (legacy && extractLegacyEncrypted(legacy.text)) {
        if (!input.password) return { kind: "needs-password", reason: "legacy" };
        const imported = await importLegacyText(legacy.text, input.password, input.deviceId);
        const merged = mergeDocs(doc, imported.doc);
        doc = merged.doc;
        add(merged.stats);
      }
      config = { ...config, legacyMerged: true };
    }

    const env = await sealEnvelope({ kind: "sync", key, wrap, payload: { doc }, deviceId: input.deviceId });
    const ok = await dav.put(config.remotePath, JSON.stringify(env), remote?.etag ?? null, !remote);
    if (ok) {
      return {
        kind: "done",
        doc,
        key,
        wrap,
        config: { ...config, lastSyncAt: new Date().toISOString(), lastEtag: null },
        stats,
        passwordChangedElsewhere,
        keyReplaced,
      };
    }
  }
  throw new SyncError("Файл на сервере меняется одновременно с другого устройства. Повторите позже");
}
