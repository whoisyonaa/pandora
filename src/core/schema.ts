import { z } from "zod";
import { MAX_SPLIT_PAIRS } from "./splitReceipt";
import { MAX_COLLECTION_PINS } from "./collectionPins";
import { applyMarks, markers, usedCodes } from "./codeUsage";
import type { LocalState, VaultDoc } from "./types";

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Некорректная дата");
const id = z.string().min(1).max(100).refine((v) => !["__proto__", "constructor", "prototype"].includes(v), "Некорректный идентификатор");
const shortText = z.string().max(2_000);
const longText = z.string().max(200_000);
const dataImage = z
  .string()
  .max(400_000)
  .refine((v) => /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/.test(v), "Иконка должна быть data:image");

export const entrySchema = z.object({
  id,
  type: z.enum(["login", "note"]),
  title: shortText,
  url: shortText,
  username: shortText,
  password: z.string().max(10_000),
  notes: longText,
  folderId: z.string().max(100).nullable(),
  tags: z.array(z.string().max(100)).max(100),
  favorite: z.boolean(),
  icon: dataImage.nullable(),
  backupCodes: z.array(z.object({
    id, value: z.string().min(1).max(500), usedAt: iso.nullable(), order: z.number().int().nonnegative().optional(),
    aliases: z.array(id).max(500).optional(),
  })).max(500)
    .refine((codes) => new Set(codes.map((c) => c.id)).size === codes.length, "Повтор идентификатора кода").optional(),
  passwordHistory: z.array(z.object({ password: z.string().max(10_000), changedAt: iso })).max(50),
  createdAt: iso,
  updatedAt: iso,
  deletedAt: iso.nullable(),
  rev: z.number().int().nonnegative(),
  deviceId: z.string().max(100),
});

export const folderSchema = z.object({
  id,
  name: z.string().min(1).max(200),
  parentId: z.string().max(100).nullable(),
  createdAt: iso,
  updatedAt: iso,
  rev: z.number().int().nonnegative(),
  deviceId: z.string().max(100),
});

