import { ChevronRight, Cloud, CloudOff, Folder, FolderPlus, Inbox, KeyRound, Lock, Plus, Search, Settings as SettingsIcon, ShieldCheck, Sparkles, Star, Trash2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { copySecret, lock, mutate, selectEntry, startEdit, syncNow, useStore } from "../app/store";
import type { EntryFilter, Folder as FolderT, SortMode } from "../core/types";
import { deleteFolder, emptyTrash, moveEntry, renameFolder } from "../core/vault";
import { deviceId } from "../platform";
import { CommandPalette } from "./CommandPalette";
import { openMenu } from "./ContextMenu";
import { ask } from "./dialogs";
import { Generator } from "./Generator";
import { Health } from "./Health";
import { ago, isTypingTarget, useHotkeys } from "./hooks";
import { Button, Empty, IconButton, Kbd } from "./primitives";
import { Settings } from "./Settings";
import { filterTitle, newEntry, useIssueCount, useVisibleEntries } from "./shared";
import { entryActions, trash } from "./vault/actions";
import { confirmDiscard, EntryEditor } from "./vault/EntryEditor";
import { EntryList } from "./vault/EntryList";
import { EntryView } from "./vault/EntryView";
import { newFolder } from "./vault/FolderPicker";

const sameFilter = (a: EntryFilter, b: EntryFilter) => a.kind === b.kind && (a.kind !== "folder" || (b.kind === "folder" && a.folderId === b.folderId));

export function Desktop() {
  const tab = useStore((s) => s.tab);
  const [palette, setPalette] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const create = useCallback(() => void confirmDiscard().then((ok) => ok && newEntry(false)), []);

  useHotkeys({
    "mod+k": (e) => (e.preventDefault(), setPalette(true)),
    "mod+n": (e) => (e.preventDefault(), create()),
    "mod+l": (e) => (e.preventDefault(), void lock()),
    "mod+f": (e) => {
      e.preventDefault();
      useStore.setState({ tab: "vault" });
      setTimeout(() => searchRef.current?.select(), 0);
    },
  });

  return (
    <div className="desk">
      <header className="titlebar">
        <div className="titlebar-brand">
          <img src="./pandora-mark.svg" alt="" width={18} height={18} />
          <span>Pandora</span>
        </div>
        <label className="titlebar-search">
          <Search size={15} />
          <input
            ref={searchRef}
            placeholder="Поиск"
            value={useStore((s) => s.query)}
            onChange={(e) => useStore.setState({ query: e.target.value, tab: "vault" })}
            onKeyDown={(e) => {
              if (e.key === "Escape") useStore.setState({ query: "" });
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                (document.querySelector(".entry-row") as HTMLElement | null)?.click();
                searchRef.current?.blur();
              }
            }}
          />
          <Kbd>Ctrl K</Kbd>
        </label>
        <div className="titlebar-spacer" />
      </header>
      <Sidebar onNew={create} />
      {tab === "vault" ? (
        <>
          <ListPane onNew={create} />
          <main className="mainpane">
            <MainPane onNew={create} />
          </main>
        </>
      ) : (
        <main className="mainpane is-wide">
          <div className="page">
            <h1 className="page-title">{tab === "health" ? "Проверка паролей" : tab === "generator" ? "Генератор" : "Настройки"}</h1>
            {tab === "health" && <Health onOpen={(e) => useStore.setState({ tab: "vault", filter: { kind: "all" }, selectedId: e.id, editing: null })} />}
            {tab === "generator" && (
              <div className="card page-card">
                <Generator />
              </div>
            )}
            {tab === "settings" && <Settings />}
          </div>
        </main>
      )}
      <CommandPalette open={palette} onClose={() => setPalette(false)} onNew={create} />
    </div>
  );
}

