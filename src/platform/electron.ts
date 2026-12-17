import { writeToChosenFile, type Destination } from "./export";
import type { Platform } from "./types";

type Bridge = Destination & {
  version: string;
  vault: Platform["vaultFile"];
  legacy: Platform["legacy"];
  unlock: Platform["unlock"];
  http: Platform["http"];
  fetchIcon(host: string): Promise<string | null>;
  copySecret(text: string, seconds: number): Promise<void>;
  setScreenProtection(enabled: boolean): Promise<void>;
  openExternal(url: string): Promise<void>;
  onSystemLock(cb: () => void): () => void;
  setTitleBarTheme?(theme: "dark" | "light"): void;
};

declare global {
  interface Window {
    pandora?: Bridge;
  }
}

export function electronPlatform(bridge: Bridge): Platform {
  return {
    kind: "electron",
    version: bridge.version,
    supportsBiometrics: false,
    vaultFile: bridge.vault,
    legacy: bridge.legacy,
    unlock: bridge.unlock,
    fetchIcon: (host) => bridge.fetchIcon(host),
    http: (r) => bridge.http(r),
    copySecret: (t, s) => bridge.copySecret(t, s),
    setScreenProtection: (e) => bridge.setScreenProtection(e),
    saveExport: (name, _mime, prepare) => writeToChosenFile(bridge, name, prepare),
    openExternal: (url) => void bridge.openExternal(url),
    onSystemLock: (cb) => bridge.onSystemLock(cb),
    onAppState: () => () => undefined,
    onBack: () => () => undefined,
    exitApp: () => window.close(),
  };
}
