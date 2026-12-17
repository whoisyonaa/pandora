import { reviewedCopy } from "../content/reviewedCopy";
import { Folder, ListFilter, Plus, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { MAX_COLLECTION_PINS } from "../core/collectionPins";
import { commitCollection, errorText, toast, useStore } from "../app/store";
import { saveCollection, type CollectionDraft } from "../core/features";
import { folderRows } from "../core/folders";
import { collectionCount } from "../core/search";
import { deviceId } from "../platform";
import { ask } from "./dialogs";
import { useDebounced } from "./hooks";
import { CollectionPicker, useCollectionRows } from "./CollectionShelf";
import { Button, Empty, IconButton, Switch, TextField } from "./primitives";
import { Sheet } from "./Sheet";
import { navigate } from "./vault/EntryEditor";
import { pickFolder } from "./vault/FolderPicker";

const scopeNames: Record<CollectionDraft["scope"], string> = {
  all: "Все записи", favorites: "Избранное", folder: "В папке", unfiled: "Без папки", login: "Только аккаунты", note: "Только заметки",
};

export function CollectionControl({ mobile = false }: { mobile?: boolean }) {
  const [open, setOpen] = useState(false);
  const start = () => void navigate(() => setOpen(true));
  return <>
    {mobile
      ? <button className="chip collection-add" type="button" onClick={start}><ListFilter size={15}/>Подборки</button>
      : <IconButton label="Управлять подборками" onClick={start}><Plus size={16}/></IconButton>}
    {open && <CollectionEditor onClose={() => setOpen(false)} />}
  </>;
}

/** Keep the editor mounted even if an incoming match replaces the empty state. */
export function useFilterFeedback() {
  const filter = useStore(s => s.filter);
  const query = useStore(s => s.query);
  const problem = useStore(s => {
    const doc = s.session?.doc;
    if (!doc) return null;
    if (filter.kind === "folder" && !doc.folders.some(f => f.id === filter.folderId)) return "Папка удалена";
    if (filter.kind === "smart") {
      const item = doc.collections?.find(c => c.id === filter.id && !c.deletedAt);
      if (!item) return "Подборка удалена";
      if (item.scope === "folder" && !doc.folders.some(f => f.id === item.folderId)) return "Папка подборки удалена";
    }
    return null;
  });
  const [editing, setEditing] = useState(false);
  const reset = () => void navigate(() => useStore.setState({filter:{kind:"all"}, query:"", selectedId:null}));
  const eligible = filter.kind === "smart" && problem !== "Подборка удалена";
  const empty = problem || (eligible && !query) ? <Empty icon={<ListFilter size={24}/>} title={problem ?? "Нет совпадений"}
    action={eligible
      ? <Button onClick={() => void navigate(() => setEditing(true))}>Изменить условия</Button>
      : <Button onClick={reset}>Показать все записи</Button>}>
    {eligible ? (problem ? "Выберите другую папку в условиях подборки." : "Новые подходящие записи появятся здесь автоматически.") : null}
  </Empty> : null;
  return { empty, editor: editing && <CollectionEditor onClose={() => setEditing(false)}/> };
}

function unchanged(source: CollectionDraft, latest?: CollectionDraft) {
  return !!latest && source.name === latest.name && source.query === latest.query &&
    source.tag === latest.tag && source.untagged === latest.untagged &&
    source.scope === latest.scope && source.folderId === latest.folderId;
}

function CollectionEditor({ onClose }: { onClose: () => void }) {
  const doc = useStore((s) => s.session!.doc);
  const rows = useCollectionRows();
  const list = useMemo(() => rows.map(row => row.item), [rows]);
  const [picker, setPicker] = useState(false);
  const active = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const blank = (): CollectionDraft => ({
    name: "", query, scope: active.kind === "folder" || active.kind === "favorites" || active.kind === "unfiled" ? active.kind : "all",
    folderId: active.kind === "folder" ? active.folderId : null, tag: "", untagged: false,
  });
  const [source, setSource] = useState<CollectionDraft>(() => list.find(c => active.kind === "smart" && active.id === c.id) ?? blank());
  const [draft, setDraft] = useState(source);
  const initialPinned = !!rows.find(row => row.item.id === source.id)?.pinned;
  const [pinned, setPinned] = useState(initialPinned);
  const atLimit = !pinned && !initialPinned && rows.filter(row => row.pinned).length >= MAX_COLLECTION_PINS;
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const [error, setError] = useState("");
  const latest = list.find(c => c.id === source.id);
  const stale = !!source.id && !unchanged(source, latest);
  const folder = useMemo(() => draft.scope === "folder" && draft.folderId
    ? folderRows(doc.folders).find(row => row.folder.id === draft.folderId)?.label : null, [doc.folders, draft.scope, draft.folderId]);
  const missing = draft.scope === "folder" && !folder;
  const preview = useDebounced(draft, 100);
  const count = useMemo(() => collectionCount(doc, preview), [doc, preview]);

  const load = (item: CollectionDraft) => {
    setSource(item);
    setPinned(!!rows.find(row => row.item.id === item.id)?.pinned);
    setDraft(item);
    setError("");
  };
  const keepCopy = () => {
    const name = draft.name.trim();
    setSource(blank());
    setPinned(false);
    setDraft({ ...draft, id: undefined, name: name && name.length <= 72 ? name + " · копия" : name });
    setError("");
  };
  const leave = async (next: () => void) => {
    if (running.current) return;
    if ((!unchanged(source, draft) || initialPinned !== pinned) && await ask({
      title: reviewedCopy.discardCollection, confirm: "Не сохранять", cancel: "Продолжить", danger: true,
    }) === null) return;
    if (useStore.getState().session && !running.current) next();
  };
  const chooseFolder = async () => {
    const id = await pickFolder(draft.folderId, "filter");
    if (id !== undefined && useStore.getState().session) {
      setDraft(d => ({ ...d, folderId: id, scope: id === null ? "unfiled" : "folder" }));
    }
  };

  const save = async (remove = false) => {
    if (running.current || stale || (!remove && missing)) return;
    running.current = true;
    setBusy(true);
    setError("");
    try {
      if (remove && (!source.id || await ask({
        title: "Удалить подборку?", body: "Записи останутся в хранилище.", confirm: "Удалить", danger: true,
      }) === null)) return;
      const id = source.id ?? crypto.randomUUID();
      await commitCollection((d) => {
        if (source.id && !unchanged(source, d.collections?.find(c => c.id === id && !c.deletedAt))) {
          throw new Error("Список изменился. Проверьте подборку ещё раз");
        }
        if (!remove && source.id && unchanged(source, draft)) return d;
        return saveCollection(d, { ...(remove ? source : draft), id }, deviceId(), remove);
      }, id, !remove && pinned);
      if (useStore.getState().session) {
        useStore.setState({ tab: "vault", query: "", filter: remove ? { kind: "all" } : { kind: "smart", id }, selectedId: null });
        toast(remove ? "Подборка удалена" : "Подборка сохранена");
      }
      onClose();
    } catch (e) { setError(errorText(e)); }
    finally { running.current = false; setBusy(false); }
  };
  return <Sheet open title="Умные подборки" onClose={() => void leave(onClose)}>
    {picker && <CollectionPicker editing rows={rows} selected={source.id} onClose={() => setPicker(false)} onPick={item => {
      setPicker(false);
      void leave(() => load(item ?? blank()));
    }}/>}
    <form className="dialog-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <p className="dialog-body">{reviewedCopy.automaticCollection}</p>
      {rows.length > 12 ? <Button disabled={busy} onClick={() => setPicker(true)}>Сменить подборку</Button> : !!list.length && <label className="field">Подборка
        <select value={source.id ?? ""} disabled={busy} onChange={(e) => {
          const item = list.find(c => c.id === e.target.value);
          void leave(() => load(item ?? blank()));
        }}>
          <option value="">Новая подборка</option>
          {source.id && !latest && <option value={source.id} disabled>Удалённая подборка</option>}
          {rows.map(({ item, label }) => <option key={item.id} value={item.id}>{label}</option>)}
        </select>
      </label>}
      <TextField label="Название подборки" autoFocus maxLength={80} value={draft.name} placeholder="Работа без метки"
        disabled={busy} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      <TextField label="Поисковый запрос" value={draft.query} placeholder="Необязательно" maxLength={2000}
        disabled={busy} onChange={(e) => setDraft({ ...draft, query: e.target.value })} />
      <label className="field">Где искать
        <select value={draft.scope} disabled={busy} onChange={(e) => setDraft({ ...draft, scope: e.target.value as CollectionDraft["scope"] })}>
          {Object.entries(scopeNames).map(([scope, name]) => <option value={scope} key={scope}>{name}</option>)}
        </select>
      </label>
      {draft.scope === "folder" && <div className="field">
        <button className="pick-item" type="button" onClick={() => void chooseFolder()} disabled={busy}>
          <Folder size={17}/><span>{folder || "Выберите папку"}</span>
        </button>
        {draft.folderId && missing && <p role="alert" className="field-error">Папка удалена. Выберите другую или измените область поиска.</p>}
      </div>}
      <Switch label="Только записи без меток" disabled={busy} checked={draft.untagged} onChange={(v) => setDraft({ ...draft, untagged: v })} />
      {!draft.untagged && <TextField label="Метка" disabled={busy} placeholder="Любая" value={draft.tag} maxLength={100} onChange={(e) => setDraft({ ...draft, tag: e.target.value })} />}
      <Switch label="Закрепить на этом устройстве" checked={pinned} disabled={busy || atLimit}
        description={atLimit ? "Сначала открепите одну из пяти подборок" : "Показывать первой среди быстрых фильтров"}
        onChange={setPinned} />
      {!missing && <p role="status" className="field-hint">{preview === draft ? "Сейчас подходит: " + count : "Ищем совпадения…"}</p>}
      {stale ? <>
        <p className="field-error" role="alert">{latest ? "Подборка изменилась." : "Подборка удалена."} Ваши правки остались в форме.</p>
        <div className="reader-actions">
          {latest && <Button disabled={busy} onClick={() => load(latest)}>Открыть новую версию</Button>}
          <Button disabled={busy} onClick={keepCopy}>Сохранить как новую</Button>
        </div>
      </> : error && <p className="field-error" role="alert">{error}</p>}
      <div className="reader-actions">
        {source.id ? <Button tone="ghost" disabled={busy || stale} icon={<Trash2 size={15}/>} onClick={() => void save(true)}>Удалить</Button>
          : <Button tone="ghost" disabled={busy} onClick={() => void leave(onClose)}>Отмена</Button>}
        <Button type="submit" tone="primary" busy={busy} disabled={stale || missing || !draft.name.trim()}>Сохранить подборку</Button>
      </div>
    </form>
  </Sheet>;
}
