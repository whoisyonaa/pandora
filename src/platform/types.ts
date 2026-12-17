export type PlatformKind = "electron" | "android" | "web";

export type HttpRequest = {
  method: "GET" | "PUT" | "HEAD" | "PROPFIND" | "MKCOL" | "DELETE";
  url: string;
  headers: Record<string, string>;
  body?: string;
};

export type HttpResponse = {
  status: number;
  body: string;
  headers: Record<string, string>;
};

export type UnlockStatus = {
  pin: boolean;
  biometric: boolean;
  biometricAvailable: boolean;
  attemptsLeft: number;
  keyId: string | null;
};

export type PinResult = { key?: string; keyId?: string; attemptsLeft: number };

/** OS-backed quick unlock. The vault key is wrapped by DPAPI (Windows) or Android Keystore; the master password is never stored. */
export interface DeviceUnlock {
  status(): Promise<UnlockStatus>;
  enrollPin(key: string, keyId: string, pin: string): Promise<void>;
  unlockPin(pin: string): Promise<PinResult>;
  enrollBiometric(key: string, keyId: string): Promise<void>;
  unlockBiometric(): Promise<{ key: string; keyId: string }>;
  disableBiometric(): Promise<void>;
  clear(): Promise<void>;
}

export type ExportResult = "saved" | "cancelled";

export interface Platform {
  kind: PlatformKind;
  version: string;
  supportsBiometrics: boolean;
  vaultFile: {
    read(): Promise<string | null>;
    /** Atomic write with rotating backups. Compare SHA-256 of the UTF-8 file
     * (or the literal "missing") in the same native critical section. */
    write(text: string, preserveCurrent: boolean, expected: string): Promise<void>;
    backups(): Promise<{ name: string; at: string }[]>;
    readBackup(name: string): Promise<string>;
  };
  legacy: {
    /** Raw value of the 0.x localStorage vault, if present. */
    read(): Promise<string | null>;
    clear(expectedDigest: string): Promise<void>;
  };
  unlock: DeviceUnlock;
  http(request: HttpRequest): Promise<HttpResponse>;
  /** Returns a verified, size-limited data image; never sends the full account URL. */
  fetchIcon?(host: string): Promise<string | null>;
  copySecret(text: string, clearAfterSeconds: number): Promise<void>;
  setScreenProtection(enabled: boolean): Promise<void>;
  saveExport(fileName: string, mime: string, prepare: () => Promise<string>): Promise<ExportResult>;
  openExternal(url: string): void;
  /** System lock, sleep (desktop). */
  onSystemLock(cb: () => void): () => void;
  /** App went to background / came back (mobile). */
  onAppState(cb: (active: boolean) => void): () => void;
  /** Hardware back button (Android). Return true when handled. */
  onBack(cb: () => boolean): () => void;
  exitApp(): void;
}
