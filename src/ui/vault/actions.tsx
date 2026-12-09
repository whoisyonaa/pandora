import { ExternalLink, FolderInput, KeyRound, RotateCcw, Star, StarOff, Trash2, User, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { copySecret, mutate, toast, useStore } from "../../app/store";
import { openableUrl } from "../../core/icon";
import type { Entry } from "../../core/types";
import { moveEntry, purgeEntries, restoreEntry, toggleFavorite, trashEntry } from "../../core/vault";
import { deviceId, platform } from "../../platform";
import { ask } from "../dialogs";
import { pickFolder } from "./FolderPicker";

export type Action = { id: string; label: string; icon: ReactNode; run: () => void; danger?: boolean; hint?: string };

export function trash(entry: Entry) {
  const st = useStore.getState();
  mutate((d) => trashEntry(d, entry.id, deviceId()));
  if (st.selectedId === entry.id) useStore.setState({ selectedId: null, editing: null, mobileStack: [] });
  toast(`«${entry.title}» в корзине`, "info", { label: "Вернуть", run: () => mutate((d) => restoreEntry(d, entry.id, deviceId())) });
}

export async function purge(entry: Entry) {
  const ok = await ask({ title: "Удалить навсегда?", body: `«${entry.title}» исчезнет на всех устройствах. Это нельзя отменить.`, confirm: "Удалить", danger: true });
  if (ok === null) return;
  mutate((d) => purgeEntries(d, [entry.id]));
  useStore.setState({ selectedId: null, mobileStack: [] });
}

export async function move(entry: Entry) {
  const target = await pickFolder(entry.folderId);
  if (target === undefined) return;
  mutate((d) => moveEntry(d, entry.id, target, deviceId()));
}

export function entryActions(entry: Entry): Action[] {
  if (entry.deletedAt) {
    return [
      { id: "restore", label: "Восстановить", icon: <RotateCcw size={18} />, run: () => mutate((d) => restoreEntry(d, entry.id, deviceId())) },
      { id: "purge", label: "Удалить навсегда", icon: <XCircle size={18} />, run: () => void purge(entry), danger: true },
    ];
  }
  const url = openableUrl(entry.url);
  const list: Action[] = [];
  if (entry.password) list.push({ id: "copy-pw", label: "Скопировать пароль", icon: <KeyRound size={18} />, run: () => void copySecret(entry, entry.password, "Пароль"), hint: "Ctrl+Shift+C" });
  if (entry.username) list.push({ id: "copy-user", label: "Скопировать логин", icon: <User size={18} />, run: () => void copySecret(entry, entry.username, "Логин"), hint: "Ctrl+B" });
  if (url) list.push({ id: "open", label: "Открыть сайт", icon: <ExternalLink size={18} />, run: () => platform().openExternal(url) });
  list.push(
    { id: "fav", label: entry.favorite ? "Убрать из избранного" : "В избранное", icon: entry.favorite ? <StarOff size={18} /> : <Star size={18} />, run: () => mutate((d) => toggleFavorite(d, entry.id, deviceId())) },
    { id: "move", label: "Переместить в папку", icon: <FolderInput size={18} />, run: () => void move(entry) },
    { id: "trash", label: "В корзину", icon: <Trash2 size={18} />, run: () => trash(entry), danger: true },
  );
  return list;
}
