import { describe, expect, it } from "vitest";
import { CorruptVaultError, VaultKey, WrongPasswordError, envelopeSize, envelopeWrap, openEnvelope, parseEnvelope, sealEnvelope, unlockEnvelope, wrapVaultKey } from "../crypto";

const FAST = { m: 19 * 1024, t: 2, p: 1 };

describe("vault format v2", () => {
  it("authenticates a synced wrap on a new-format vault payload and does not reuse destroyed keys", async () => {
    const key = VaultKey.generate();
    const wrap = await wrapVaultKey(key, "synthetic key", FAST);
    const env = await sealEnvelope({ kind: "sync", key, wrap, payload: { doc: { schema: 2 } }, deviceId: "test" });
    const { openVerified } = await import("../crypto");
    expect((await openVerified(env, key)).bound).toBe(true);
    expect(await openEnvelope(env, key)).toEqual({ doc: { schema: 2 } });
    await expect(openEnvelope({ ...env, wrapAt: "2020-01-01T00:00:00.000Z" }, key)).rejects.toThrow();
    key.destroy();
    expect(() => key.exportRaw()).toThrow();
    await expect(openEnvelope(env, key)).rejects.toThrow();
  });
  it("budgets the exact serialized AES-GCM snapshot in UTF-8 including Unicode and JSON escapes", async () => {
    const key = VaultKey.generate();
    const wrap = await wrapVaultKey(key, "synthetic key", FAST);
    for (const value of ["", "x", "xx", "🚲 Пример · 東京", 'на "тест"\\строка']) {
      const input = { kind: "local" as const, key, wrap, deviceId: "десктоп", payload: { doc: { note: value } } };
      const actual = JSON.stringify(await sealEnvelope(input));
      expect(await envelopeSize(input)).toBe(new TextEncoder().encode(actual).byteLength);
    }
    key.destroy();
  });

  it("round-trips and rejects a wrong password", async () => {
    const key = VaultKey.generate();
    const wrap = await wrapVaultKey(key, "correct horse battery", FAST);
    const env = await sealEnvelope({ kind: "local", key, wrap, payload: { hello: "мир" }, deviceId: "d1" });
    const text = JSON.stringify(env);
    expect(text).not.toContain("мир");
    const opened = await unlockEnvelope(parseEnvelope(text), "correct horse battery");
    expect(opened.payload).toEqual({ hello: "мир" });
    await expect(unlockEnvelope(parseEnvelope(text), "wrong")).rejects.toBeInstanceOf(WrongPasswordError);
  });

  it("normalises unicode so composed and decomposed input unlock the same vault", async () => {
    const key = VaultKey.generate();
    const wrap = await wrapVaultKey(key, "ёлка-пароль".normalize("NFD"), FAST);
    const env = await sealEnvelope({ kind: "local", key, wrap, payload: 1, deviceId: "d" });
    await expect(unlockEnvelope(env, "ёлка-пароль".normalize("NFC"))).resolves.toBeTruthy();
  });

  it("detects header tampering via AAD", async () => {
    const key = VaultKey.generate();
    const wrap = await wrapVaultKey(key, "pw-123456", FAST);
    const env = await sealEnvelope({ kind: "local", key, wrap, payload: { a: 1 }, deviceId: "d" });
    await expect(openEnvelope({ ...env, kind: "sync" }, key)).rejects.toBeInstanceOf(CorruptVaultError);
    expect(() => parseEnvelope(JSON.stringify({ ...env, kdf: { ...env.kdf, m: 1024 } }))).toThrow(CorruptVaultError);
  });

  it("saves without re-running the KDF and survives a password change", async () => {
    const key = VaultKey.generate();
    const wrap1 = await wrapVaultKey(key, "old-password", FAST);
    const env1 = await sealEnvelope({ kind: "sync", key, wrap: wrap1, payload: 1, deviceId: "a" });
    const env2 = await sealEnvelope({ kind: "sync", key, wrap: envelopeWrap(env1), payload: 2, deviceId: "a" });
    expect(env2.payload.iv).not.toBe(env1.payload.iv);
    const wrap2 = await wrapVaultKey(key, "new-password", FAST);
    const env3 = await sealEnvelope({ kind: "sync", key, wrap: wrap2, payload: 3, deviceId: "a" });
    await expect(unlockEnvelope(env3, "old-password")).rejects.toBeInstanceOf(WrongPasswordError);
    expect((await unlockEnvelope(env3, "new-password")).payload).toBe(3);
    // A device that is still unlocked with the same key reads the new file without the new password.
    expect(await openEnvelope(env3, key)).toBe(3);
  });
});
