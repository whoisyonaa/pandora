import { Check, ListFilter, Pin, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast, useStore } from "../app/store";
import { activePins, MAX_COLLECTION_PINS } from "../core/collectionPins";
import { time } from "../core/clock";
import { folderLabel } from "../core/folders";
import type { SmartCollection } from "../core/types";
import { PAGE, Pages } from "./Pages";
import { TextField } from "./primitives";
import { Sheet } from "./Sheet";
import { similarRows } from "./similarRows";
import { navigate } from "./vault/EntryEditor";

const SHORTCUTS = MAX_COLLECTION_PINS + 1;
type Row = { item: SmartCollection; label: string; pinned: boolean };

export function useCollectionRows() {
  const source = useStore(s => s.session?.doc.collections);
  const ids = useStore(s => s.session?.local.collectionPins);
  return useMemo<Row[]>(() => {
    const active = (source ?? []).filter(c => !c.deletedAt);
    const similar = similarRows(active.map(c => ({ id: c.id, title: c.name, createdAt: c.updatedAt })));
    const order = new Map(activePins(ids, source).map((id, i) => [id,i]));
    return active.sort((a,b) => (order.get(a.id) ?? SHORTCUTS) - (order.get(b.id) ?? SHORTCUTS) ||
      time(b.updatedAt) - time(a.updatedAt) || (a.id < b.id ? -1 : 1)).map(item => {
      const nth = similar.get(item.id);
      return { item, pinned:order.has(item.id), label: nth ? item.name + " · " + nth.position + "/" + nth.count : item.name };
    });
  }, [source, ids]);
}

type PickerProps = {
  rows: Row[];
  selected?: string;
  editing?: boolean;
  onClose: () => void;
  onPick: (item?: SmartCollection) => void;
};

export function CollectionPicker({ rows, selected, editing, onClose, onPick }: PickerProps) {
  const [query, setQuery] = useState("");
  const [requested, setPage] = useState(0);
  const needle = folderLabel(query);
  const visible = needle ? rows.filter(r => folderLabel(r.label).includes(needle)) : rows;
  const page = Math.max(0, Math.min(requested, Math.ceil(visible.length / PAGE) - 1));
  return <Sheet open title={editing ? "Выбрать подборку" : "Все подборки"} size="small" onClose={onClose}>
    <TextField type="search" label="Найти подборку" autoFocus autoComplete="off" value={query}
      onChange={e => {setQuery(e.target.value); setPage(0);}} />
    <Pages count={visible.length} page={page} set={setPage} />
    <div className="pick-list" role="group" aria-label="Подборки">
      {editing && <button type="button" className="pick-item is-new" onClick={() => onPick()}>
        <Plus size={18}/><span>Новая подборка</span>
      </button>}
      {visible.slice(page * PAGE, page * PAGE + PAGE).map(({item, label, pinned}) => (
        <button key={item.id} type="button" className="pick-item" aria-pressed={item.id === selected} onClick={() => onPick(item)}>
          {pinned ? <Pin size={17}/> : <ListFilter size={17}/>}<span>{label}</span>
          {item.id === selected && <Check size={17} className="pick-check" />}
        </button>
      ))}
      {!visible.length && <p role="status" className="fine-print">Такой подборки нет</p>}
    </div>
  </Sheet>;
}

/** Keep the active filter accessible even if a newer edit displaces its shortcut. */
export function CollectionShelf({ mobile = false }: { mobile?: boolean }) {
  const rows = useCollectionRows();
  const selected = useStore(s => s.tab === "vault" && s.filter.kind === "smart" ? s.filter.id : undefined);
  const [open, setOpen] = useState(false);
  const quick = rows.slice(0, SHORTCUTS);
  if (selected && !quick.some(r => r.item.id === selected)) {
    const current = rows.find(r => r.item.id === selected);
    if (current) quick.splice(SHORTCUTS - 1, 1, current);
  }
  const choose = (item?: SmartCollection) => {
    setOpen(false);
    if (!item) return;
    void navigate(() => {
      if (!useStore.getState().session?.doc.collections?.some(c => !c.deletedAt && c.id === item.id)) {
        toast("Подборка удалена");
        return;
      }
      useStore.setState({tab:"vault", filter:{kind:"smart", id:item.id}, selectedId:null, ...(!mobile && { query:"" })});
    });
  };
  const base = mobile ? "chip" : "nav-item";
  return <>
    {quick.map(({item, label, pinned}) => {
      const active = item.id === selected;
      return <button type="button" key={item.id} aria-pressed={active} onClick={() => choose(item)}
        data-pinned={pinned || undefined} aria-describedby={pinned ? "pinned-filter-hint" : undefined}
        className={base + (active ? mobile ? " is-on" : " is-active" : "")}>
        {pinned ? <Pin size={mobile ? 14 : 16}/> : !mobile && <ListFilter size={16}/>}
        <span className={mobile ? "chip-name" : "nav-label"} title={label}>{label}</span>
      </button>;
    })}
    {rows.length > SHORTCUTS && <button type="button" className={mobile ? "chip collection-add" : "nav-item"} onClick={() => setOpen(true)}>
      <ListFilter size={16}/><span className="nav-label">Все подборки · {rows.length}</span>
    </button>}
    <span id="pinned-filter-hint" hidden>Закреплено на этом устройстве</span>
    {open && <CollectionPicker rows={rows} selected={selected} onPick={choose} onClose={() => setOpen(false)}/>}
  </>;
}
