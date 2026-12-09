import { App } from "@capacitor/app";
import { CapacitorHttp, registerPlugin } from "@capacitor/core";
import { Directory, Encoding, Filesystem } from "@capacitor/filesystem";
import { Share } from "@capacitor/share";
import { LEGACY_LOCAL_KEYS, LEGACY_STORAGE_KEY } from "../core/legacy";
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
};

const Native = registerPlugin<NativePlugin>("PandoraNative");
const FILE = "vault.pdv";
const BACKUPS = 5;

async function exists(path: string) {
  try {
    await Filesystem.stat({ path, directory: Directory.Data });
    return true;
  } catch {
    return false;
  }
}

async function readText(path: string): Promise<string> {
  const r = await Filesystem.readFile({ path, directory: Directory.Data, encoding: Encoding.UTF8 });
  return typeof r.data === "string" ? r.data : await r.data.text();
}

const BACKUP_INTERVAL_MS = 15 * 60 * 1000;

async function backupDue(): Promise<boolean> {
  try {
    const st = await Filesystem.stat({ path: `backups/${FILE}.1`, directory: Directory.Data });
    return Date.now() - Number(st.mtime) > BACKUP_INTERVAL_MS;
  } catch {
    return true;
  }
}

export async function androidPlatform(): Promise<Platform> {
  const version = await Native.appVersion().then((v) => v.version).catch(() => "1.0.0");
  const biometricAvailable = await Native.status().then((s) => s.biometricAvailable).catch(() => false);
  return {
    kind: "android",
    version,
    supportsBiometrics: biometricAvailable,
    vaultFile: {
      async read() {
        return (await exists(FILE)) ? readText(FILE) : null;
      },
      async write(text) {
        if (await exists(FILE) && (await backupDue())) {
          // Rotate backups (at most every 15 minutes, so they cover real history): vault.pdv.1 is the newest.
          for (let i = BACKUPS - 1; i >= 1; i -= 1) {
            if (await exists(`backups/${FILE}.${i}`)) await Filesystem.rename({ from: `backups/${FILE}.${i}`, to: `backups/${FILE}.${i + 1}`, directory: Directory.Data });
          }
          await Filesystem.copy({ from: FILE, to: `backups/${FILE}.1`, directory: Directory.Data }).catch(async () => {
            await Filesystem.mkdir({ path: "backups", directory: Directory.Data, recursive: true });
            await Filesystem.copy({ from: FILE, to: `backups/${FILE}.1`, directory: Directory.Data });
          });
        }
        await Filesystem.writeFile({ path: `${FILE}.tmp`, data: text, directory: Directory.Data, encoding: Encoding.UTF8 });
        const check = await readText(`${FILE}.tmp`);
        // The tmp file is verified before it replaces the live vault.
        if (check !== text) throw new Error("Не удалось записать хранилище: проверка записи не прошла");
        await Filesystem.rename({ from: `${FILE}.tmp`, to: FILE, directory: Directory.Data });
      },
      async backups() {
        try {
          const list = await Filesystem.readdir({ path: "backups", directory: Directory.Data });
          return list.files
            .filter((f) => f.name.startsWith(FILE))
            .map((f) => ({ name: f.name, at: new Date(Number(f.mtime) || 0).toISOString() }))
            .sort((a, b) => b.at.localeCompare(a.at));
        } catch {
          return [];
        }
      },
      readBackup: (name) => readText(`backups/${name.replace(/[^\w.]/g, "")}`),
    },
    legacy: {
      // Same appId + same https://localhost origin as 0.x, so the old WebView localStorage is still here.
      read: async () => localStorage.getItem(LEGACY_STORAGE_KEY),
      async clear() {
        LEGACY_LOCAL_KEYS.forEach((k) => localStorage.removeItem(k));
        await Native.clearLegacyAuth().catch(() => undefined);
      },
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
    async http(r) {
      const res = await CapacitorHttp.request({
        method: r.method,
        url: r.url,
        headers: r.headers,
        data: r.body,
        responseType: "text",
        connectTimeout: 20_000,
        readTimeout: 60_000,
        disableRedirects: true,
      });
      const body = typeof res.data === "string" ? res.data : res.data == null ? "" : JSON.stringify(res.data);
      const headers: Record<string, string> = {};
      Object.entries(res.headers ?? {}).forEach(([k, v]) => (headers[k.toLowerCase()] = String(v)));
      return { status: res.status, body, headers };
    },
    copySecret: (text, seconds) => Native.copySecret({ text, clearAfterMs: seconds * 1000 }),
    setScreenProtection: (enabled) => Native.setSecureScreen({ enabled }),
    async saveExport(fileName, text) {
      const path = `export/${fileName.replace(/[^\w.-]/g, "_")}`;
      const written = await Filesystem.writeFile({ path, data: text, directory: Directory.Cache, encoding: Encoding.UTF8, recursive: true });
      try {
        await Share.share({ title: fileName, files: [written.uri] });
        return "shared";
      } catch {
        return "cancelled";
      } finally {
        // The shared copy lives in cache only for the share sheet.
        setTimeout(() => void Filesystem.deleteFile({ path, directory: Directory.Cache }).catch(() => undefined), 120_000);
      }
    },
    openExternal: (url) => void window.open(url, "_blank", "noopener,noreferrer"),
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
