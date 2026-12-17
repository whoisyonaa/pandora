import { deriveDigest } from "./derive";
import { buf, fromBase64, fromUtf8, randomBytes, toBase64, utf8, wipe } from "./bytes";

/**
 * Pandora vault format v2.
 *
 *   master password --Argon2id(salt)--> KEK --AES-GCM--> wraps a random 256-bit vault key
 *   vault key --AES-GCM (fresh IV every save)--> payload JSON
 *
 * Every header field that matters is bound to the ciphertext as AES-GCM additional data,
 * so a tampered header fails authentication instead of silently weakening the vault.
 * The expensive KDF runs once per unlock, not on every save (0.x re-ran PBKDF2 on each edit).
 */

export const FORMAT = "pandora-vault" as const;
export const VERSION = 2 as const;

export type KdfParams = {
  alg: "argon2id";
  /** Memory in KiB. */
  m: number;
  t: number;
  p: number;
  salt: string;
};

export type Sealed = { iv: string; ct: string };

export type KeyWrap = {
  kdf: KdfParams;
  keyId: string;
  wrappedKey: Sealed;
  /** When this password wrap was made. Bound into the AAD; sync adopts the newest wrap. */
  wrapAt: string;
};

export type Envelope = {
  format: typeof FORMAT;
  version: typeof VERSION;
  kind: "local" | "sync";
  kdf: KdfParams;
  keyId: string;
  wrappedKey: Sealed;
  wrapAt: string;
  payload: Sealed;
  updatedAt: string;
  deviceId: string;
};

export const DEFAULT_KDF = { m: 64 * 1024, t: 3, p: 1 } as const;
const LIMITS = { mMin: 19 * 1024, mMax: 1024 * 1024, tMin: 2, tMax: 12, pMin: 1, pMax: 4 };

export class WrongPasswordError extends Error {
  constructor() {
    super("Неверный мастер-пароль");
    this.name = "WrongPasswordError";
  }
}

export class CorruptVaultError extends Error {
  constructor(message = "Файл хранилища повреждён или изменён") {
    super(message);
    this.name = "CorruptVaultError";
  }
}

/** In-memory vault key. Raw bytes are kept only so the key can be wrapped for PIN/biometric unlock. */
export class VaultKey {
  private destroyed = false;
  private keyPromise: Promise<CryptoKey> | null = null;

  constructor(
    private readonly raw: Uint8Array,
    readonly keyId: string,
  ) {
    if (raw.length !== 32) throw new Error("Vault key must be 32 bytes");
  }

  static generate(): VaultKey {
    return new VaultKey(randomBytes(32), toBase64(randomBytes(9)));
  }

  static fromExport(rawB64: string, keyId: string): VaultKey {
    return new VaultKey(fromBase64(rawB64), keyId);
  }

  cryptoKey(): Promise<CryptoKey> {
    if (this.destroyed) throw new Error("Хранилище заблокировано");
    this.keyPromise ??= crypto.subtle.importKey("raw", buf(this.raw), "AES-GCM", false, ["encrypt", "decrypt"]);
    return this.keyPromise;
  }

  /** Base64 of the raw key, for handing to the OS keystore. Callers must not persist it in plaintext. */
  exportRaw(): string {
    if (this.destroyed) throw new Error("Хранилище заблокировано");
    return toBase64(this.raw);
  }

  destroy() {
    this.destroyed = true;
    wipe(this.raw);
    this.keyPromise = null;
  }
}

export function normalizePassword(password: string): string {
  return password.normalize("NFC");
}

function assertKdf(kdf: KdfParams) {
  const ok =
    kdf?.alg === "argon2id" &&
    Number.isSafeInteger(kdf.m) && kdf.m >= LIMITS.mMin && kdf.m <= LIMITS.mMax &&
    Number.isSafeInteger(kdf.t) && kdf.t >= LIMITS.tMin && kdf.t <= LIMITS.tMax &&
    Number.isSafeInteger(kdf.p) && kdf.p >= LIMITS.pMin && kdf.p <= LIMITS.pMax &&
    typeof kdf.salt === "string" && fromBase64(kdf.salt).length === 16;
  if (!ok) throw new CorruptVaultError("Недопустимые параметры KDF в файле хранилища");
}

async function deriveKek(password: string, kdf: KdfParams): Promise<CryptoKey> {
  assertKdf(kdf);
  const hash = await deriveDigest({
    password:utf8(normalizePassword(password)), m:kdf.m, t:kdf.t, p:kdf.p, salt:kdf.salt,
  });
  const raw = buf(hash);
  try {
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt", "decrypt"]);
  } finally {
    wipe(hash);
    new Uint8Array(raw).fill(0);
  }
}

