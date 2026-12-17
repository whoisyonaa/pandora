import { navigate } from "./vault/EntryEditor";
import { Lock, Plus, Search, Settings as SettingsIcon, ShieldCheck, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { lock, useStore } from "../app/store";
import { hostOf } from "../core/icon";
import { filterEntries } from "../core/search";
import { EntryIcon, Kbd } from "./primitives";
import { Sheet } from "./Sheet";

type Item = { id: string; label: string; sub?: string; icon: ReactNode; run: () => void };

export function CommandPalette({ open, onClose, onNew }: { open: boolean; onClose: () => void; onNew: () => void }) {
  const doc = useStore((s) => s.session?.doc);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);

  const items = useMemo<Item[]>(() => {
    if (!open || !doc) return [];
    const go = (tab: "vault" | "generator" | "health" | "settings") => () => useStore.setState({ tab });
    const commands: Item[] = [
      { id: "new", label: "Новая запись", icon: <Plus size={16} />, run: onNew },
      { id: "gen", label: "Генератор паролей", icon: <Sparkles size={16} />, run: go("generator") },
      { id: "health", label: "Проверка паролей", icon: <ShieldCheck size={16} />, run: go("health") },
      { id: "settings", label: "Настройки", icon: <SettingsIcon size={16} />, run: go("settings") },
      { id: "lock", label: "Заблокировать", icon: <Lock size={16} />, run: () => void lock() },
    ];
    const entries = filterEntries(doc, { kind: "all" }, q, "used")
      .slice(0, 8)
      .map<Item>((e) => ({
        id: "entry:" + e.id,
        label: e.title,
        sub: e.username || hostOf(e.url),
        icon: <EntryIcon title={e.title} url={e.url} icon={e.icon} size={22} />,
        run: () => useStore.setState({ tab: "vault", filter: { kind: "all" }, query: "", selectedId: e.id, editing: null }),
      }));
    const cmds = q ? commands.filter((c) => c.label.toLowerCase().includes(q.toLowerCase())) : commands;
    return [...entries, ...cmds];
  }, [open, doc, q, onNew]);

  useEffect(() => {
    if (!open) { setQ(""); setActive(0); }
  }, [open]);
  const current = Math.min(active, Math.max(0, items.length - 1));
  useEffect(() => {
    if (open) document.getElementById("palette-option-" + current)?.scrollIntoView({ block: "nearest" });
  }, [open, current]);

  const run = (i: Item | undefined) => {
    if (!i) return;
    onClose();
    setQ("");
    if (i.id === "lock" || i.id === "new") i.run();
    else void navigate(i.run);
  };

  return (
    <Sheet open={open} onClose={onClose} size="medium" title="Быстрый поиск">
      <div className="palette">
        <div className="palette-input">
          <Search size={18} />
          <input
            role="combobox"
            aria-controls="palette-options"
            aria-expanded={true}
            aria-activedescendant={items.length ? "palette-option-" + current : undefined}
            aria-label="Найти запись или команду"
            autoFocus
            placeholder="Найти запись или команду"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || !items.length) return;
              if (e.key === "ArrowDown") (e.preventDefault(), setActive(Math.min(items.length - 1, current + 1)));
              if (e.key === "ArrowUp") (e.preventDefault(), setActive(Math.max(0, current - 1)));
              if (e.key === "Enter") (e.preventDefault(), run(items[current]));
            }}
          />
          <Kbd>Esc</Kbd>
        </div>
        <ul className="palette-list" id="palette-options" role="listbox" aria-label="Записи и команды">
          {items.map((it, i) => (
            <li key={it.id} id={"palette-option-" + i} role="option" aria-selected={i === current}>
              <button tabIndex={-1} className={`palette-item${i === current ? " is-active" : ""}`} onMouseEnter={() => setActive(i)} onClick={() => run(it)}>
                {it.icon}
                <span className="palette-label">{it.label}</span>
                {it.sub && <span className="palette-sub">{it.sub}</span>}
              </button>
            </li>
          ))}
          {!items.length && <li className="palette-empty">Ничего не нашлось</li>}
        </ul>
      </div>
    </Sheet>
  );
}