const stamp = {
  id,
  updatedAt: iso,
  rev: z.number().int().nonnegative(),
  deviceId: z.string().max(100),
  deletedAt: iso.nullable(),
};
const rule = z.object({
  ...stamp,
  id: z.string().min(1).max(253),
  options: z.object({
    lower: z.boolean(), upper: z.boolean(), digits: z.boolean(), symbols: z.boolean(),
    avoidAmbiguous: z.boolean(), length: z.number().int().min(8).max(128),
    allowedSymbols: z.string().max(64).regex(/^[!-/:-@\[-`{-~]*$/).optional(),
  }).refine((o) => (o.lower || o.upper || o.digits || o.symbols) && (!o.symbols || o.allowedSymbols !== ""), "Выберите набор символов"),
});
const smart = z.object({
  ...stamp,
  name: z.string().min(1).max(80), query: shortText,
  scope: z.enum(["all", "favorites", "unfiled", "login", "note", "folder"]),
  folderId: id.nullable(), tag: z.string().max(100), untagged: z.boolean(),
});
export const MAX_FOLDERS = 10_000;
export const docSchema = z.object({
  schema: z.literal(2),
  entries: z.array(entrySchema).max(100_000),
  folders: z.array(folderSchema).max(MAX_FOLDERS),
  tombstones: z.array(z.object({ id: z.string().max(100), kind: z.enum(["entry", "folder"]), deletedAt: iso })).max(200_000),
  usedCodes: z.array(z.object({ id, at: iso })).max(400_000).optional(),
  generatorRules: z.array(rule).max(10_000).optional(),
  collections: z.array(smart).max(1000).optional(),
  usage: z.record(id, z.object({ count: z.number().int().nonnegative(), lastUsedAt: iso.nullable() })),
});

const webdavSchema = z.object({
      provider: z.enum(["webdav", "local", "koofr"]).optional(),
      koofrProof: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      baseline: z.array(z.object({ id, hashes: z.array(z.string().max(64)).max(30) })).max(100_000).optional(),
      pendingPublish: z.object({
        source: z.string().regex(/^[a-f0-9]{64}$/),
        snapshot: z.string().regex(/^[a-f0-9]{64}$/),
        split: z.object({
          pairs: z.array(z.tuple([id, id])).min(1).max(MAX_SPLIT_PAIRS),
          digest: z.string().regex(/^[a-f0-9]{64}$/),
          originals: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(MAX_SPLIT_PAIRS).optional(),
        }).optional(),
      }).optional(),
      lastRevision: z.number().int().positive().safe().optional(),
      lastWrap: z.string().max(100).optional(),
      confirmedState: z.string().regex(/^[a-f0-9]{64}$/).optional(),
      pendingChanges: z.boolean().optional(),
      url: z.string().max(2_000),
      username: z.string().max(500),
      password: z.string().max(2_000),
      remotePath: z.string().max(1_000),
      legacyRemotePath: z.string().max(1_000).nullable(),
      legacyMerged: z.boolean(),
      lastSyncAt: iso.nullable(),
      lastEtag: z.string().max(500).nullable(),
});

export const localSchema = z.object({
  collectionPins: z.array(id).max(MAX_COLLECTION_PINS).optional(),
  autofill: z.array(z.object({
    packageName: z.string().max(255).regex(/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/),
    signer: z.string().max(519).regex(/^[a-f0-9]{64}(:[a-f0-9]{64}){0,7}$/),
    entryId: id,
  })).max(4096).optional(),
  webdav: webdavSchema.nullable(),
  security: z.object({
    autoLockMinutes: z.number().int().min(1).max(240),
    lockOnBackground: z.boolean(),
    clipboardClearSeconds: z.number().int().min(0).max(600),
    screenProtection: z.boolean(),
    autoIcons: z.boolean().optional(),
  }),
  legacy: z.object({
    migratedAt: iso.nullable(), sourceEntries: z.number().int().nonnegative(),
    sourceDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    webdavHint: z.object({
      origin: z.string().max(1000).refine((value) => {
        try { const url = new URL(value); return url.protocol === "https:" && url.origin === value; }
        catch { return false; }
      }),
      remotePath: z.string().min(1).max(1000),
      legacyRemotePath: z.string().min(1).max(1000),
    }).optional(),
  }),
});

/** Never expose Zod's raw input/exceptions to users or diagnostics. */
function checked<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issue = result.error.issues[0];
  const last = issue?.path.at(-1);
  const names: Record<string, string> = { title: "Название", username: "Логин", url: "Адрес", notes: "Заметка", password: "Пароль", tags: "Метки", name: "Название", icon: "Иконка" };
  const label = typeof last === "string" ? (names[last] || "Поле") : "Поле";
  const where = issue?.path[0] === "entries" && typeof issue.path[1] === "number" ? "Запись №" + (issue.path[1] + 1) + ". " : "";
  if (issue?.code === "too_big") throw new Error(where + label + ": превышено ограничение " + issue.maximum + ". Данные не обрезаны");
  throw new Error(where + label + ": проверьте формат данных. Файл не изменён");
}

export function parseDoc(value: unknown): VaultDoc {
  const doc = checked(docSchema, value);
  for (const rows of [doc.entries, doc.folders, doc.collections ?? [], doc.generatorRules ?? [], doc.usedCodes ?? []]) {
    if (new Set(rows.map((row) => row.id)).size !== rows.length) throw new Error("В хранилище повторяется идентификатор. Файл не изменён");
  }
  // Reconcile at every read boundary, not only during sync. An older copy of
  // the entry must never present a code as unused when its ledger says otherwise.
  const used = usedCodes(doc);
  if (used.size > 400_000) throw new Error("Превышен лимит отметок резервных кодов. Файл не изменён");
  return used.size ? { ...doc, ...markers(used), entries: doc.entries.map((entry) => applyMarks(entry, used)) } : doc;
}

export function parseLocal(value: unknown): LocalState {
  return checked(localSchema, value);
}
