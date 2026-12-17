import { vaultRevision } from "../core/bytes";
import { clearLegacyLocal, LEGACY_STORAGE_KEY } from "../core/legacy";
import type { Platform } from "./types";

/** Browser preview for development only. Production builds refuse to run in a plain browser. */
export function webPlatform(): Platform {
  const KEY = "pandora.dev.vault.v2";
  return {
    kind: "web",
    version: "dev",
    supportsBiometrics: false,
    vaultFile: {
      read: async () => localStorage.getItem(KEY),
      write: async (text, _preserve, expected) => {
        const current = localStorage.getItem(KEY);
        if (await vaultRevision(current) !== expected || localStorage.getItem(KEY) !== current)
          throw new Error("Основной файл изменился. Повторите чтение");
        localStorage.setItem(KEY, text);
      },
      backups: async () => [],
      readBackup: async () => {
        throw new Error("Нет резервных копий");
      },
    },
    legacy: {
      read: async () => localStorage.getItem(LEGACY_STORAGE_KEY),
      clear: (digest) => clearLegacyLocal(digest),
    },
    unlock: {
      status: async () => ({ pin: false, biometric: false, biometricAvailable: false, attemptsLeft: 0, keyId: null }),
      enrollPin: async () => {
        throw new Error("PIN доступен в приложении для Windows и Android");
      },
      unlockPin: async () => ({ attemptsLeft: 0 }),
      enrollBiometric: async () => {
        throw new Error("Биометрия доступна на Android");
      },
      unlockBiometric: async () => {
        throw new Error("Биометрия доступна на Android");
      },
      disableBiometric: async () => undefined,
      clear: async () => undefined,
    },
    async http(r) {
      const res = await fetch(r.url, { method: r.method, headers: r.headers, body: r.body, cache: "no-store", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer" });
      return { status: res.status, body: await res.text(), headers: Object.fromEntries(res.headers.entries()) };
    },
    async copySecret(text, seconds) {
      await navigator.clipboard.writeText(text);
      if (seconds > 0) setTimeout(() => {
        void navigator.clipboard.readText().then((current) => {
          if (current === text) return navigator.clipboard.writeText("");
        }).catch(() => undefined);
      }, seconds * 1000);
    },
    setScreenProtection: async () => undefined,
    async saveExport(fileName, mime, prepare) {
      const text = await prepare();
      const url = URL.createObjectURL(new Blob([text], { type: mime }));
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      return "saved";
    },
    openExternal: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
    onSystemLock: () => () => undefined,
    onAppState(cb) {
      const h = () => cb(document.visibilityState === "visible");
      document.addEventListener("visibilitychange", h);
      return () => document.removeEventListener("visibilitychange", h);
    },
    onBack: () => () => undefined,
    exitApp: () => undefined,
  };
}
