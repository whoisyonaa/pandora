import { App } from "@capacitor/app";
import { registerPlugin } from "@capacitor/core";
import androidRelease from "../../android/version.json";
import { writeToChosenFile } from "./export";
import { clearLegacyLocal, LEGACY_STORAGE_KEY } from "../core/legacy";
import type { Platform, PinResult, UnlockStatus } from "./types";

type NativePlugin = {
  status(): Promise<UnlockStatus>;
  enrollPin(o: { key: string; keyId: string; pin: string }): Promise<void>;
  unlockPin(o: { pin: string }): Promise<PinResult>;
  enrollBiometric(o: { key: string; keyId: string }): Promise<void>;
  unlockBiometric(o: { title: string; cancel: string }): Promise<{ key: string; keyId: string }>;
  disableBiometric(): Promise<void>;
  clearUnlock(): Promise<void>;
  clearLegacyAuth(): Promise<void>;
  setSecureScreen(o: { enabled: boolean }): Promise<void>;
  copySecret(o: { text: string; clearAfterMs: number }): Promise<void>;
  appVersion(): Promise<{ version: string }>;
  openProjectLink(o: { url: string }): Promise<void>;
};

const Export = registerPlugin<{
  choose(o: { name: string }): Promise<{ ticket?: string }>;
  finish(o: { ticket: string; cancel: true } | { ticket: string; text: string }): Promise<void>;
}>("PandoraExport");

const Native = registerPlugin<NativePlugin>("PandoraNative");
const Network = registerPlugin<{
  request: Platform["http"];
  favicon(o: { host: string }): Promise<{ icon?: string }>;
}>("PandoraNetwork");
const Files = registerPlugin<{
  read(): Promise<{ text: string | null }>;
  write(o: { text: string; preserve: boolean; expected: string }): Promise<void>;
  backups(): Promise<{ entries: { name: string; mtime: number }[] }>;
  readBackup(o: { name: string }): Promise<{ text: string }>;
}>("PandoraFiles");

export async function androidPlatform(): Promise<Platform> {
  const version = await Native.appVersion().then((v) => v.version).catch(() => androidRelease.versionName);
  const biometricAvailable = await Native.status().then((s) => s.biometricAvailable).catch(() => false);
  return {
    kind: "android",
    version,
    supportsBiometrics: biometricAvailable,
    vaultFile: {
      read: async () => (await Files.read()).text,
      write: (text, preserve, expected) => Files.write({ text, preserve, expected }),
      backups: async () => (await Files.backups()).entries.map(({ name, mtime }) => ({ name, at: new Date(mtime).toISOString() })),
      readBackup: async (name) => (await Files.readBackup({ name })).text,
    },
    legacy: {
      // Release upgrades retain the old origin and appId. Preview uses an independent applicationId.
      read: async () => localStorage.getItem(LEGACY_STORAGE_KEY),
      clear: (digest) => clearLegacyLocal(digest, () => Native.clearLegacyAuth()),
    },
    unlock: {
      status: () => Native.status(),
      enrollPin: (key, keyId, pin) => Native.enrollPin({ key, keyId, pin }),
      unlockPin: (pin) => Native.unlockPin({ pin }),
      enrollBiometric: (key, keyId) => Native.enrollBiometric({ key, keyId }),
      unlockBiometric: () => Native.unlockBiometric({ title: "Вход в Pandora", cancel: "Отмена" }),
      disableBiometric: () => Native.disableBiometric(),
      clear: () => Native.clearUnlock(),
    },
    http: (r) => Network.request(r),
    fetchIcon: async (host) => (await Network.favicon({ host })).icon ?? null,
    copySecret: (text, seconds) => Native.copySecret({ text, clearAfterMs: seconds * 1000 }),
    setScreenProtection: (enabled) => Native.setSecureScreen({ enabled }),
    saveExport: (name, _mime, prepare) => writeToChosenFile({
      chooseExport: (name) => Export.choose({ name }),
      finishExport: (ticket, text) => Export.finish(text === null ? { ticket, cancel: true } : { ticket, text }),
    }, name, prepare),
    openExternal: (url) => {
      if (url === "https://app.koofr.net/" || /^https:\/\/github\.com\/whoisyonaa\/pandora(?:$|\/releases(?:$|\/tag\/))/.test(url)) {
        void Native.openProjectLink({ url }).catch(() => undefined);
      } else void window.open(url, "_blank", "noopener,noreferrer");
    },
    onSystemLock: () => () => undefined,
    onAppState(cb) {
      const h = App.addListener("appStateChange", (s) => cb(s.isActive));
      return () => void h.then((x) => x.remove());
    },
    onBack(cb) {
      const h = App.addListener("backButton", () => {
        if (!cb()) void App.minimizeApp();
      });
      return () => void h.then((x) => x.remove());
    },
    exitApp: () => void App.exitApp(),
  };
}
