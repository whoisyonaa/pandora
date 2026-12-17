import { applyMarks, markers, usedCodes } from "./codeUsage";
import { newId } from "./bytes";
import { nowIso, time, versionTime } from "./clock";
import { validPasswordOptions, type PasswordOptions } from "./generator";
import { exactHost } from "./icon";
import { parseDoc } from "./schema";
import { folderRecovery } from "./folderRecovery";
import { emptyDoc, saveEntry } from "./vault";
import type { BackupCode, DomainRule, Entry, SmartCollection, VaultDoc } from "./types";

export function appendCodes(existing: BackupCode[] | undefined, source: string): BackupCode[] {
  const result = [...(existing ?? [])];
  const seen = new Set(result.map((c) => c.value));
  const values = source.split(/\r\n|\r|\n/).filter((s) => s.trim());
  if (!values.length) throw new Error("Введите по одному коду в строке");
  for (const value of values) {
    if (value.length > 500) throw new Error("Максимальная длина кода — 500 символов");
    if (seen.has(value)) throw new Error("В наборе уже есть такой код. Уберите повторы");
    result.push({ id: newId(), value, usedAt: null, order: result.length });
    seen.add(value);
  }
  if (result.length > 500) throw new Error("В одной записи можно сохранить до 500 кодов");
  return result;
}

function linkedCode(first: BackupCode, other: BackupCode): BackupCode {
  const aliases = new Set([...(first.aliases ?? []), ...(other.aliases ?? []), other.id]);
  aliases.delete(first.id);
  const a = first.usedAt, b = other.usedAt;
  const usedAt = a && b ? (time(a) < time(b) || (time(a) === time(b) && a < b) ? a : b) : a ?? b;
  return { ...first, usedAt, ...(aliases.size ? { aliases: [...aliases].sort() } : {}) };
}