const kdfTag = (k: KdfParams) => `${k.alg}/${k.m}/${k.t}/${k.p}/${k.salt}`;
const wrapAad = (keyId: string, kdf: KdfParams, wrapAt: string) => utf8(`${FORMAT}/${VERSION}/key/${keyId}/${kdfTag(kdf)}/${wrapAt}`);
const payloadAad = (kind: Envelope["kind"], keyId: string) => utf8(`${FORMAT}/${VERSION}/payload/${kind}/${keyId}`);

async function seal(key: CryptoKey, plaintext: Uint8Array, aad: Uint8Array): Promise<Sealed> {
  const iv = randomBytes(12);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(aad) }, key, buf(plaintext));
  return { iv: toBase64(iv), ct: toBase64(new Uint8Array(ct)) };
}

async function open(key: CryptoKey, sealed: Sealed, aad: Uint8Array): Promise<Uint8Array> {
  const iv = fromBase64(sealed.iv);
  const ct = fromBase64(sealed.ct);
  if (iv.length !== 12 || ct.length < 16) throw new CorruptVaultError();
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: buf(iv), additionalData: buf(aad) }, key, buf(ct));
  return new Uint8Array(pt);
}

export async function wrapVaultKey(key: VaultKey, password: string, params: Omit<KdfParams, "alg" | "salt"> = DEFAULT_KDF, after?: string): Promise<KeyWrap> {
  const kdf: KdfParams = { alg: "argon2id", m: params.m, t: params.t, p: params.p, salt: toBase64(randomBytes(16)) };
  const kek = await deriveKek(password, kdf);
  const raw = fromBase64(key.exportRaw());
  try {
    const wrapAt = new Date(Math.max(Date.now(), after ? Date.parse(after) + 1 : 0)).toISOString();
    const wrappedKey = await seal(kek, raw, wrapAad(key.keyId, kdf, wrapAt));
    return { kdf, keyId: key.keyId, wrappedKey, wrapAt };
  } finally {
    wipe(raw);
  }
}

export async function unwrapVaultKey(wrap: KeyWrap, password: string): Promise<VaultKey> {
  const kek = await deriveKek(password, wrap.kdf);
  let raw: Uint8Array;
  try {
    raw = await open(kek, wrap.wrappedKey, wrapAad(wrap.keyId, wrap.kdf, wrap.wrapAt));
  } catch (error) {
    if (error instanceof CorruptVaultError) throw error;
    throw new WrongPasswordError();
  }
  if (raw.length !== 32) throw new CorruptVaultError();
  return new VaultKey(raw, wrap.keyId);
}

/**
 * Format 2.0 authenticated the wrap and payload independently. New vault payloads also
 * bind the public wrap to the ciphertext so a synced password change can be verified
 * without retaining the master password. Older readers ignore this extra payload key.
 */
export async function wrapFingerprint(w: KeyWrap): Promise<string> {
  const data = JSON.stringify([w.keyId, kdfTag(w.kdf), w.wrapAt, w.wrappedKey.iv, w.wrappedKey.ct]);
  return toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", buf(utf8(data)))));
}

type EnvelopeInput = {
  kind: Envelope["kind"];
  key: VaultKey;
  wrap: KeyWrap;
  payload: unknown;
  deviceId: string;
};

async function serializePayload(args: EnvelopeInput, updatedAt: string) {
  if (args.wrap.keyId !== args.key.keyId) throw new Error("Key wrap does not belong to this vault key");
  const value = args.payload && typeof args.payload === "object" && "doc" in args.payload
    ? { ...args.payload, _binding: [await wrapFingerprint(args.wrap), updatedAt, args.deviceId] }
    : args.payload;
  return utf8(JSON.stringify(value));
}

function envelope(args: EnvelopeInput, payload: Sealed, updatedAt: string): Envelope {
  return {
    format: FORMAT,
    version: VERSION,
    kind: args.kind,
    kdf: args.wrap.kdf,
    keyId: args.key.keyId,
    wrappedKey: args.wrap.wrappedKey,
    wrapAt: args.wrap.wrapAt,
    payload,
    updatedAt,
    deviceId: args.deviceId,
  };
}

function sealedSize(args: EnvelopeInput, updatedAt: string, byteLength: number) {
  // AES-GCM: 96-bit IV, 128-bit tag. Base64 consists only of one-byte JSON-safe characters.
  const shell = envelope(args, { iv: "0".repeat(16), ct: "" }, updatedAt);
  return utf8(JSON.stringify(shell)).byteLength + 4 * Math.ceil((byteLength + 16) / 3);
}

