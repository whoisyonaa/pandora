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
  /** Only data:image/* URLs are stored. Remote icons are never fetched implicitly. */
  icon: string | null;
  passwordHistory: PasswordHistoryItem[];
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
  usage: Record<string, Usage>;
};

export type WebDavConfig = {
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
};

/** Device-local secrets and settings. Encrypted with the vault key, never uploaded. */
export type LocalState = {
  webdav: WebDavConfig | null;
  security: SecuritySettings;
  legacy: {
    migratedAt: string | null;
    sourceEntries: number;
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
  | { kind: "trash" };
