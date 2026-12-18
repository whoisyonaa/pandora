import { settingsCopy as copy } from "../content/settings";
import { WrongPasswordError, envelopeWrap, openVerified, parseEnvelope, sealEnvelope, unlockEnvelope, wrapFingerprint, type KeyWrap, type VaultKey } from "../core/crypto";
import { LegacyPasswordError, extractLegacyEncrypted, importLegacyText, legacyDigest } from "../core/legacy";
import { entryChanges, type MergeStats } from "../core/merge";
import { parseDoc } from "../core/schema";
import { sha256Text } from "../core/bytes";
import { recogniseSplits, splitOriginals, splitReceipt } from "../core/splitReceipt";
import type { PendingPublish, SplitPair, VaultDoc, WebDavConfig } from "../core/types";
import type { Platform } from "../platform/types";
import { baseline, documentsEqual, mergeWithChoices, type Conflict, type Decisions } from "./conflicts";
import { SyncError, checkLocalProtocol, createWebDav, fileUrl, isLocal, normalizeServer, strongEtag } from "./webdav";

export type SyncDirection = "receive" | "send";
export type SyncInput = {
  direction?: SyncDirection;
  platform: Platform;
  deviceId: string;
  config: WebDavConfig;
  key: VaultKey;
  wrap: KeyWrap;
  doc: VaultDoc;
  password?: string;
  decisions?: Decisions;
  preflight?: Preflight;
  current?: () => boolean;
  trackPublication?: boolean;
  rememberPublish?: (proof: PendingPublish) => Promise<void>;
  beforePublish?: (snapshot: Pick<SyncInput, "doc" | "key" | "wrap" | "config">) => Promise<void>;
};

type PasswordReason = "legacy" | "foreign" | "changed";

// Distinguish an actual rejected proof from transport, schema and storage
// failures during a password-assisted sync. Only the former requires re-entry.
export class SyncPasswordError extends Error {
  constructor(readonly reason: PasswordReason) {
    super(reason === "legacy" ? "Мастер-пароль от файла 0.x не подошёл"
      : reason === "changed" ? "Мастер-пароль серверной копии не подошёл"
      : "Мастер-пароль удалённой копии не подошёл");
    this.name = "SyncPasswordError";
  }
}

async function verifyPassword<T>(reason: PasswordReason, proof: Promise<T>) {
  try { return await proof; }
  catch (error) {
    if (error instanceof WrongPasswordError || error instanceof LegacyPasswordError) throw new SyncPasswordError(reason);
    throw error;
  }
}

export type SyncOutcome =
  | {
      kind: "done";
      doc: VaultDoc;
      key: VaultKey;
      wrap: KeyWrap;
      config: WebDavConfig;
      stats: MergeStats;
      passwordChangedElsewhere: boolean;
      keyReplaced: boolean;
      uploaded: boolean;
      /** Exact encrypted publication, not merely matching rows in a newer snapshot. */
      recoveredPublish: boolean;
      recognisedSplits?: number;
      notModified?: true;
    }
  | { kind: "needs-password"; reason: PasswordReason }
  | { kind: "conflict"; etag: string; items: Conflict[] };

export class SyncCancelled extends Error {}

type RemoteSnapshot = Awaited<ReturnType<ReturnType<typeof createWebDav>["get"]>>;
export type Preflight = { config: WebDavConfig; snapshot: RemoteSnapshot; legacyReady?: boolean };
const wantsLegacy = (config: WebDavConfig) => !isLocal(config) && !!config.legacyRemotePath && !config.legacyMerged;

function alreadyExists(): never {
  throw new SyncError(copy.legacy);
}

async function readLegacy(client: ReturnType<typeof createWebDav>, path: string) {
  const source = await client.get(path);
  if (!source) throw new SyncError("Старый файл не найден. Проверьте путь или отключите импорт 0.x");
  if (!extractLegacyEncrypted(source.text)) throw new SyncError("Не удалось проверить старый файл. Он не изменён");
  return source;
}

/** A handshake must be at least as strict as the sync it would enable. */
function checkContinuity(config: WebDavConfig, remote: RemoteSnapshot) {
  if (!remote) {
    if (config.lastRevision || config.lastEtag || config.lastSyncAt)
      throw new SyncError("Удалённая копия исчезла. Проверьте адрес и резервные копии перед новым подключением");
    return;
  }
  if (isLocal(config) && config.lastRevision && (!remote.revision || remote.revision < config.lastRevision ||
      (remote.revision === config.lastRevision && config.lastEtag && config.lastEtag !== remote.etag))) {
    throw new SyncError("Версия сервера не совпадает с сохранённой. Автоматическая запись остановлена");
  }
}

