import { reviewedCopy } from "../../content/reviewedCopy";
import { Star } from "lucide-react";
import { useEntryWindow } from "./useEntryWindow";
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { hostOf } from "../../core/icon";
import type { Entry } from "../../core/types";
import { ago } from "../hooks";
import { similarRows } from "../similarRows";
import { EntryIcon } from "../primitives";

type Props = {
  entries: Entry[];
  selectedId: string | null;
  scope?: string;
  onOpen: (e: Entry) => void;
  onContext?: (e: Entry, x: number, y: number) => void;
  onLongPress?: (e: Entry) => void;
  trash?: boolean;
  draggable?: boolean;
};

function subtitle(entry: Entry) {
  return entry.username || hostOf(entry.url) || (entry.type === "note" ? "Заметка" : "");
}

const Row = memo(function Row({ entry, similar, selected, pos, total, onOpen, onContext, onLongPress, trash, draggable }: { entry: Entry; similar?: { position: number; count: number }; selected: boolean; pos: number; total: number } & Omit<Props, "entries" | "selectedId" | "scope">) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fired = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = useRef<{ x: number; y: number } | null>(null);
  const sub = trash ? `Удалено ${ago(entry.deletedAt)}` : subtitle(entry);
  const hint = similar && reviewedCopy.similarEntries(similar.position, similar.count);
  return (
    <li role="option" aria-posinset={pos} aria-setsize={total} aria-selected={selected} id={`entry-${entry.id}`}>
      <button
        className={`entry-row${selected ? " is-selected" : ""}`}
        tabIndex={-1}
        draggable={draggable && !trash}
        onDragStart={(e) => {
          e.dataTransfer.setData("application/x-pandora-entry", entry.id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={() => {
          if (fired.current) {
            fired.current = false;
            return;
          }
          onOpen(entry);
        }}
        onContextMenu={(e) => {
          if (!onContext) return;
          e.preventDefault();
          onContext(entry, e.clientX, e.clientY);
        }}
        onPointerDown={(e) => {
          if (!onLongPress || e.pointerType === "mouse") return;
          clearTimeout(timer.current);
          fired.current = false;
          start.current = { x: e.clientX, y: e.clientY };
          timer.current = setTimeout(() => {
            fired.current = true;
            navigator.vibrate?.(12);
            onLongPress(entry);
          }, 450);
        }}
        onPointerMove={(e) => {
          if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 8) clearTimeout(timer.current);
        }}
        onPointerUp={() => { clearTimeout(timer.current); start.current = null; }}
        onPointerCancel={() => { clearTimeout(timer.current); start.current = null; fired.current = false; }}
      >
        <EntryIcon title={entry.title} url={entry.url} icon={entry.icon} size={36} />
        <span className="entry-text">
          <span className="entry-title" dir="auto">{entry.title}</span>
          {sub && <span className="entry-sub" dir="auto">{sub}</span>}
        </span>
        {similar && <span role="img" className="entry-similar" aria-label={hint} title={hint} dir="ltr">{similar.position}/{similar.count}</span>}
        {entry.favorite && !trash && <Star size={14} className="entry-fav" fill="currentColor" aria-label="В избранном" />}
      </button>
    </li>
  );
});

export function EntryList({ entries, selectedId, scope = "", ...rest }: Props) {
  const ref = useRef<HTMLUListElement>(null);
  const similar = useMemo(() => rest.trash ? null : similarRows(entries, subtitle), [entries, rest.trash]);
  const [cursor, setCursor] = useState<{ id: string; scope: string } | null>(null);
  const active = selectedId ?? (cursor?.scope === scope ? cursor.id : null);
  const index = active ? entries.findIndex((e) => e.id === active) : -1;
  const { start, end, windowed, above, below } = useEntryWindow(ref, entries.length, index, active, scope);
  const visibleId = index >= start && index < end ? active : null;

  const onKey = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing || !entries.length) return;
    const current = index < 0 ? 0 : index;
    const page = () => {
      const list = event.currentTarget;
      const viewport = list.closest<HTMLElement>(".mob-page-body") ?? list;
      return Math.max(1, Math.floor((viewport.clientHeight || 640) / (list.querySelector(".entry-row")?.clientHeight || 64)));
    };
    let next = current;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = entries.length - 1; break;
      case "ArrowDown": next = index + 1; break;
      case "ArrowUp": next = current - 1; break;
      case "PageDown": next += page(); break;
      case "PageUp": next -= page(); break;
      case "Enter":
      case " ":
        event.preventDefault();
        rest.onOpen(entries[current]!);
        return;
      case "ContextMenu":
      case "F10": {
        if ((event.key === "F10" && !event.shiftKey) || !visibleId) return;
        event.preventDefault();
        const box = document.getElementById("entry-" + visibleId)?.getBoundingClientRect();
        if (rest.onContext && box) rest.onContext(entries[current]!, box.left + 20, box.top + 20);
        else rest.onLongPress?.(entries[current]!);
        return;
      }
      default: return;
    }
    event.preventDefault();
    event.currentTarget.focus({ preventScroll: true });
    const entry = entries[Math.max(0, Math.min(entries.length - 1, next))]!;
    if (rest.onLongPress) setCursor({ id: entry.id, scope });
    else rest.onOpen(entry);
  };

  return (
    <ul ref={ref} className={windowed ? "entry-list is-windowed" : "entry-list"} role="listbox" aria-label="Записи"
      aria-activedescendant={visibleId ? "entry-" + visibleId : undefined} tabIndex={0} onKeyDown={onKey}>
      {above > 0 && <li role="presentation" aria-hidden="true" style={{ height: "calc(var(--record-size, 64px) * " + above + ")" }} />}
      {entries.slice(start, end).map((e, i) => (
        <Row key={e.id} entry={e} similar={similar?.get(e.id)} pos={start + i + 1} total={entries.length} selected={e.id === active} {...rest} />
      ))}
      {below > 0 && <li role="presentation" aria-hidden="true" style={{ height: "calc(var(--record-size, 64px) * " + below + ")" }} />}
    </ul>
  );
}
