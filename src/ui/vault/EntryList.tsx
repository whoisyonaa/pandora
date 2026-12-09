import { Star } from "lucide-react";
import { memo, useEffect, useRef } from "react";
import { hostOf } from "../../core/icon";
import type { Entry } from "../../core/types";
import { ago } from "../hooks";
import { EntryIcon } from "../primitives";

type Props = {
  entries: Entry[];
  selectedId: string | null;
  onOpen: (e: Entry) => void;
  onContext?: (e: Entry, x: number, y: number) => void;
  onLongPress?: (e: Entry) => void;
  trash?: boolean;
  draggable?: boolean;
};

const Row = memo(function Row({ entry, selected, onOpen, onContext, onLongPress, trash, draggable }: { entry: Entry; selected: boolean } & Omit<Props, "entries" | "selectedId">) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const fired = useRef(false);
  const start = useRef<{ x: number; y: number } | null>(null);
  const sub = trash ? `Удалено ${ago(entry.deletedAt)}` : entry.username || hostOf(entry.url) || (entry.type === "note" ? "Заметка" : "");
  return (
    <li role="option" aria-selected={selected} id={`entry-${entry.id}`}>
      <button
        className={`entry-row${selected ? " is-selected" : ""}`}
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
        onPointerUp={() => clearTimeout(timer.current)}
        onPointerCancel={() => clearTimeout(timer.current)}
      >
        <EntryIcon title={entry.title} url={entry.url} icon={entry.icon} size={36} />
        <span className="entry-text">
          <span className="entry-title">{entry.title}</span>
          {sub && <span className="entry-sub">{sub}</span>}
        </span>
        {entry.favorite && !trash && <Star size={14} className="entry-fav" fill="currentColor" aria-label="В избранном" />}
      </button>
    </li>
  );
});

export function EntryList({ entries, selectedId, ...rest }: Props) {
  const ref = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!selectedId) return;
    document.getElementById(`entry-${selectedId}`)?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);
  return (
    <ul ref={ref} className="entry-list" role="listbox" aria-label="Записи" aria-activedescendant={selectedId ? `entry-${selectedId}` : undefined}>
      {entries.map((e) => (
        <Row key={e.id} entry={e} selected={e.id === selectedId} {...rest} />
      ))}
    </ul>
  );
}