/** Do not treat an ETag or a matching revision alone as acknowledgement.
 * The encrypted body must be byte-for-byte the one sent by this device.
 * The caller still verifies the envelope, key wrap and the current source. */
async function samePublication(config: WebDavConfig, text: string) {
  return !!config.pendingPublish && config.pendingPublish.snapshot === await sha256Text(text);
}

/** GET-only. No uploads, no decryption and no changes to persisted settings. */
export async function inspectConnection(io: Platform, config: WebDavConfig, check: () => void): Promise<Preflight> {
  const client = createWebDav(io, config, check);
  if (isLocal(config)) await checkLocalProtocol(io, config.url, check);
  const snapshot = await client.get(config.remotePath);
  check();
  checkContinuity(config, snapshot);
  if (snapshot) {
    if (extractLegacyEncrypted(snapshot.text)) throw new SyncError("В этом файле Pandora 0.x. Укажите отдельное имя для 1.x");
    if (parseEnvelope(snapshot.text).kind !== "sync") throw new SyncError("Укажите файл синхронизации, а не локальную копию");
    if (wantsLegacy(config) && !(await samePublication(config, snapshot.text))) alreadyExists();
    check();
  } else if (wantsLegacy(config) && config.legacyRemotePath) {
    await readLegacy(client, config.legacyRemotePath);
    check();
    return { config, snapshot, legacyReady: true };
  }
  return { config, snapshot };
}

/** Never sent. A field-level merge baseline omits e.g. usage, folders and
 * code receipts. Bind the entire parsed document and password wrap to this
 * verified origin, strong ETag and revision before accepting an empty 304. */
function confirmedState(config: WebDavConfig, wrap: string, doc: VaultDoc) {
  const target = fileUrl(normalizeServer(config.url), config.remotePath);
  return sha256Text(JSON.stringify([target, wrap, config.lastEtag, config.lastRevision, doc]));
}

async function readCurrent(input: SyncInput, client: ReturnType<typeof createWebDav>, attempt: number,
  wrap: string, source: VaultDoc) {
  const config = input.config;
  if (!attempt && input.preflight?.config === config) return input.preflight.snapshot;
  if (!attempt && isLocal(config) && !input.preflight && !input.password && !input.decisions &&
      !config.pendingPublish && !config.pendingChanges && config.lastSyncAt && config.lastWrap === wrap && strongEtag(config.lastEtag) &&
      config.lastRevision && config.confirmedState && config.confirmedState === await confirmedState(config, wrap, source)) {
    return client.revalidate(config.remotePath, config.lastEtag, config.lastRevision);
  }
  return client.get(config.remotePath);
}