/** A used mark is monotonic. If two devices added the same value, keep one copy, already used if either says so. */
export function mergeCodes(left?: BackupCode[], right?: BackupCode[]): BackupCode[] | undefined {
  if (!left && !right) return undefined;
  const values = new Map<string, BackupCode>();
  const ids = new Map<string, string>();
  for (const code of [...(left ?? []), ...(right ?? [])]) {
    if (ids.has(code.id) && ids.get(code.id) !== code.value) throw new Error("Код в копии изменён. Проверьте данные перед объединением");
    ids.set(code.id, code.value);
    const same = values.get(code.value);
    if (!same) values.set(code.value, code);
    else {
      const first = same.id < code.id || (same.id === code.id && (same.order ?? -1) <= (code.order ?? -1));
      values.set(code.value, first ? linkedCode(same, code) : linkedCode(code, same));
    }
  }
  return Array.from(values.values()).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function markCodeUsed(doc: VaultDoc, entryId: string, codeId: string, deviceId: string): VaultDoc {
  const entry = doc.entries.find((e) => e.id === entryId && !e.deletedAt);
  const code = entry?.backupCodes?.find((c) => c.id === codeId);
  if (!entry || !code) throw new Error("Код больше не найден");
  if (usedCodes(doc).has(codeId)) throw new Error("Код уже использован");
  const now = nowIso();
  const used = usedCodes(doc, { entries: [], usedCodes: [{ id: codeId, at: now }] });
  const entries = doc.entries.map((item) => {
    const marked = applyMarks(item, used);
    return marked === item ? item : { ...marked, deviceId, rev: item.rev + 1, updatedAt: versionTime(now, item.updatedAt) };
  });
  return { ...doc, ...markers(used), entries };
}

export function ruleFor(doc: VaultDoc, website: string) {
  const id = exactHost(website);
  return id ? doc.generatorRules?.find((r) => r.id === id && !r.deletedAt)?.options : undefined;
}

export function saveRule(doc: VaultDoc, website: string, options: PasswordOptions | null, deviceId: string) {
  const id = exactHost(website);
  if (!id) throw new Error("Укажите сайт для правила");
  if (options && !validPasswordOptions(options)) throw new Error("Настройки генератора не подходят для правила");
  const prev = doc.generatorRules?.find((r) => r.id === id);
  if (!options && !prev) return doc;
  const stamp = nowIso();
  const rule: DomainRule = { id, options: options ?? prev!.options, updatedAt: versionTime(stamp, prev?.updatedAt), rev: (prev?.rev ?? 0) + 1, deviceId, deletedAt: options ? null : stamp };
  return parseDoc({ ...doc, generatorRules: [...(doc.generatorRules ?? []).filter((r) => r.id !== id), rule] });
}

export type CollectionDraft = Pick<SmartCollection, "name" | "query" | "scope" | "folderId" | "tag" | "untagged"> & { id?: string };

export function saveCollection(doc: VaultDoc, draft: CollectionDraft, deviceId: string, remove = false) {
  const id = draft.id ?? newId();
  const name = draft.name.trim();
  if (!name || name.length > 80) throw new Error("Название подборки должно содержать от 1 до 80 символов");
  if (draft.scope === "folder" && !remove && !doc.folders.some((f) => f.id === draft.folderId)) throw new Error("Выберите папку");
  const prev = doc.collections?.find((c) => c.id === id);
  const stamp = nowIso();
  const item: SmartCollection = {
    ...draft, id, name, query: draft.query.trim(), tag: draft.untagged ? "" : draft.tag.trim(),
    folderId: draft.scope === "folder" ? draft.folderId : null,
    deviceId, rev: (prev?.rev ?? 0) + 1, updatedAt: versionTime(stamp, prev?.updatedAt), deletedAt: remove ? stamp : null,
  };
  return parseDoc({ ...doc, collections: [...(doc.collections ?? []).filter((c) => c.id !== id), item] });
}

export function restoreCopies(current: VaultDoc, archive: VaultDoc, selected: ReadonlySet<string>, deviceId: string,
  { recoverFolders = false }: { recoverFolders?: boolean } = {}): VaultDoc {
  if (!selected.size) throw new Error("Выберите записи для восстановления");
  const now = nowIso();
  const existing = new Map(current.entries.map((e) => [e.id, e]));
  const placement = folderRecovery(current, archive)(selected).materialize(recoverFolders, deviceId, now);
  const restored: Entry[] = [];
  const used = usedCodes(archive);
  for (const entry of archive.entries) {
    if (!selected.has(entry.id)) continue;
    const previous = existing.get(entry.id);
    const currentCodes = new Map(previous?.backupCodes?.map((c) => [c.value, c]));
    const codes = entry.backupCodes?.map((code) => {
      const live = currentCodes.get(code.value);
      return live ? linkedCode(code, live) : code;
    });
    restored.push(applyMarks({
      ...entry, id: newId(), createdAt: now, updatedAt: now, deviceId, rev: 1, deletedAt: null,
      folderId: placement.place(entry.folderId),
      ...(codes ? { backupCodes: codes } : {}),
    }, used));
  }
  if (restored.length !== selected.size) throw new Error("Список записей изменился. Повторите выбор");
  return parseDoc({ ...current, folders: placement.folders, entries: [...restored, ...current.entries] });
}

/** Keep a stale edit only as a new ID. Apply normal password history and
 * normalization against the original, then share the restore/used-code logic. */
export function preserveDraft(doc: VaultDoc, original: Entry, draft: Entry, deviceId: string) {
  if (draft.id !== original.id) throw new Error("Откройте редактор заново");
  const one = saveEntry({ ...emptyDoc(), entries: [original] }, draft, deviceId);
  return restoreCopies(doc, one, new Set([original.id]), deviceId);
}

const archiveFields: [keyof Entry, string][] = [
  ["type", "тип"], ["title", "название"], ["url", "сайт"], ["username", "логин"],
  ["password", "пароль"], ["notes", "заметка"], ["tags", "метки"], ["favorite", "избранное"],
  ["folderId", "папка"], ["icon", "иконка"], ["passwordHistory", "история"],
  ["backupCodes", "резервные коды"], ["deletedAt", "корзина"],
];

export function compareArchive(doc: VaultDoc | undefined, archive: VaultDoc) {
  const live = new Map(doc?.entries.map((e) => [e.id, e]));
  const deleted = new Set(doc?.tombstones.filter((t) => t.kind === "entry").map((t) => t.id));
  return archive.entries.map((entry) => {
    const current = live.get(entry.id);
    const changes = current ? archiveFields
      .filter(([key]) => current[key] !== entry[key] && JSON.stringify(current[key]) !== JSON.stringify(entry[key]))
      .map(([, name]) => name) : [];
    const state = !doc ? "В копии" : deleted.has(entry.id) ? "Удалена" : !current ? "Нет на устройстве"
      : changes.length ? "Отличается" : "Без изменений";
    return { id: entry.id, title: entry.title, state, type: entry.type, deleted: !!entry.deletedAt, updatedAt: entry.updatedAt, changes };
  });
}