function NavItem({ icon, label, count, active, onClick, onDrop, onContext, indent = 0, trailing }: { icon: ReactNode; label: string; count?: number; active: boolean; onClick: () => void; onDrop?: (entryId: string) => void; onContext?: (x: number, y: number) => void; indent?: number; trailing?: ReactNode }) {
  const [over, setOver] = useState(false);
  const dnd = onDrop
    ? {
        onDragOver: (e: DragEvent) => {
          if (!e.dataTransfer.types.includes("application/x-pandora-entry")) return;
          e.preventDefault();
          setOver(true);
        },
        onDragLeave: () => setOver(false),
        onDrop: (e: DragEvent) => {
          setOver(false);
          const id = e.dataTransfer.getData("application/x-pandora-entry");
          if (id) onDrop(id);
        },
      }
    : {};
  return (
    <button
      className={`nav-item${active ? " is-active" : ""}${over ? " is-drop" : ""}`}
      style={{ paddingLeft: 10 + indent * 14 }}
      onClick={onClick}
      onContextMenu={
        onContext
          ? (e) => {
              e.preventDefault();
              onContext(e.clientX, e.clientY);
            }
          : undefined
      }
      {...dnd}
    >
      {trailing}
      {icon}
      <span className="nav-label">{label}</span>
      {count !== undefined && count > 0 && <span className="nav-count">{count}</span>}
    </button>
  );
}

function Sidebar({ onNew }: { onNew: () => void }) {
  const doc = useStore((s) => s.session!.doc);
  const filter = useStore((s) => s.filter);
  const tab = useStore((s) => s.tab);
  const sync = useStore((s) => s.sync);
  const lastSync = useStore((s) => s.session!.local.webdav?.lastSyncAt ?? null);
  const issues = useIssueCount();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const counts = useMemo(() => {
    const live = doc.entries.filter((e) => !e.deletedAt);
    const byFolder = new Map<string, number>();
    live.forEach((e) => e.folderId && byFolder.set(e.folderId, (byFolder.get(e.folderId) ?? 0) + 1));
    return { all: live.length, fav: live.filter((e) => e.favorite).length, unfiled: live.filter((e) => !e.folderId).length, trash: doc.entries.length - live.length, byFolder };
  }, [doc.entries]);

  const go = (f: EntryFilter) => useStore.setState({ tab: "vault", filter: f, selectedId: null, editing: null });
  const isOn = (f: EntryFilter) => tab === "vault" && sameFilter(filter, f);
  const moveTo = (folderId: string | null) => (entryId: string) => mutate((d) => moveEntry(d, entryId, folderId, deviceId()));

  const folderMenu = (f: FolderT, x: number, y: number) =>
    openMenu(x, y, [
      { id: "sub", label: "Вложенная папка", icon: <FolderPlus size={16} />, run: () => void newFolder(f.id) },
      {
        id: "rename",
        label: "Переименовать",
        icon: <Folder size={16} />,
        run: async () => {
          const name = await ask({ title: "Переименовать папку", confirm: "Сохранить", input: { label: "Название", initial: f.name, validate: (v) => (v.trim() ? null : "Введите название") } });
          if (name) mutate((d) => renameFolder(d, f.id, name, deviceId()));
        },
      },
      {
        id: "delete",
        label: "Удалить папку",
        icon: <Trash2 size={16} />,
        danger: true,
        run: async () => {
          const ok = await ask({ title: `Удалить «${f.name}»?`, body: "Записи из папки и вложенных папок останутся и переместятся в «Без папки».", confirm: "Удалить папку", danger: true });
          if (ok === null) return;
          mutate((d) => deleteFolder(d, f.id, deviceId()));
          if (filter.kind === "folder") go({ kind: "all" });
        },
      },
    ]);

  const tree = (parentId: string | null, depth: number): ReactNode =>
    doc.folders
      .filter((f) => f.parentId === parentId)
      .sort((a, b) => a.name.localeCompare(b.name, "ru"))
      .map((f) => {
        const hasKids = doc.folders.some((c) => c.parentId === f.id);
        const closed = collapsed.has(f.id);
        return (
          <div key={f.id}>
            <NavItem
              icon={<Folder size={16} />}
              label={f.name}
              count={counts.byFolder.get(f.id)}
              indent={depth}
              active={isOn({ kind: "folder", folderId: f.id })}
              onClick={() => go({ kind: "folder", folderId: f.id })}
              onDrop={moveTo(f.id)}
              onContext={(x, y) => folderMenu(f, x, y)}
              trailing={
                hasKids ? (
                  <span
                    className={`nav-caret${closed ? "" : " is-open"}`}
                    role="button"
                    aria-label={closed ? "Развернуть" : "Свернуть"}
                    onClick={(e) => {
                      e.stopPropagation();
                      setCollapsed((s) => {
                        const n = new Set(s);
                        if (n.has(f.id)) n.delete(f.id);
                        else n.add(f.id);
                        return n;
                      });
                    }}
                  >
                    <ChevronRight size={13} />
                  </span>
                ) : (
                  <span className="nav-caret is-empty" />
                )
              }
            />
            {hasKids && !closed && tree(f.id, depth + 1)}
          </div>
        );
      });

  return (
    <aside className="sidebar">
      <Button tone="primary" block icon={<Plus size={16} />} onClick={onNew} className="sidebar-new">
        Новая запись
      </Button>
      <nav className="nav" aria-label="Разделы">
        <NavItem icon={<KeyRound size={16} />} label="Все записи" count={counts.all} active={isOn({ kind: "all" })} onClick={() => go({ kind: "all" })} />
        <NavItem icon={<Star size={16} />} label="Избранное" count={counts.fav} active={isOn({ kind: "favorites" })} onClick={() => go({ kind: "favorites" })} />
        <NavItem icon={<Inbox size={16} />} label="Без папки" count={counts.unfiled} active={isOn({ kind: "unfiled" })} onClick={() => go({ kind: "unfiled" })} onDrop={moveTo(null)} />
        <div className="nav-heading">
          <span>Папки</span>
          <IconButton label="Новая папка" onClick={() => void newFolder()}>
            <FolderPlus size={15} />
          </IconButton>
        </div>
        {doc.folders.length ? tree(null, 0) : <p className="nav-empty">Перетащите сюда записи, чтобы разложить их по папкам</p>}
        <div className="nav-sep" />
        <NavItem icon={<ShieldCheck size={16} />} label="Проверка паролей" count={issues} active={tab === "health"} onClick={() => useStore.setState({ tab: "health" })} />
        <NavItem icon={<Sparkles size={16} />} label="Генератор" active={tab === "generator"} onClick={() => useStore.setState({ tab: "generator" })} />
        <NavItem icon={<Trash2 size={16} />} label="Корзина" count={counts.trash} active={isOn({ kind: "trash" })} onClick={() => go({ kind: "trash" })} />
      </nav>
      <div className="sidebar-foot">
        <button
          className={`sync-pill is-${sync.status}`}
          onClick={() => (sync.status === "off" ? useStore.setState({ tab: "settings" }) : void syncNow())}
          title={sync.message ?? undefined}
        >
          {sync.status === "off" ? <CloudOff size={15} /> : <Cloud size={15} />}
          <span>{sync.status === "off" ? "Синхронизация выкл." : sync.status === "running" ? "Синхронизация…" : sync.status === "error" ? "Ошибка синхронизации" : `Синхронизировано ${ago(lastSync)}`}</span>
        </button>
        <div className="sidebar-foot-row">
          <NavItem icon={<SettingsIcon size={16} />} label="Настройки" active={tab === "settings"} onClick={() => useStore.setState({ tab: "settings" })} />
          <IconButton label="Заблокировать (Ctrl+L)" onClick={() => void lock()}>
            <Lock size={16} />
          </IconButton>
        </div>
      </div>
    </aside>
  );
}