export async function runSync(input: SyncInput): Promise<SyncOutcome> {
  const check = () => {
    if (input.current && !input.current()) throw new SyncCancelled();
  };
  if (input.direction && input.config.pendingPublish) throw new SyncError(copy.pendingProof);
  const client = createWebDav(input.platform, input.config, check);
  const ownWrap = await wrapFingerprint(input.wrap);
  for (let attempt = 0; attempt < 4; attempt++) {
    // Never accumulate an uncommitted merge or key from a failed If-Match attempt.
    let config = input.config;
    const source = parseDoc(input.doc);
    const sourceHash = () => sha256Text(JSON.stringify([input.key.keyId, ownWrap, source]));
    let doc = source;
    let recoveredPublish = false;
    let approved: SplitPair[] = [];
    let recognisedSplits = 0;
    let key = input.key;
    let wrap = input.wrap;
    const stats = { added: 0, updated: 0, removed: 0 };
    let remoteWrap: string | undefined;
    let legacySource: { path: string; digest: string } | undefined;
    let remoteDoc: VaultDoc | undefined;
    let changedElsewhere = false;
    let keepKey = false;
    try {
      check();
      // Reuse only the exact session-local configuration which was just checked.
      // A lost If-Match forces a real re-read, never another use of the stale result.
      const remote = await readCurrent(input, client, attempt, ownWrap, source);
      check();
      if (remote === "unchanged") {
        keepKey = true;
        return {
          kind:"done", doc, key, wrap, stats, keyReplaced:false, uploaded:false, recoveredPublish:false,
          passwordChangedElsewhere:false, notModified:true, config:{ ...config, lastSyncAt:new Date().toISOString() },
        };
      }
      checkContinuity(config, remote);
      if (!remote && input.direction === "receive") throw new SyncError(copy.empty);
      if (remote) {
        if (config.pendingPublish && await samePublication(config, remote.text)) {
          check();
          recoveredPublish = config.pendingPublish.source === await sourceHash();
          check();
          if (recoveredPublish && wantsLegacy(config)) config = { ...config, legacyMerged:true };
        }
        if (wantsLegacy(config) && !config.lastSyncAt) alreadyExists();
        if (extractLegacyEncrypted(remote.text)) throw new SyncError("В этом файле Pandora 0.x. Укажите отдельное имя для 1.x");
        const env = parseEnvelope(remote.text);
        if (env.kind !== "sync") throw new SyncError("На сервере локальный файл. Для синхронизации нужна зашифрованная копия");
        remoteWrap = await wrapFingerprint(env);
        let payload: unknown;
        if (env.keyId !== key.keyId) {
          if (!input.password) return { kind: "needs-password", reason: "foreign" };
          const opened = await verifyPassword("foreign", unlockEnvelope(env, input.password));
          key = opened.key;
          wrap = envelopeWrap(env);
          payload = opened.payload;
        } else {
          const verified = await openVerified(env, key);
          payload = verified.payload;
          if (remoteWrap !== ownWrap && remoteWrap !== config.lastWrap) {
            // A clock on a detached device is not evidence that its password
            // should replace the server's. Only auto-adopt a strictly newer,
            // bound wrap when we still hold the last known common version.
            const successor = verified.bound && config.lastWrap === ownWrap &&
              Date.parse(env.wrapAt) > Date.parse(wrap.wrapAt);
            if (!successor) {
              if (!input.password) return { kind: "needs-password", reason: "changed" };
              const proof = await verifyPassword("changed", unlockEnvelope(env, input.password));
              proof.key.destroy();
            }
            wrap = envelopeWrap(env);
            changedElsewhere = true;
          }
        }
        check();
        remoteDoc = parseDoc((payload as { doc?: unknown })?.doc);
        if (recoveredPublish) {
          // This is exactly the authenticated result previously approved by
          // this device. Replaying a "keep both" merge would fork it again.
          doc = remoteDoc;
          Object.assign(stats, entryChanges(new Map(source.entries.map(e => [e.id, e])), doc.entries));
        } else {
          const decisions = input.decisions?.etag === remote.etag ? input.decisions?.items : undefined;
          const pending = config.pendingPublish;
          let validSplitSource = false;
          if (pending?.split && !wantsLegacy(config)) {
            const { originals, pairs } = pending.split;
            if (originals === undefined) {
              validSplitSource = pending.source === await sourceHash();
            } else if (originals.length === pairs.length) {
              const actual = await splitOriginals(source, input.key.keyId, ownWrap, pairs, check);
              validSplitSource = !!actual && actual.every((hash, i) => hash === originals[i]);
            }
          }
          if (pending?.split && validSplitSource) {
            check();
            const currentChoices = new Set(decisions?.map(item => item.id));
            if (!pending.split.pairs.some(([id, copy]) => currentChoices.has(id) || currentChoices.has(copy))) {
              const observed = await recogniseSplits(source, remoteDoc, remoteWrap, pending.split, check);
              if (observed) {
                doc = observed;
                approved = pending.split.pairs;
                recognisedSplits = approved.length;
              }
            }
          }
          const merged = await mergeWithChoices(doc, remoteDoc, config.baseline, input.deviceId, decisions, check);
          if (input.direction === "send" && (merged.conflicts.length || key !== input.key ||
              changedElsewhere || !documentsEqual(merged.doc, source))) throw new SyncError(copy.firstReceive);
          if (merged.conflicts.length) {
            if (!strongEtag(remote.etag)) throw new SyncError("Нельзя разрешить конфликт без сильного ETag");
            return { kind: "conflict", etag: remote.etag, items: merged.conflicts };
          }
          doc = merged.doc;
          approved = [...approved, ...merged.pairs];
          Object.assign(stats, recognisedSplits
            ? entryChanges(new Map(source.entries.map(e => [e.id, e])), doc.entries) : merged.stats);
        }
      } else if (!isLocal(config) && config.legacyRemotePath && !config.legacyMerged) {
        if (attempt === 0 && input.preflight?.config === config && input.preflight.legacyReady && !input.password)
          return { kind: "needs-password", reason: "legacy" };
        const legacy = await readLegacy(client, config.legacyRemotePath);
        if (!input.password) return { kind: "needs-password", reason: "legacy" };
        const imported = await verifyPassword("legacy", importLegacyText(legacy.text, input.password, input.deviceId));
        const decisions = input.decisions?.etag === legacy.etag ? input.decisions?.items : undefined;
        const merged = await mergeWithChoices(doc, parseDoc(imported.doc), config.baseline, input.deviceId, decisions, check);
        if (merged.conflicts.length) {
          if (!strongEtag(legacy.etag)) throw new SyncError("Проверьте старую копию через импорт записей: отсутствует ETag");
          return { kind: "conflict", etag: legacy.etag, items: merged.conflicts };
        }
        doc = merged.doc;
        Object.assign(stats, merged.stats);
        legacySource = { path: config.legacyRemotePath, digest: await legacyDigest(legacy.text) };
        config = { ...config, legacyMerged: true };
      }

      check();
      const fingerprint = await wrapFingerprint(wrap);
      const receiving = input.direction === "receive";
      const common = await baseline(receiving && remoteDoc ? remoteDoc : doc, check);
      const upload = !remoteDoc || !documentsEqual(doc, remoteDoc) || remoteWrap !== fingerprint;
      let meta: { etag: string | null; revision?: number } | null = remote ? { etag: remote.etag, revision: remote.revision } : null;
      const next = { ...config, lastSyncAt: new Date().toISOString(), lastWrap: fingerprint, baseline: common };
      delete next.pendingPublish;
      delete next.confirmedState;
      delete next.pendingChanges;
      if (receiving && upload) {
        next.pendingChanges = true;
        next.lastWrap = remoteWrap!;
      } else if (upload) {
        if (remote && !strongEtag(remote.etag)) {
          throw new SyncError("Сервер не поддерживает сильный ETag. Перезапись без проверки версии запрещена");
        }
        await input.beforePublish?.({ doc, key, wrap, config: next });
        check();
        const env = await sealEnvelope({ kind: "sync", key, wrap, payload: { doc }, deviceId: input.deviceId });
        check();
        const text = JSON.stringify(env);
        const manual = remote && input.decisions?.etag === remote.etag && input.decisions.items.length > 0;
        if (input.rememberPublish && (manual || legacySource || input.trackPublication)) {
          // No proposed plaintext, field choices or unconfirmed revisions.
          const proof: PendingPublish = { source: await sourceHash(), snapshot: await sha256Text(text) };
          if (manual && approved.length) {
            const split = await splitReceipt(doc, fingerprint, approved, check);
            if (split) {
              const originals = input.trackPublication
                ? await splitOriginals(source, input.key.keyId, ownWrap, approved, check)
                : undefined;
              proof.split = originals ? { ...split, originals } : split;
            }
          }
          check();
          await input.rememberPublish(proof);
          check();
        }
        if (legacySource) {
          // A 0.x client may write while Argon2 or the merge is in progress.
          // Never PUT the old path. Recheck its exact encrypted bytes as late as
          // possible, even on services without ETags for read-only resources.
          const now = await client.get(legacySource.path);
          if (!now || await legacyDigest(now.text) !== legacySource.digest) {
            throw new SyncError("Старая копия изменилась. Закройте Pandora 0.x на остальных устройствах и повторите импорт");
          }
          check();
        }
        meta = await client.put(config.remotePath, text, remote?.etag ?? null, !remote);
        if (!meta) continue;
        if (isLocal(config) && meta.revision! <= (remote?.revision ?? 0)) throw new SyncError("Сервер не подтвердил новую ревизию");
      }
      check();
      const completed = { ...next, lastEtag: meta?.etag ?? null, lastRevision: meta?.revision };
      if (isLocal(config) && !completed.pendingChanges) completed.confirmedState = await confirmedState(completed, fingerprint, doc);
      check();
      keepKey = true;
      return {
        kind: "done", doc, key, wrap, stats, keyReplaced: key !== input.key, uploaded: upload && !receiving, recoveredPublish,
        ...(recognisedSplits ? { recognisedSplits } : {}),
        passwordChangedElsewhere: changedElsewhere, config: completed,
      };
    } finally {
      if (!keepKey && key !== input.key) key.destroy();
    }
  }
  throw new SyncError("Файл меняется на другом устройстве. Повторите синхронизацию позже");
}
