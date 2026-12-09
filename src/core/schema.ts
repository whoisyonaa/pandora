import { z } from "zod";
import type { LocalState, VaultDoc } from "./types";

const iso = z.string().refine((v) => !Number.isNaN(Date.parse(v)), "Некорректная дата");
const shortText = z.string().max(2_000);
const longText = z.string().max(200_000);
const dataImage = z
  .string()
  .max(400_000)
  .refine((v) => /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/.test(v), "Иконка должна быть data:image");

export const entrySchema = z.object({
  id: z.string().min(1).max(100),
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
  passwordHistory: z.array(z.object({ password: z.string().max(10_000), changedAt: iso })).max(50),
  createdAt: iso,
  updatedAt: iso,
  deletedAt: iso.nullable(),
  rev: z.number().int().nonnegative(),
  deviceId: z.string().max(100),
});

export const folderSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().min(1).max(200),
  parentId: z.string().max(100).nullable(),
  createdAt: iso,
  updatedAt: iso,
  rev: z.number().int().nonnegative(),
  deviceId: z.string().max(100),
});

export const docSchema = z.object({
  schema: z.literal(2),
  entries: z.array(entrySchema).max(100_000),
  folders: z.array(folderSchema).max(10_000),
  tombstones: z.array(z.object({ id: z.string().max(100), kind: z.enum(["entry", "folder"]), deletedAt: iso })).max(200_000),
  usage: z.record(z.object({ count: z.number().int().nonnegative(), lastUsedAt: iso.nullable() })),
});

export const localSchema = z.object({
  webdav: z
    .object({
      url: z.string().max(2_000),
      username: z.string().max(500),
      password: z.string().max(2_000),
      remotePath: z.string().max(1_000),
      legacyRemotePath: z.string().max(1_000).nullable(),
      legacyMerged: z.boolean(),
      lastSyncAt: iso.nullable(),
      lastEtag: z.string().max(500).nullable(),
    })
    .nullable(),
  security: z.object({
    autoLockMinutes: z.number().int().min(1).max(240),
    lockOnBackground: z.boolean(),
    clipboardClearSeconds: z.number().int().min(0).max(600),
    screenProtection: z.boolean(),
  }),
  legacy: z.object({ migratedAt: iso.nullable(), sourceEntries: z.number().int().nonnegative() }),
});

export function parseDoc(value: unknown): VaultDoc {
  return docSchema.parse(value) as VaultDoc;
}

export function parseLocal(value: unknown): LocalState {
  return localSchema.parse(value) as LocalState;
}
