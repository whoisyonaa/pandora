import { ArrowLeft, Cloud, KeyRound, Lock, Pencil, Plus, Search, Settings as SettingsIcon, ShieldCheck, Sparkles, Star, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lock, mutate, openEntryMobile, popMobile, startEdit, syncNow, useStore, type Tab } from "../app/store";
import type { Entry, EntryFilter } from "../core/types";
import { emptyTrash, toggleFavorite } from "../core/vault";
import { deviceId, platform } from "../platform";
import { closeDialog, ask } from "./dialogs";
import { Generator } from "./Generator";
import { Health } from "./Health";
import { Button, Empty, IconButton } from "./primitives";
import { Settings } from "./Settings";
import { Sheet } from "./Sheet";
import { newEntry, useIssueCount, useVisibleEntries } from "./shared";
import { entryActions, type Action } from "./vault/actions";
import { confirmDiscard, EntryEditor } from "./vault/EntryEditor";
import { EntryList } from "./vault/EntryList";
import { EntryView } from "./vault/EntryView";

export function Mobile() {
  const tab = useStore((s) => s.tab);
  const stack = useStore((s) => s.mobileStack);
  const [actions, setActions] = useState<{ entry: Entry; list: Action[] } | null>(null);

  // Android back: close sheet → leave editor/detail → return to the vault tab → minimise.
  useEffect(
    () =>
      platform().onBack(() => {
        if (closeDialog()) return true;
        if (document.querySelector(".sheet")) {
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
          return true;
        }
        const st = useStore.getState();
        if (st.mobileStack.at(-1) === "edit") {
          void confirmDiscard().then((ok) => ok && popMobile());
          return true;
        }
        if (popMobile()) return true;
        if (st.tab !== "vault") {
          useStore.setState({ tab: "vault" });
          return true;
        }
        return false;
      }),
    [],
  );

  return (
    <div className="mob">
      <div className="mob-tab" hidden={stack.length > 0} aria-hidden={stack.length > 0}>
        {tab === "vault" && <VaultTab onActions={(entry) => setActions({ entry, list: entryActions(entry) })} />}
        {tab === "generator" && (
          <Page title="Генератор">
            <Generator />
          </Page>
        )}
        {tab === "health" && (
          <Page title="Проверка">
            <Health onOpen={(e) => (useStore.setState({ tab: "vault" }), openEntryMobile(e.id))} />
          </Page>
        )}
        {tab === "settings" && (
          <Page title="Настройки">
            <Settings />
          </Page>
        )}
      </div>
      {stack.length === 0 && <TabBar />}
      {stack.includes("entry") && <EntryScreen covered={stack.at(-1) === "edit"} />}
      {stack.at(-1) === "edit" && (
        <Screen>
          <EntryEditor />
        </Screen>
      )}
      <Sheet open={Boolean(actions)} onClose={() => setActions(null)} title={actions?.entry.title} size="small">
        <div className="action-list">
          {actions?.list.map((a) => (
            <button
              key={a.id}
              className={`action-item${a.danger ? " is-danger" : ""}`}
              onClick={() => {
                setActions(null);
                a.run();
              }}
            >
              {a.icon}
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      </Sheet>
    </div>
  );
}

function Page({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mob-page">
      <header className="mob-head">
        <h1>{title}</h1>
      </header>
      <div className="mob-page-body">{children}</div>
    </div>
  );
}

function TabBar() {
  const tab = useStore((s) => s.tab);
  const issues = useIssueCount();
  const items: { id: Tab; label: string; icon: ReactNode; badge?: number }[] = [
    { id: "vault", label: "Пароли", icon: <KeyRound size={22} /> },
    { id: "generator", label: "Генератор", icon: <Sparkles size={22} /> },
    { id: "health", label: "Проверка", icon: <ShieldCheck size={22} />, badge: issues },
    { id: "settings", label: "Настройки", icon: <SettingsIcon size={22} /> },
  ];
  return (
    <nav className="tabbar" aria-label="Разделы">
      {items.map((it) => (
        <button key={it.id} className={`tab${tab === it.id ? " is-on" : ""}`} aria-current={tab === it.id ? "page" : undefined} onClick={() => useStore.setState({ tab: it.id })}>
          <span className="tab-icon">
            {it.icon}
            {it.badge ? <span className="tab-badge">{it.badge > 99 ? "99+" : it.badge}</span> : null}
          </span>
          <span className="tab-label">{it.label}</span>
        </button>
      ))}
    </nav>
  );
}

function VaultTab({ onActions }: { onActions: (e: Entry) => void }) {
  const entries = useVisibleEntries();
  const filter = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const folders = useStore((s) => s.session!.doc.folders);
  const hasTrash = useStore((s) => s.session!.doc.entries.some((e) => e.deletedAt));
  const sync = useStore((s) => s.sync);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  const chips = useMemo(() => {
    const list: { key: string; label: string; f: EntryFilter; icon?: ReactNode }[] = [
      { key: "all", label: "Все", f: { kind: "all" } },
      { key: "fav", label: "Избранное", f: { kind: "favorites" }, icon: <Star size={14} /> },
      ...folders
        .filter((f) => !f.parentId)
        .sort((a, b) => a.name.localeCompare(b.name, "ru"))
        .map((f) => ({ key: f.id, label: f.name, f: { kind: "folder", folderId: f.id } as EntryFilter })),
    ];
    if (hasTrash) list.push({ key: "trash", label: "Корзина", f: { kind: "trash" }, icon: <Trash2 size={14} /> });
    return list;
  }, [folders, hasTrash]);
  const activeKey = filter.kind === "folder" ? filter.folderId : filter.kind === "favorites" ? "fav" : filter.kind;

  return (
    <div className="mob-page">
      <header className={`mob-head${scrolled ? " is-scrolled" : ""}`}>
        <h1>Pandora</h1>
        <div className="mob-head-actions">
          {sync.status !== "off" && (
            <IconButton label="Синхронизировать" onClick={() => void syncNow()}>
              <Cloud size={20} className={sync.status === "running" ? "pulse" : sync.status === "error" ? "is-error" : undefined} />
            </IconButton>
          )}
          <IconButton label="Заблокировать" onClick={() => void lock()}>
            <Lock size={20} />
          </IconButton>
        </div>
      </header>
      <div
        ref={scroller}
        className="mob-page-body"
        onScroll={(e) => {
          const s = (e.target as HTMLElement).scrollTop > 4;
          if (s !== scrolled) setScrolled(s);
        }}
      >
        <div className="mob-search">
          <Search size={18} />
          <input type="search" placeholder="Поиск" enterKeyHint="search" autoCapitalize="off" autoCorrect="off" value={query} onChange={(e) => useStore.setState({ query: e.target.value })} />
          {query && (
            <button className="mob-search-clear" aria-label="Очистить" onClick={() => useStore.setState({ query: "" })}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="chips" role="tablist" aria-label="Фильтр">
          {chips.map((c) => (
            <button key={c.key} role="tab" aria-selected={activeKey === c.key} className={`chip${activeKey === c.key ? " is-on" : ""}`} onClick={() => useStore.setState({ filter: c.f })}>
              {c.icon}
              {c.label}
            </button>
          ))}
        </div>
        {filter.kind === "trash" && entries.length > 0 && (
          <div className="trash-bar">
            <span>Записи в корзине можно восстановить</span>
            <Button
              tone="ghost"
              onClick={async () => {
                const ok = await ask({ title: "Очистить корзину?", body: "Записи удалятся навсегда на всех устройствах.", confirm: "Очистить", danger: true });
                if (ok !== null) mutate(emptyTrash);
              }}
            >
              Очистить
            </Button>
          </div>
        )}
        {entries.length ? (
          <EntryList entries={entries} selectedId={null} trash={filter.kind === "trash"} onOpen={(e) => openEntryMobile(e.id)} onLongPress={onActions} />
        ) : query ? (
          <Empty icon={<Search size={24} />} title="Ничего не нашлось" />
        ) : (
          <Empty icon={<KeyRound size={24} />} title="Здесь пока пусто">
            Нажмите «+», чтобы добавить первый пароль.
          </Empty>
        )}
      </div>
      {filter.kind !== "trash" && (
        <button className="fab" aria-label="Новая запись" onClick={() => newEntry(true)}>
          <Plus size={26} />
        </button>
      )}
    </div>
  );
}

/** Full-screen pushed layer with an edge swipe back (left 24 px, like the system gesture). */
function Screen({ children, onBack, covered }: { children: ReactNode; onBack?: () => void; covered?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x0: number; y0: number; dx: number; t: number; v: number; locked: boolean | null } | null>(null);

  const down = (e: React.PointerEvent) => {
    if (!onBack || e.pointerType === "mouse" || e.clientX > 24) return;
    drag.current = { x0: e.clientX, y0: e.clientY, dx: 0, t: performance.now(), v: 0, locked: null };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (d.locked === null && Math.hypot(dx, dy) > 8) d.locked = Math.abs(dx) > Math.abs(dy);
    if (!d.locked) return;
    const now = performance.now();
    d.v = (dx - d.dx) / Math.max(1, now - d.t);
    d.t = now;
    d.dx = Math.max(0, dx);
    el.style.transition = "none";
    el.style.transform = `translateX(${d.dx}px)`;
  };
  const up = () => {
    const d = drag.current;
    const el = ref.current;
    drag.current = null;
    if (!d || !el || !d.locked) return;
    el.style.removeProperty("transition");
    if (d.dx > el.clientWidth * 0.35 || d.v > 0.5) {
      el.style.transform = "translateX(100%)";
      setTimeout(() => onBack?.(), 200);
    } else el.style.transform = "";
  };

  return (
    <div ref={ref} className={`screen${covered ? " is-covered" : ""}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {children}
    </div>
  );
}

function EntryScreen({ covered }: { covered: boolean }) {
  const entry = useStore((s) => s.session!.doc.entries.find((e) => e.id === s.selectedId) ?? null);
  const back = () => popMobile();
  useEffect(() => {
    if (!entry) popMobile();
  }, [entry]);
  if (!entry) return null;
  return (
    <Screen onBack={back} covered={covered}>
      <header className="appbar">
        <IconButton label="Назад" onClick={back}>
          <ArrowLeft size={22} />
        </IconButton>
        <div className="appbar-spacer" />
        {!entry.deletedAt && (
          <>
            <IconButton label={entry.favorite ? "Убрать из избранного" : "В избранное"} active={entry.favorite} onClick={() => mutate((d) => toggleFavorite(d, entry.id, deviceId()))}>
              <Star size={21} fill={entry.favorite ? "currentColor" : "none"} />
            </IconButton>
            <IconButton label="Изменить" onClick={() => startEdit(entry)}>
              <Pencil size={20} />
            </IconButton>
          </>
        )}
      </header>
      <div className="screen-body">
        <EntryView entry={entry} mobile />
      </div>
    </Screen>
  );
}