function ListPane({ onNew }: { onNew: () => void }) {
  const entries = useVisibleEntries();
  const filter = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const sort = useStore((s) => s.sort);
  const selectedId = useStore((s) => s.selectedId);
  const folders = useStore((s) => s.session!.doc.folders);
  const title = filterTitle(filter, (id) => folders.find((f) => f.id === id)?.name ?? "Папка");

  const open = (id: string) => void confirmDiscard().then((ok) => ok && selectEntry(id));

  useHotkeys({
    ArrowDown: (e) => {
      if (isTypingTarget(e.target) || document.querySelector(".sheet, .ctx-menu")) return;
      e.preventDefault();
      const i = entries.findIndex((x) => x.id === selectedId);
      const next = entries[Math.min(entries.length - 1, i + 1)];
      if (next) open(next.id);
    },
    ArrowUp: (e) => {
      if (isTypingTarget(e.target) || document.querySelector(".sheet, .ctx-menu")) return;
      e.preventDefault();
      const i = entries.findIndex((x) => x.id === selectedId);
      const prev = entries[Math.max(0, i - 1)];
      if (prev) open(prev.id);
    },
    Delete: (e) => {
      if (isTypingTarget(e.target) || document.querySelector(".sheet")) return;
      const sel = entries.find((x) => x.id === selectedId);
      if (sel && !sel.deletedAt && !useStore.getState().editing) trash(sel);
    },
    "mod+shift+c": (e) => {
      const sel = entries.find((x) => x.id === selectedId);
      if (sel?.password && !isTypingTarget(e.target)) (e.preventDefault(), void copySecret(sel, sel.password, "Пароль"));
    },
    "mod+b": (e) => {
      const sel = entries.find((x) => x.id === selectedId);
      if (sel?.username && !isTypingTarget(e.target)) (e.preventDefault(), void copySecret(sel, sel.username, "Логин"));
    },
    Enter: (e) => {
      if (isTypingTarget(e.target) || document.querySelector(".sheet, .ctx-menu")) return;
      const sel = entries.find((x) => x.id === selectedId);
      if (sel && !sel.deletedAt && !useStore.getState().editing) startEdit(sel);
    },
  });

  return (
    <section className="listpane" aria-label={title}>
      <header className="listpane-head">
        <div>
          <h1>{query ? "Результаты поиска" : title}</h1>
          <span className="listpane-count">{entries.length}</span>
        </div>
        {filter.kind === "trash" ? (
          entries.length > 0 && (
            <Button
              tone="ghost"
              onClick={async () => {
                const ok = await ask({ title: "Очистить корзину?", body: "Записи удалятся навсегда на всех устройствах.", confirm: "Очистить", danger: true });
                if (ok !== null) mutate(emptyTrash);
              }}
            >
              Очистить
            </Button>
          )
        ) : (
          <select className="sort-select" aria-label="Сортировка" value={sort} onChange={(e) => useStore.setState({ sort: e.target.value as SortMode })}>
            <option value="updated">Недавние</option>
            <option value="used">Частые</option>
            <option value="title">По алфавиту</option>
            <option value="created">Новые</option>
          </select>
        )}
      </header>
      {entries.length ? (
        <EntryList
          entries={entries}
          selectedId={selectedId}
          trash={filter.kind === "trash"}
          draggable
          onOpen={(e) => open(e.id)}
          onContext={(e, x, y) => {
            selectEntry(e.id);
            openMenu(x, y, entryActions(e));
          }}
        />
      ) : (
        <div className="listpane-empty">
          {query ? (
            <Empty icon={<Search size={24} />} title="Ничего не нашлось">
              Поиск идёт по названию, сайту, логину, заметкам и меткам.
            </Empty>
          ) : filter.kind === "trash" ? (
            <Empty icon={<Trash2 size={24} />} title="Корзина пуста" />
          ) : (
            <Empty icon={<KeyRound size={24} />} title="Здесь пока пусто" action={<Button onClick={onNew} icon={<Plus size={15} />}>Добавить запись</Button>} />
          )}
        </div>
      )}
    </section>
  );
}

function MainPane({ onNew }: { onNew: () => void }) {
  const editing = useStore((s) => s.editing);
  const selected = useStore((s) => s.session!.doc.entries.find((e) => e.id === s.selectedId) ?? null);
  if (editing) return <EntryEditor key={editing.id} />;
  if (selected) return <EntryView key={selected.id} entry={selected} />;
  return (
    <div className="main-empty">
      <Empty icon={<KeyRound size={26} />} title="Выберите запись">
        <span className="shortcuts">
          <span>
            <Kbd>Ctrl N</Kbd> новая запись
          </span>
          <span>
            <Kbd>Ctrl K</Kbd> быстрый поиск
          </span>
          <span>
            <Kbd>↑ ↓</Kbd> переход по списку
          </span>
          <span>
            <Kbd>Ctrl Shift C</Kbd> скопировать пароль
          </span>
          <span>
            <Kbd>Ctrl L</Kbd> заблокировать
          </span>
        </span>
      </Empty>
      <Button tone="ghost" onClick={onNew} icon={<Plus size={15} />}>
        Новая запись
      </Button>
    </div>
  );
}
