import { reviewedCopy } from "../../content/reviewedCopy";
import { Check, Folder, FolderPlus, Inbox } from "lucide-react";
import { useMemo, useState } from "react";
import { create } from "zustand";
import { commitDoc, useStore } from "../../app/store";
import { folderRows } from "../../core/folders";
import { createFolder } from "../../core/vault";
import { deviceId } from "../../platform";
import { ask } from "../dialogs";
import { PAGE, Pages } from "../Pages";
import { TextField } from "../primitives";
import { NO_FOLDERS } from "../shared";
import { Sheet } from "../Sheet";

type Pending = { current: string | null; mode: "move" | "filter"; resolve: (v: string | null | undefined) => void };
const usePicker = create<{ pending: Pending | null }>(() => ({ pending: null }));

/** Resolves with a folder id, null for "no folder", or undefined when cancelled. */
export function pickFolder(current: string | null, mode: Pending["mode"] = "move"): Promise<string | null | undefined> {
  closePicker();
  return new Promise((resolve) => usePicker.setState({ pending: { current, mode, resolve } }));
}

export function closePicker() {
  usePicker.getState().pending?.resolve(undefined);
  usePicker.setState({ pending: null });
}

export async function newFolder(parentId: string | null = null): Promise<string | null> {
  let id: string | null = null;
  const result = await ask({
    title: "Новая папка",
    confirm: "Создать",
    input: { label: "Название", validate: (v) => (!v.trim() ? "Введите название" : v.trim().length > 200 ? "Не больше 200 символов" : null) },
    run: (name) => commitDoc((d) => {
      if (parentId && !d.folders.some((f) => f.id === parentId)) throw new Error("Родительская папка удалена");
      const folder = createFolder(d, name, parentId, deviceId());
      id = folder.folder.id;
      return folder.doc;
    }),
  });
  return result === null ? null : id;
}

export function FolderPickerHost() {
  const pending = usePicker((s) => s.pending);
  return pending ? <Tree pending={pending} /> : null;
}

function Tree({ pending }: { pending: Pending }) {
  const folders = useStore((s) => s.session?.doc.folders ?? NO_FOLDERS);
  const [query, setQuery] = useState("");
  const [requested, setPage] = useState(0);
  const rows = useMemo(() => folderRows(folders), [folders]);
  const visible = useMemo(() => {
    const value = query.trim().toLowerCase();
    return value ? rows.filter((r) => r.label.toLowerCase().includes(value)) : rows;
  }, [rows, query]);
  const page = Math.max(0, Math.min(requested, Math.ceil(visible.length / PAGE) - 1));
  const done = (v: string | null | undefined) => {
    if (usePicker.getState().pending !== pending) return;
    pending.resolve(v);
    usePicker.setState({ pending: null });
  };
  return (
    <Sheet open onClose={() => done(undefined)} title={pending.mode === "move" ? "Переместить в папку" : "Выбрать папку"} size="small">
      {(folders.length > 10 || !!query) && <TextField label="Найти папку" type="search" autoComplete="off"
        value={query} onChange={(e) => { setQuery(e.target.value); setPage(0); }} />}
      <Pages count={visible.length} page={page} set={setPage} />
      <div className="pick-list" role="group" aria-label="Папки">
        <button aria-pressed={pending.current === null} className="pick-item" onClick={() => done(null)}>
          <Inbox size={18} />
          <span>Без папки</span>
          {pending.current === null && <Check size={16} className="pick-check" />}
        </button>
        {visible.slice(page * PAGE, page * PAGE + PAGE).map(({folder: f, label}) => (
          <button key={f.id} aria-pressed={pending.current === f.id} className="pick-item" onClick={() => done(f.id)}>
            <Folder size={18} />
            <span>{label}</span>
            {pending.current === f.id && <Check size={16} className="pick-check" />}
          </button>
        ))}
        {!!query && !visible.length && <p className="fine-print" role="status">Такой папки нет</p>}
        <button className="pick-item is-new" onClick={async () => { const id = await newFolder(); if (id) done(id); }}>
          <FolderPlus size={18} /><span>{reviewedCopy.createFolderAction}</span>
        </button>
      </div>
    </Sheet>
  );
}
