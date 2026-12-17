import { CorruptVaultError, MAX_VAULT_BYTES, envelopeSize, envelopeWrap, openEnvelope, parseEnvelope, sealEnvelope, unlockEnvelope, type Envelope, type KeyWrap, type VaultKey } from "../core/crypto";
import { vaultRevision } from "../core/bytes";
import { parseDoc, parseLocal } from "../core/schema";
import type { LocalState, VaultDoc } from "../core/types";
import { defaultLocal } from "../core/vault";
import type { Platform } from "../platform/types";

export type Session = { key: VaultKey; wrap: KeyWrap; doc: VaultDoc; local: LocalState };
export type BackupInfo = { name: string; at: string };
export type DiskState = {
  env: Envelope | null;
  damagedRevision?: string;
  backups: BackupInfo[];
  issue: "missing" | "corrupt" | "read" | null;
  notice: string | null;
};

export function payloadToSession(payload: unknown, key: VaultKey, wrap: KeyWrap): Session {
  const p = payload as { doc?: unknown; local?: unknown };
  try {
    return { key, wrap, doc: parseDoc(p?.doc), local: p?.local ? parseLocal(p.local) : defaultLocal() };
  } catch {
    throw new CorruptVaultError("Данные хранилища не прошли проверку. Файл не изменён");
  }
}

export async function inspectDisk(p: Platform): Promise<DiskState> {
  let backups: BackupInfo[] = [];
  let listingFailed = false;
  try {
    backups = await p.vaultFile.backups();
  } catch {
    listingFailed = true;
  }
  let raw: string | null;
  try {
    raw = await p.vaultFile.read();
  } catch {
    return { env: null, backups, issue: "read", notice: "Нет доступа к основному файлу. Проверьте доступ и повторите чтение" };
  }
  if (raw === null) {
    if (listingFailed) return { env: null, backups, issue: "read", notice: "Не удалось проверить резервные копии" };
    if (backups.length) return { env: null, backups, issue: "missing", notice: "Основной файл не найден. Доступны резервные копии" };
    return { env: null, backups, issue: null, notice: null };
  }
  try {
    const env = parseEnvelope(raw);
    if (env.kind !== "local") throw new CorruptVaultError();
    return { env, backups, issue: null, notice: listingFailed ? "Список копий недоступен" : null };
  } catch {
    return { env: null, damagedRevision: await vaultRevision(raw), backups, issue: "corrupt", notice: "Основной файл повреждён. Проверьте копию перед восстановлением" };
  }
}

/** A write that completed but cannot be verified must not be followed by another automatic write. */
export class UnverifiedWrite extends Error {
  constructor() {
    super("Запись не удалось подтвердить. Повторно откройте хранилище и проверьте копии");
  }
}

async function confirmedDisk(p: Platform, preserveCurrent: boolean, expected: Envelope | null, damagedRevision?: string) {
  // Avoid an automatic overwrite when a backup tool, another process or a
  // previous ambiguous native write has changed the file since we opened it.
  const before = await p.vaultFile.read();
  if (damagedRevision && (!preserveCurrent || expected || await vaultRevision(before) !== damagedRevision))
    throw new UnverifiedWrite();
  if (expected) {
    if (before === null) throw new UnverifiedWrite();
    let present: Envelope;
    try { present = parseEnvelope(before); } catch { throw new UnverifiedWrite(); }
    const sameMetadata = JSON.stringify({ ...present, payload: null }) === JSON.stringify({ ...expected, payload: null });
    if (!sameMetadata || present.payload.iv !== expected.payload.iv || present.payload.ct !== expected.payload.ct)
      throw new UnverifiedWrite();
  } else if (before !== null) {
    if (!damagedRevision) throw new UnverifiedWrite();
    // Recovery may explicitly replace a corrupted file after backing it up,
    // never a valid vault which appeared after the confirmation dialog.
    let valid = true;
    try { parseEnvelope(before); } catch { valid = false; }
    if (valid) throw new UnverifiedWrite();
  }
  return before;
}

/** Check the exact on-disk state before retiring an earlier version. */
export async function confirmCurrentVault(p: Platform, expected: Envelope | null) {
  if (!expected) throw new UnverifiedWrite();
  await confirmedDisk(p, false, expected);
}

/**
 * A sync snapshot contains only the shared document; the on-device file also
 * needs room for the encrypted merge baseline and provider settings. Check it
 * before publishing, reserving even a maximally escaped ETag in the response.
 * This is not a claim that future physical disk writes cannot fail.
 */
export async function canPersistSync(p: Platform, deviceId: string, s: Session, expected: Envelope | null) {
  const config = s.local.webdav;
  if (!config) throw new Error("Синхронизация отключена");
  const local = parseLocal({ ...s.local, webdav: {
    ...config, lastEtag: '"' + "\\".repeat(496) + '"',
    ...(config.provider === "local" ? { lastRevision: Number.MAX_SAFE_INTEGER, confirmedState: "0".repeat(64) } : {}),
  } });
  const size = await envelopeSize({ kind: "local", key: s.key, wrap: s.wrap, deviceId,
    payload: { doc: s.doc, local } });
  if (size > MAX_VAULT_BYTES)
    throw new Error("С настройками синхронизации хранилище превысит 64 МиБ. Сервер не изменён");
  await confirmedDisk(p, false, expected);
}

export async function writeVerified(
  p: Platform, deviceId: string, s: Session, preserveCurrent: boolean, expected: Envelope | null, damagedRevision?: string,
): Promise<Envelope> {
  const payload = { doc: parseDoc(s.doc), local: parseLocal(s.local) };
  const env = await sealEnvelope({ kind: "local", key: s.key, wrap: s.wrap, payload, deviceId });
  const text = JSON.stringify(env);
  if (text.length > MAX_VAULT_BYTES) throw new Error("Хранилище превышает 64 МиБ. Уменьшите размер изображений");
  // Validate and decrypt before the file can replace a good copy.
  const plain = await openEnvelope(parseEnvelope(text), s.key);
  if (JSON.stringify(plain) !== JSON.stringify(payload)) throw new CorruptVaultError();
  const before = await confirmedDisk(p, preserveCurrent, expected, damagedRevision);
  const expectedRevision = await vaultRevision(before);
  try {
    await p.vaultFile.write(text, preserveCurrent, expectedRevision);
  } catch (error) {
    // The IPC result can be lost *after* rename. A retry using stale state
    // must not undo a successful password change or restored snapshot.
    const after = await p.vaultFile.read().catch(() => undefined);
    if (after !== before) throw new UnverifiedWrite();
    throw error;
  }
  const check = await p.vaultFile.read().catch(() => null);
  if (check !== text) throw new UnverifiedWrite();
  return env;
}

/** The local settings inside a backup must never activate sync or device credentials on this device. */
export async function readArchive(text: string, password: string): Promise<Session> {
  const env = parseEnvelope(text);
  const opened = await unlockEnvelope(env, password);
  try {
    const doc = parseDoc((opened.payload as { doc?: unknown })?.doc);
    return { key: opened.key, wrap: envelopeWrap(env), doc, local: defaultLocal() };
  } catch (error) {
    opened.key.destroy();
    throw error;
  }
}
