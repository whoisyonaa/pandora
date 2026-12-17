import { ExternalLink, FolderInput, KeyRound, RotateCcw, Star, StarOff, Trash2, User, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { commitDoc, copySecret, errorText, toast, useStore } from "../../app/store";
import { openableUrl } from "../../core/icon";
import type { Entry, VaultDoc } from "../../core/types";
import { moveEntry, purgeEntries, restoreEntry, toggleFavorite, trashEntry } from "../../core/vault";
import { deviceId, platform } from "../../platform";
import { ask } from "../dialogs";
import { pickFolder } from "./FolderPicker";

export type Action = { id: string; label: string; icon: ReactNode; run: () => void; danger?: boolean; hint?: string };

function unchanged(doc: VaultDoc, expected: Entry) {
  const actual = doc.entries.find((e) => e.id === expected.id);
  if (!actual || actual.rev !== expected.rev || actual.updatedAt !== expected.updatedAt ||
      actual.deviceId !== expected.deviceId || actual.deletedAt !== expected.deletedAt) {
    throw new Error("Запись изменилась. Откройте её ещё раз");
  }
}

async function apply(edit: (doc: VaultDoc) => VaultDoc) {
  const key = useStore.getState().session?.key;
  if (!key) return false;
  try {
    await commitDoc(edit);
    return useStore.getState().session?.key === key;
  } catch (err) {
    if (useStore.getState().session?.key === key) toast(errorText(err), "error");
    return false;
  }
}

function unselect(id: string) {
  const st = useStore.getState();
  if (st.selectedId === id && !st.editing) useStore.setState({ selectedId: null, mobileStack: [] });
}

export function favorite(entry: Entry) {
  void apply((doc) => { unchanged(doc, entry); return toggleFavorite(doc, entry.id, deviceId()); });
}

function restore(entry: Entry) {
  void apply((doc) => { unchanged(doc, entry); return restoreEntry(doc, entry.id, deviceId()); });
}

export async function trash(entry: Entry) {
  if (entry.deletedAt) return;
  if (!await apply((doc) => { unchanged(doc, entry); return trashEntry(doc, entry.id, deviceId()); })) return;
  const removed = useStore.getState().session?.doc.entries.find((e) => e.id === entry.id);
  if (!removed?.deletedAt) return;
  unselect(entry.id);
  toast("«" + entry.title + "» в корзине", "info", { label: "Вернуть", run: () => restore(removed) });
}

export async function purge(entry: Entry) {
  if (!entry.deletedAt) return;
  const ok = await ask({
    title: "Удалить навсегда?", body: "«" + entry.title + "» исчезнет на всех устройствах. Это нельзя отменить.", confirm: "Удалить", danger: true,
    run: () => commitDoc((doc) => { unchanged(doc, entry); return purgeEntries(doc, [entry.id]); }),
  });
  if (ok !== null) unselect(entry.id);
}

export async function clearTrash() {
  const source = useStore.getState().session?.doc.entries.filter((e) => e.deletedAt);
  if (!source?.length) return;
  const ok = await ask({
    title: "Очистить корзину?", body: "Записей: " + source.length + ". Они удалятся навсегда на всех устройствах.", confirm: "Очистить", danger: true,
    run: () => commitDoc((doc) => {
      const current = new Map(doc.entries.filter((e) => e.deletedAt).map((e) => [e.id, e]));
      if (source.length !== current.size || source.some((e) => {
        const actual = current.get(e.id);
        return !actual || actual.deletedAt !== e.deletedAt || actual.updatedAt !== e.updatedAt || actual.rev !== e.rev || actual.deviceId !== e.deviceId;
      })) throw new Error("Состав корзины изменился. Отмените и проверьте записи ещё раз");
      return purgeEntries(doc, [...current.keys()]);
    }),
  });
  const selected = useStore.getState().selectedId;
  if (ok !== null && selected && source.some((e) => e.id === selected)) unselect(selected);
}

export function moveTo(entryId: string, folderId: string | null, entry?: Entry) {
  return apply((doc) => {
    if (entry) unchanged(doc, entry);
    if (!doc.entries.some((e) => e.id === entryId && !e.deletedAt)) throw new Error("Запись недоступна");
    if (folderId && !doc.folders.some((f) => f.id === folderId)) throw new Error("Папка больше не существует");
    return moveEntry(doc, entryId, folderId, deviceId());
  });
}

export async function move(entry: Entry) {
  const target = await pickFolder(entry.folderId);
  if (target !== undefined && target !== entry.folderId) await moveTo(entry.id, target, entry);
}

export function entryActions(entry: Entry): Action[] {
  if (entry.deletedAt) {
    return [
      { id: "restore", label: "Восстановить", icon: <RotateCcw size={18} />, run: () => restore(entry) },
      { id: "purge", label: "Удалить навсегда", icon: <XCircle size={18} />, run: () => void purge(entry), danger: true },
    ];
  }
  const url = openableUrl(entry.url);
  const list: Action[] = [];
  if (entry.password) list.push({ id: "copy-pw", label: "Скопировать пароль", icon: <KeyRound size={18} />, run: () => void copySecret(entry, entry.password, "Пароль"), hint: "Ctrl+Shift+C" });
  if (entry.username) list.push({ id: "copy-user", label: "Скопировать логин", icon: <User size={18} />, run: () => void copySecret(entry, entry.username, "Логин"), hint: "Ctrl+B" });
  if (url) list.push({ id: "open", label: "Открыть сайт", icon: <ExternalLink size={18} />, run: () => {
    const current = useStore.getState().session?.doc.entries.find((e) => e.id === entry.id && !e.deletedAt);
    if (current && current.url === entry.url) void platform().openExternal(url);
  } });
  list.push(
    { id: "fav", label: entry.favorite ? "Убрать из избранного" : "В избранное", icon: entry.favorite ? <StarOff size={18} /> : <Star size={18} />, run: () => favorite(entry) },
    { id: "move", label: "Переместить в папку", icon: <FolderInput size={18} />, run: () => void move(entry) },
    { id: "trash", label: "В корзину", icon: <Trash2 size={18} />, run: () => void trash(entry), danger: true },
  );
  return list;
}
