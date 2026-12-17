import { ArrowLeft, Cloud, Folder, KeyRound, Lock, Pencil, Plus, Search, Settings as SettingsIcon, ShieldCheck, Sparkles, Star, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { lock, openEntryMobile, popMobile, startEdit, syncNow, useStore, type Tab } from "../app/store";
import type { Entry, EntryFilter } from "../core/types";
import { folderRows } from "../core/folders";
import { pickFolder } from "./vault/FolderPicker";
import { Generator } from "./Generator";
import { Health } from "./Health";
import { Button, Empty, IconButton } from "./primitives";
import { Settings } from "./Settings";
import { Sheet } from "./Sheet";
import { firstVisibleEntry, newEntry, useIssueCount, useVisibleEntries } from "./shared";
import { clearTrash, entryActions, favorite, type Action } from "./vault/actions";
import { CollectionControl, useFilterFeedback } from "./Collections";
import { CollectionShelf } from "./CollectionShelf";
import { EntryEditor } from "./vault/EntryEditor";
import { EntryList } from "./vault/EntryList";
import { EntryView } from "./vault/EntryView";
import { AndroidMark } from "./AndroidMark";

export function Mobile() {
  const tab = useStore((s) => s.tab);
  const stack = useStore((s) => s.mobileStack);
  const [actions, setActions] = useState<{ entry: Entry; list: Action[] } | null>(null);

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
  const feedback = useFilterFeedback();
  const hasTrash = useStore((s) => s.session!.doc.entries.some((e) => e.deletedAt));
  const sync = useStore((s) => s.sync);
  const pending = useStore((s) => !!s.session?.local.webdav?.pendingChanges);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrolled, setScrolled] = useState(false);

  const tree = useMemo(() => folderRows(folders), [folders]);
  const chips = useMemo(() => {
    const list: { key: string; label: string; f: EntryFilter; icon?: ReactNode }[] = [
      { key: "all", label: "Все", f: { kind: "all" } },
      { key: "fav", label: "Избранное", f: { kind: "favorites" }, icon: <Star size={14} /> },
      ...tree.filter(row => row.depth === 0).slice(0, 8)
        .map(({folder, title}) => ({ key: "folder-" + folder.id, label: title, f: { kind: "folder", folderId: folder.id } as EntryFilter })),
    ];
    if (filter.kind === "folder" && !list.some((item) => item.key === "folder-" + filter.folderId)) {
      const active = tree.find(row => row.folder.id === filter.folderId);
      if (active) list.splice(2, 0, { key: "folder-" + active.folder.id, label: active.label, f: filter });
    }
    if (hasTrash) list.push({ key: "trash", label: "Корзина", f: { kind: "trash" }, icon: <Trash2 size={14} /> });
    return list;
  }, [tree, hasTrash, filter]);
  const activeKey = filter.kind === "folder" ? "folder-" + filter.folderId : filter.kind === "favorites" ? "fav" : filter.kind;
  const chip = (c: (typeof chips)[number]) => (
    <button type="button" key={c.key} aria-pressed={activeKey === c.key} className={`chip${activeKey === c.key ? " is-on" : ""}`}
      onClick={() => useStore.setState({ filter: c.f })}>
      {c.icon}<span className="chip-name" title={c.label}>{c.label}</span>
    </button>
  );

  return (
    <div className="mob-page">
      <header className={`mob-head${scrolled ? " is-scrolled" : ""}`}>
        <h1 className={document.documentElement.dataset.platform === "android" ? "mob-brand-heading" : undefined}>
          {document.documentElement.dataset.platform === "android" && <AndroidMark />}Pandora
        </h1>
        <div className="mob-head-actions">
          {pending && <span id="sync-pending-hint" hidden>Есть локальные изменения</span>}
          {sync.status !== "off" && (
            <IconButton label="Синхронизировать" aria-describedby={pending ? "sync-pending-hint" : undefined}
              data-pending={(pending && sync.status !== "running" && sync.status !== "error") || undefined}
              onClick={() => sync.status === "error" ? useStore.setState({ tab: "settings" }) : void syncNow()}>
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
          <input type="search" aria-label="Поиск по хранилищу" placeholder="Поиск" enterKeyHint="search" autoCapitalize="off" autoCorrect="off"
            value={query} onChange={(e) => useStore.setState({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
              e.preventDefault();
              const first = firstVisibleEntry();
              if (first) { e.currentTarget.blur(); openEntryMobile(first.id); }
            }} />
          {query && (
            <button className="mob-search-clear" aria-label="Очистить" onClick={() => useStore.setState({ query: "" })}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="chips" role="group" aria-label="Фильтр">
          {chips.slice(0, 2).map(chip)}
          <CollectionShelf mobile/>
          {chips.slice(2).map(chip)}
          <button type="button" aria-pressed={filter.kind === "unfiled"} className={"chip collection-add" + (filter.kind === "unfiled" ? " is-on" : "")}
            onClick={async () => {
              const target = await pickFolder(filter.kind === "folder" ? filter.folderId : null, "filter");
              if (target === undefined || !useStore.getState().session) return;
              useStore.setState({ filter: target === null ? { kind: "unfiled" } : { kind: "folder", folderId: target } });
            }}><Folder size={15}/>{filter.kind === "unfiled" ? "Без папки" : "Папки"}</button>
          <CollectionControl mobile />
        </div>
        {filter.kind === "trash" && entries.length > 0 && (
          <div className="trash-bar">
            <span>Записи в корзине можно восстановить</span>
            <Button
              tone="ghost"
              onClick={() => void clearTrash()}
            >
              Очистить
            </Button>
          </div>
        )}
        {entries.length ? (
          <EntryList entries={entries} selectedId={null} scope={JSON.stringify([filter, query])} trash={filter.kind === "trash"} onOpen={(e) => openEntryMobile(e.id)} onLongPress={onActions} />
        ) : feedback.empty ?? (query ? (
          <Empty icon={<Search size={24} />} title="Ничего не нашлось" />
        ) : filter.kind === "trash" ? (
          <Empty icon={<Trash2 size={24}/>} title="Корзина пуста" />
        ) : (
          <Empty icon={<KeyRound size={24} />} title="Здесь пока пусто">
            Нажмите «+», чтобы добавить первый пароль.
          </Empty>
        ))}
        {feedback.editor}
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
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drag = useRef<{ id: number; x0: number; y0: number; dx: number; t: number; v: number; locked: boolean | null } | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const down = (e: React.PointerEvent) => {
    if (!onBack || covered || document.querySelector(".sheet") || timer.current || drag.current || e.pointerType === "mouse" || e.clientX > 24) return;
    drag.current = { id: e.pointerId, x0: e.clientX, y0: e.clientY, dx: 0, t: performance.now(), v: 0, locked: null };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el || d.id !== e.pointerId) return;
    const dx = e.clientX - d.x0;
    const dy = e.clientY - d.y0;
    if (d.locked === null && Math.hypot(dx, dy) > 8) {
      d.locked = dx > Math.abs(dy);
      if (d.locked) el.setPointerCapture?.(e.pointerId);
    }
    if (!d.locked) return;
    const now = performance.now();
    d.v = (dx - d.dx) / Math.max(1, now - d.t);
    d.t = now;
    d.dx = Math.max(0, dx);
    el.style.transition = "none";
    el.style.transform = "translateX(" + d.dx + "px)";
  };
  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const d = drag.current;
    const el = ref.current;
    if (!d || !el || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.locked) return;
    el.style.removeProperty("transition");
    const fast = d.dx > 32 && d.v > 0.5 && performance.now() - d.t < 100;
    if (!cancelled && (d.dx > (el.clientWidth || window.innerWidth) * 0.35 || fast)) {
      el.style.transform = "translateX(100%)";
      const delay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 200;
      timer.current = setTimeout(() => {
        timer.current = null;
        if (useStore.getState().mobileStack.at(-1) === "entry") onBack?.();
        else el.style.transform = "";
      }, delay);
    } else el.style.transform = "";
  };

  return (
    <div ref={ref} className={covered ? "screen is-covered" : "screen"} inert={covered}
      onPointerDown={down} onPointerMove={move} onPointerUp={(e) => finish(e, false)} onPointerCancel={(e) => finish(e, true)}>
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
            <IconButton label={entry.favorite ? "Убрать из избранного" : "В избранное"} active={entry.favorite} onClick={() => favorite(entry)}>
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
