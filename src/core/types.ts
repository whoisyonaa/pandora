import type { PasswordOptions } from "./generator";

export type UsedCode = { id: string; at: string };
export type BackupCode = {
  id: string; value: string; usedAt: string | null; order?: number;
  /** IDs of the same code added on other devices to this same account, never code values. */
  aliases?: string[];
};
type Stamped = { id: string; updatedAt: string; rev: number; deviceId: string; deletedAt: string | null };
export type DomainRule = Stamped & { options: PasswordOptions };
export type SmartCollection = Stamped & {
  name: string;
  query: string;
  scope: "all" | "favorites" | "unfiled" | "login" | "note" | "folder";
  folderId: string | null;
  tag: string;
  untagged: boolean;
};

/** The last common version, stored only inside the encrypted local file. No old secrets retained. */
export type SyncBase = { id: string; hashes: string[] }[];
export type EntryType = "login" | "note";

export type PasswordHistoryItem = {
  password: string;
  changedAt: string;
};

export type Entry = {
  id: string;
  type: EntryType;
  title: string;
  url: string;
  username: string;
  password: string;
  notes: string;
  folderId: string | null;
  tags: string[];
  favorite: boolean;
  /** Only size-limited raster data: URLs. Network access is a separate device opt-in. */
  icon: string | null;
  passwordHistory: PasswordHistoryItem[];
  backupCodes?: BackupCode[];
  createdAt: string;
  updatedAt: string;
  /** Set while the entry sits in the trash. */
  deletedAt: string | null;
  /** Monotonic per-entry edit counter, used as a merge tiebreaker. */
  rev: number;
  /** Device that made the last edit. */
  deviceId: string;
};

export type Folder = {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string;
  updatedAt: string;
  rev: number;
  deviceId: string;
};

export type Tombstone = {
  id: string;
  kind: "entry" | "folder";
  deletedAt: string;
};

export type Usage = {
  count: number;
  lastUsedAt: string | null;
};

/** Everything that is synchronised between devices. */
export type VaultDoc = {
  schema: 2;
  entries: Entry[];
  folders: Folder[];
  tombstones: Tombstone[];
  usedCodes?: UsedCode[];
  usage: Record<string, Usage>;
  generatorRules?: DomainRule[];
  collections?: SmartCollection[];
};

export type SplitPair = [original:string, copy:string];
export type SplitReceipt = { pairs: SplitPair[]; digest: string; originals?: string[] };
/** Full acknowledgement requires the exact original source and sent bytes.
 * Optional split proof can recognise individual unchanged rows only. */
export type PendingPublish = { source: string; snapshot: string; split?: SplitReceipt };

/** Existing 1.0 local files omit provider and are WebDAV. Local Server uses a bearer token, no username. */
export type WebDavConfig = {
  provider?: "webdav" | "local" | "koofr";
  /** Device-local proof of safe conditional writes for this Koofr configuration. */
  koofrProof?: string;
  baseline?: SyncBase;
  pendingPublish?: PendingPublish;
  lastRevision?: number;
  lastWrap?: string;
  /** Encrypted on this device only. Binds an unchanged document and wrap to one confirmed Local Server revision. */
  confirmedState?: string;
  /** True until a shared edit or key rotation is confirmed on this device. Not part of the server document. */
  pendingChanges?: boolean;
  url: string;
  username: string;
  password: string;
  remotePath: string;
  /** Old 0.x sync file. Merged once, never overwritten, so un-updated devices keep working. */
  legacyRemotePath: string | null;
  legacyMerged: boolean;
  lastSyncAt: string | null;
  lastEtag: string | null;
};

export type SecuritySettings = {
  autoLockMinutes: number;
  lockOnBackground: boolean;
  clipboardClearSeconds: number;
  screenProtection: boolean;
  autoIcons?: boolean;
};

export type AutofillBinding = { packageName: string; signer: string; entryId: string };

export type LegacyDavHint = { origin: string; remotePath: string; legacyRemotePath: string };

/** Device-local secrets and settings. Encrypted with the vault key, never uploaded. */
export type LocalState = {
  collectionPins?: string[];
  autofill?: AutofillBinding[];
  webdav: WebDavConfig | null;
  security: SecuritySettings;
  legacy: {
    migratedAt: string | null;
    sourceEntries: number;
    /** SHA-256 of the exact encrypted 0.x copy migrated on this device. Never synced. */
    sourceDigest?: string;
    webdavHint?: LegacyDavHint;
  };
};

export type VaultFilePayload = {
  doc: VaultDoc;
  local?: LocalState;
};

export type SortMode = "updated" | "title" | "created" | "used";

export type EntryFilter =
  | { kind: "all" }
  | { kind: "favorites" }
  | { kind: "folder"; folderId: string }
  | { kind: "unfiled" }
  | { kind: "smart"; id: string }
  | { kind: "trash" };
