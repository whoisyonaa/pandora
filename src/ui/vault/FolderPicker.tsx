import { NO_ENTRIES, NO_FOLDERS } from "../shared";
import { Check, Folder, FolderPlus, Inbox } from "lucide-react";
import { useState } from "react";
import { create } from "zustand";
import { mutate, useStore } from "../../app/store";
import { createFolder, folderPath } from "../../core/vault";
import { deviceId } from "../../platform";
import { ask } from "../dialogs";
import { Sheet } from "../Sheet";

type Pending = { current: string | null; resolve: (v: string | null | undefined) => void };
const usePicker = create<{ pending: Pending | null }>(() => ({ pending: null }));

/** Resolves with a folder id, null for "no folder", or undefined when cancelled. */
export function pickFolder(current: string | null): Promise<string | null | undefined> {
  return new Promise((resolve) => usePicker.setState({ pending: { current, resolve } }));
}

export async function newFolder(parentId: string | null = null): Promise<string | null> {
  const name = await ask({
    title: "Новая папка",
    confirm: "Создать",
    input: { label: "Название", validate: (v) => (v.trim() ? null : "Введите название") },
  });
  if (!name) return null;
  let id: string | null = null;
  mutate((d) => {
    const r = createFolder(d, name, parentId, deviceId());
    id = r.folder.id;
    return r.doc;
  });
  return id;
}

export function FolderPickerHost() {
  const pending = usePicker((s) => s.pending);
  const folders = useStore((s) => s.session?.doc.folders ?? NO_FOLDERS);
  const [, force] = useState(0);
  if (!pending) return null;
  const done = (v: string | null | undefined) => {
    pending.resolve(v);
    usePicker.setState({ pending: null });
  };
  const sorted = [...folders].sort((a, b) => folderPath(folders, a.id).localeCompare(folderPath(folders, b.id), "ru"));
  return (
    <Sheet open onClose={() => done(undefined)} title="Переместить в папку" size="small">
      <div className="pick-list" role="listbox">
        <button role="option" aria-selected={pending.current === null} className="pick-item" onClick={() => done(null)}>
          <Inbox size={18} />
          <span>Без папки</span>
          {pending.current === null && <Check size={16} className="pick-check" />}
        </button>
        {sorted.map((f) => (
          <button key={f.id} role="option" aria-selected={pending.current === f.id} className="pick-item" onClick={() => done(f.id)}>
            <Folder size={18} />
            <span>{folderPath(folders, f.id)}</span>
            {pending.current === f.id && <Check size={16} className="pick-check" />}
          </button>
        ))}
        <button
          className="pick-item is-new"
          onClick={async () => {
            const id = await newFolder();
            if (id) done(id);
            else force((n) => n + 1);
          }}
        >
          <FolderPlus size={18} />
          <span>Новая папка</span>
        </button>
      </div>
    </Sheet>
  );
}
