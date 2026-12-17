import { vaultRevision } from "../core/bytes";
import { legacyDigest } from "../core/legacy";
import type { Platform } from "../platform/types";

/** In-memory platform for store and UI tests. */
export function memoryPlatform(opts: { legacy?: string | null } = {}) {
  const state = {
    vault: null as string | null,
    writes: [] as string[],
    legacy: opts.legacy ?? null,
    clipboard: "",
    pin: null as null | { key: string; keyId: string; pin: string; failures: number },
  };
  const p: Platform = {
    kind: "web",
    version: "test",
    supportsBiometrics: false,
    vaultFile: {
      read: async () => state.vault,
      write: async (t, _preserve, expected) => {
        await new Promise((r) => setTimeout(r, Math.random() * 5));
        const current = state.vault;
        if (await vaultRevision(current) !== expected || current !== state.vault) throw new Error("Изменена версия");
        state.vault = t;
        state.writes.push(t);
      },
      backups: async () => [],
      readBackup: async () => {
        throw new Error("none");
      },
    },
    legacy: {
      read: async () => state.legacy,
      clear: async (digest) => {
        if (!state.legacy || await legacyDigest(state.legacy) !== digest) throw new Error("Копия изменилась");
        state.legacy = null;
      },
    },
    unlock: {
      status: async () => ({ pin: !!state.pin, biometric: false, biometricAvailable: false, attemptsLeft: state.pin ? 5 - state.pin.failures : 5, keyId: state.pin?.keyId ?? null }),
      enrollPin: async (key, keyId, pin) => {
        state.pin = { key, keyId, pin, failures: 0 };
      },
      unlockPin: async (pin) => {
        if (!state.pin) throw new Error("no pin");
        if (pin === state.pin.pin) return { key: state.pin.key, keyId: state.pin.keyId, attemptsLeft: 5 };
        state.pin.failures += 1;
        const left = 5 - state.pin.failures;
        if (left <= 0) state.pin = null;
        return { attemptsLeft: Math.max(0, left) };
      },
      enrollBiometric: async () => undefined,
      unlockBiometric: async () => {
        throw new Error("no");
      },
      disableBiometric: async () => undefined,
      clear: async () => {
        state.pin = null;
      },
    },
    http: async () => ({ status: 500, body: "", headers: {} }),
    copySecret: async (t) => {
      state.clipboard = t;
    },
    setScreenProtection: async () => undefined,
    saveExport: async () => "saved",
    openExternal: () => undefined,
    onSystemLock: () => () => undefined,
    onAppState: () => () => undefined,
    onBack: () => () => undefined,
    exitApp: () => undefined,
  };
  return { p, state };
}
