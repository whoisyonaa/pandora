import type { Platform } from "./types";

type Bridge = {
  version: string;
  vault: { read(): Promise<string | null>; write(text: string): Promise<void>; backups(): Promise<{ name: string; at: string }[]>; readBackup(name: string): Promise<string> };
  legacy: { read(): Promise<string | null>; clear(): Promise<void> };
  unlock: Platform["unlock"];
  http: Platform["http"];
  copySecret(text: string, seconds: number): Promise<void>;
  setScreenProtection(enabled: boolean): Promise<void>;
  saveExport(fileName: string, text: string): Promise<"saved" | "cancelled">;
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
    http: (r) => bridge.http(r),
    copySecret: (t, s) => bridge.copySecret(t, s),
    setScreenProtection: (e) => bridge.setScreenProtection(e),
    saveExport: (name, text) => bridge.saveExport(name, text),
    openExternal: (url) => void bridge.openExternal(url),
    onSystemLock: (cb) => bridge.onSystemLock(cb),
    onAppState: () => () => undefined,
    onBack: () => () => undefined,
    exitApp: () => window.close(),
  };
}