export async function envelopeSize(args: EnvelopeInput): Promise<number> {
  const updatedAt = new Date().toISOString();
  const bytes = await serializePayload(args, updatedAt);
  try { return sealedSize(args, updatedAt, bytes.byteLength); }
  finally { wipe(bytes); }
}

export async function sealEnvelope(args: EnvelopeInput): Promise<Envelope> {
  const updatedAt = new Date().toISOString();
  const plaintext = await serializePayload(args, updatedAt);
  try {
    if (sealedSize(args, updatedAt, plaintext.byteLength) > MAX_VAULT_BYTES)
      throw new Error("Хранилище превышает 64 МиБ. Уменьшите размер изображений");
    const payload = await seal(await args.key.cryptoKey(), plaintext, payloadAad(args.kind, args.key.keyId));
    return envelope(args, payload, updatedAt);
  } finally {
    wipe(plaintext);
  }
}

export function isEnvelope(value: unknown): value is Envelope {
  const v = value as Partial<Envelope> | null;
  return Boolean(v && v.format === FORMAT && v.version === VERSION && (v.kind === "local" || v.kind === "sync") && v.kdf && v.wrappedKey && v.payload && typeof v.keyId === "string" && typeof v.wrapAt === "string");
}

export const MAX_VAULT_BYTES = 64 * 1024 * 1024;

export function parseEnvelope(text: string): Envelope {
  if (text.length > MAX_VAULT_BYTES) throw new CorruptVaultError("Файл превышает 64 МиБ");
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new CorruptVaultError("Файл не является хранилищем Pandora");
  }
  if (!isEnvelope(parsed)) throw new CorruptVaultError("Файл не является хранилищем Pandora 1.x");
  try {
    assertKdf(parsed.kdf);
    const sealed = (box: Sealed) => typeof box.ct === "string" && box.ct.length >= 24 && box.ct.length % 4 === 0 &&
      /^[A-Za-z0-9+/]+={0,2}$/.test(box.ct) && fromBase64(box.iv).length === 12;
    if (!sealed(parsed.payload) || !sealed(parsed.wrappedKey) || fromBase64(parsed.wrappedKey.ct).length !== 48 ||
        !parsed.keyId || parsed.keyId.length > 100 || typeof parsed.deviceId !== "string" || parsed.deviceId.length > 100 ||
        !Number.isFinite(Date.parse(parsed.updatedAt)) || !Number.isFinite(Date.parse(parsed.wrapAt))) throw new CorruptVaultError();
  } catch (error) {
    if (error instanceof CorruptVaultError) throw error;
    throw new CorruptVaultError();
  }
  return parsed;
}

export const envelopeWrap = (env: Envelope): KeyWrap => ({ kdf: env.kdf, keyId: env.keyId, wrappedKey: env.wrappedKey, wrapAt: env.wrapAt });

/** Decrypts the payload with an already-unlocked key (same keyId). */
export async function openEnvelope(env: Envelope, key: VaultKey): Promise<unknown> {
  return (await openVerified(env, key)).payload;
}

export async function openVerified(env: Envelope, key: VaultKey): Promise<{ payload: unknown; bound: boolean }> {
  if (env.keyId !== key.keyId) throw new Error("Хранилище зашифровано другим ключом");
  let pt: Uint8Array;
  try {
    pt = await open(await key.cryptoKey(), env.payload, payloadAad(env.kind, env.keyId));
  } catch {
    throw new CorruptVaultError();
  }
  try {
    const payload: unknown = JSON.parse(fromUtf8(pt));
    if (payload && typeof payload === "object" && "doc" in payload && "_binding" in payload) {
      const expected = [await wrapFingerprint(env), env.updatedAt, env.deviceId];
      if (JSON.stringify(payload._binding) !== JSON.stringify(expected)) throw new CorruptVaultError();
      Reflect.deleteProperty(payload, "_binding");
      return { payload, bound: true };
    }
    return { payload, bound: false };
  } catch {
    throw new CorruptVaultError();
  } finally {
    wipe(pt);
  }
}

export async function unlockEnvelope(env: Envelope, password: string): Promise<{ key: VaultKey; payload: unknown }> {
  const key = await unwrapVaultKey(envelopeWrap(env), password);
  try {
    return { key, payload: await openEnvelope(env, key) };
  } catch (error) {
    key.destroy();
    throw error;
  }
}
