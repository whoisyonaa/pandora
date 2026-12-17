import { reviewedCopy } from "../content/reviewedCopy";
import { CollectionControl, useFilterFeedback } from "./Collections";
import { CollectionShelf } from "./CollectionShelf";
import { ChevronRight, Cloud, CloudOff, Folder, FolderPlus, Inbox, KeyRound, Lock, Plus, Search, Settings as SettingsIcon, ShieldCheck, Sparkles, Star, Trash2 } from "lucide-react";
import { useCallback, useMemo, useRef, useState, type DragEvent, type ReactNode } from "react";
import { commitDoc, copySecret, lock, selectEntry, startEdit, syncNow, useStore } from "../app/store";
import type { EntryFilter, Folder as FolderT, SortMode } from "../core/types";
import { folderCaption, folderRows, folderSummary } from "../core/folders";
import { PAGE, Pages } from "./Pages";
import { deleteFolder, renameFolder } from "../core/vault";
import { deviceId } from "../platform";
import { CommandPalette } from "./CommandPalette";
import { openMenu } from "./ContextMenu";
import { ask } from "./dialogs";
import { Generator } from "./Generator";
import { Health } from "./Health";
import { ago, isTypingTarget, useHotkeys } from "./hooks";
import { Button, Empty, IconButton, Kbd } from "./primitives";
import { Settings } from "./Settings";
import { filterTitle, firstVisibleEntry, newEntry, useIssueCount, useVisibleEntries } from "./shared";
import { clearTrash, entryActions, moveTo as relocate, trash } from "./vault/actions";
import { navigate, EntryEditor } from "./vault/EntryEditor";
import { EntryList } from "./vault/EntryList";
import { EntryView } from "./vault/EntryView";
import { newFolder } from "./vault/FolderPicker";

const sameFilter = (a: EntryFilter, b: EntryFilter) => a.kind === b.kind && (a.kind !== "smart" || (b.kind === "smart" && a.id === b.id)) && (a.kind !== "folder" || (b.kind === "folder" && a.folderId === b.folderId));

export function Desktop() {
  const tab = useStore((s) => s.tab);
  const [palette, setPalette] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const create = useCallback(() => void navigate(() => newEntry(false)), []);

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
            aria-label="Поиск по хранилищу"
            placeholder="Поиск"
            value={useStore((s) => s.query)}
            onChange={(e) => useStore.setState({ query: e.target.value, tab: "vault" })}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                useStore.setState({ query: "" });
              }
              if (e.key === "ArrowDown" || e.key === "Enter") {
                e.preventDefault();
                const first = firstVisibleEntry();
                if (!first) return;
                void navigate(() => {
                  selectEntry(first.id);
                  document.querySelector<HTMLElement>(".entry-list")?.focus({ preventScroll: true });
                });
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

function NavItem({ icon, label, count, active, onClick, onDrop, onContext }: { icon: ReactNode; label: string; count?: number; active: boolean; onClick: () => void; onDrop?: (entryId: string) => void; onContext?: (x: number, y: number) => void }) {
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
      {icon}
      <span className="nav-label" title={label}>{label}</span>
      {count !== undefined && count > 0 && <span className="nav-count">{count}</span>}
    </button>
  );
}

function Sidebar({ onNew }: { onNew: () => void }) {
  const doc = useStore((s) => s.session!.doc);
  const filter = useStore((s) => s.filter);
  const tab = useStore((s) => s.tab);
  const sync = useStore((s) => s.sync);
  const pending = useStore((s) => !!s.session?.local.webdav?.pendingChanges);
  const waiting = pending && sync.status !== "error" && sync.status !== "running";
  const lastSync = useStore((s) => s.sync.checkedAt ?? s.session!.local.webdav?.lastSyncAt ?? null);
  const issues = useIssueCount();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const counts = useMemo(() => folderSummary(doc.folders, doc.entries), [doc.folders, doc.entries]);

  const go = (f: EntryFilter) => void navigate(() => useStore.setState({ tab: "vault", filter: f, selectedId: null, query: "" }));
  const isOn = (f: EntryFilter) => tab === "vault" && sameFilter(filter, f);
  const moveTo = (folderId: string | null) => (entryId: string) => void navigate(() => void relocate(entryId, folderId));

  const folderMenu = (f: FolderT, caption: string, x: number, y: number) =>
    openMenu(x, y, [
      { id: "sub", label: "Вложенная папка", icon: <FolderPlus size={16} />, run: () => void newFolder(f.id) },
      {
        id: "rename",
        label: "Переименовать",
        icon: <Folder size={16} />,
        run: async () => {
          await ask({
            title: "Переименовать папку", confirm: "Сохранить",
            input: { label: "Название", initial: f.name, validate: (v) => (!v.trim() ? "Введите название" : v.trim().length > 200 ? "Не больше 200 символов" : null) },
            run: (name) => commitDoc((doc) => {
              const current = doc.folders.find((item) => item.id === f.id);
              if (current?.name !== f.name) throw new Error("Папка изменилась. Выберите её ещё раз");
              return renameFolder(doc, f.id, name, deviceId());
            }),
          });
        },
      },
      {
        id: "delete",
        label: "Удалить папку",
        icon: <Trash2 size={16} />,
        danger: true,
        run: async () => {
          const source = useStore.getState().session?.doc;
          const ok = await ask({
            title: "Удалить «" + caption + "»?", body: "Записи из папки и вложенных папок останутся и переместятся в «Без папки».", confirm: "Удалить папку", danger: true,
            run: () => commitDoc((doc) => {
              if (doc !== source) throw new Error("Список изменился. Проверьте папку ещё раз");
              return deleteFolder(doc, f.id, deviceId());
            }),
          });
          if (ok === null) return;
          if (filter.kind === "folder") go({ kind: "all" });
        },
      },
    ]);

  const [folderQuery, setFolderQuery] = useState("");
  const [requested, setPage] = useState(0);
  const tree = useMemo(() => {
    const q = folderQuery.trim().toLowerCase();
    const rows = folderRows(doc.folders, q ? undefined : collapsed);
    return q ? rows.filter(({label}) => label.toLowerCase().includes(q)) : rows;
  }, [doc.folders, collapsed, folderQuery]);
  const page = Math.max(0, Math.min(requested, Math.ceil(tree.length / PAGE) - 1));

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
          <span>Подборки</span>
          <CollectionControl />
        </div>
        <CollectionShelf />
        <div className="nav-heading">
          <span>Папки</span>
          <IconButton label="Новая папка" onClick={() => void newFolder()}>
            <FolderPlus size={15} />
          </IconButton>
        </div>
        {(doc.folders.length > PAGE || folderQuery) && <div className="nav-filter">
          <input type="search" aria-label="Поиск по папкам" placeholder="Найти папку" value={folderQuery}
            onChange={(e) => { setFolderQuery(e.target.value); setPage(0); }} />
          <Pages count={tree.length} page={page} set={setPage} />
        </div>}
        {!doc.folders.length ? <p className="nav-empty">Перетащите сюда записи, чтобы разложить их по папкам</p> :
          !tree.length ? <p className="nav-empty">Такой папки нет</p> :
          tree.slice(page * PAGE, page * PAGE + PAGE).map(({ folder: f, depth, hasChildren, title, label }) => {
            const closed = collapsed.has(f.id);
            return <div className="nav-branch" key={f.id} style={{ paddingInlineStart: Math.min(4, depth) * 10 }} title={label}>
              {hasChildren && !folderQuery.trim() ? <button
                className={"nav-caret" + (closed ? "" : " is-open")} aria-expanded={!closed}
                aria-label={(closed ? "Развернуть: " : "Свернуть: ") + title}
                onClick={() => setCollapsed((s) => {
                  const next = new Set(s);
                  if (next.has(f.id)) next.delete(f.id); else next.add(f.id);
                  return next;
                })}><ChevronRight size={14}/></button> : <span className="nav-caret" />}
              <NavItem icon={<Folder size={16}/>} label={title} count={counts.byFolder.get(f.id)}
                active={isOn({ kind: "folder", folderId: f.id })} onClick={() => go({ kind: "folder", folderId: f.id })}
                onDrop={moveTo(f.id)} onContext={(x, y) => void navigate(() => folderMenu(f, title, x, y))} />
            </div>;
          })}
        <div className="nav-sep" />
        <NavItem icon={<ShieldCheck size={16} />} label="Проверка паролей" count={issues} active={tab === "health"} onClick={() => void navigate(() => useStore.setState({ tab: "health" }))} />
        <NavItem icon={<Sparkles size={16} />} label="Генератор" active={tab === "generator"} onClick={() => void navigate(() => useStore.setState({ tab: "generator" }))} />
        <NavItem icon={<Trash2 size={16} />} label="Корзина" count={counts.trash} active={isOn({ kind: "trash" })} onClick={() => go({ kind: "trash" })} />
      </nav>
      <div className="sidebar-foot">
        <button
          className={`sync-pill is-${sync.status}`} data-pending={waiting || undefined}
          onClick={() => (sync.status === "off" || sync.status === "error" ? void navigate(() => useStore.setState({ tab: "settings" })) : void syncNow())}
          title={sync.message ?? undefined}
        >
          {sync.status === "off" ? <CloudOff size={15} /> : <Cloud size={15} />}
          <span>{sync.status === "off" ? reviewedCopy.serverSyncOff : sync.status === "running" ? "Синхронизация…" : sync.status === "error" ? "Ошибка синхронизации" : waiting ? "Есть изменения" : lastSync ? `Синхронизировано ${ago(lastSync)}` : "Нет синхронизаций"}</span>
        </button>
        <div className="sidebar-foot-row">
          <NavItem icon={<SettingsIcon size={16} />} label="Настройки" active={tab === "settings"} onClick={() => void navigate(() => useStore.setState({ tab: "settings" }))} />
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
  const feedback = useFilterFeedback();
  const filter = useStore((s) => s.filter);
  const query = useStore((s) => s.query);
  const sort = useStore((s) => s.sort);
  const selectedId = useStore((s) => s.selectedId);
  const folders = useStore((s) => s.session!.doc.folders);
  const smartTitle = useStore((s) => filter.kind === "smart" ? s.session?.doc.collections?.find((c) => !c.deletedAt && c.id === filter.id)?.name : undefined);
  const title = useMemo(() => smartTitle ?? filterTitle(filter, id => folderCaption(folders, id)), [smartTitle, filter, folders]);

  const open = (id: string) => void navigate(() => selectEntry(id));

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
      if (sel && !sel.deletedAt && !useStore.getState().editing) void trash(sel);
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
      if (isTypingTarget(e.target) || (e.target instanceof Element && e.target.closest("button, a, [role=button]"))) return;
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
              onClick={() => void clearTrash()}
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
          scope={JSON.stringify([filter, query, sort])}
          trash={filter.kind === "trash"}
          draggable
          onOpen={(e) => open(e.id)}
          onContext={(e, x, y) => {
            void navigate(() => { selectEntry(e.id); openMenu(x, y, entryActions(e)); });
          }}
        />
      ) : (
        <div className="listpane-empty">
          {feedback.empty ?? (query ? (
            <Empty icon={<Search size={24} />} title="Ничего не нашлось">
              Поиск идёт по названию, сайту, логину, заметкам и меткам.
            </Empty>
          ) : filter.kind === "trash" ? (
            <Empty icon={<Trash2 size={24} />} title="Корзина пуста" />
          ) : (
            <Empty icon={<KeyRound size={24} />} title="Здесь пока пусто" action={<Button onClick={onNew} icon={<Plus size={15} />}>Добавить запись</Button>} />
          ))}
        </div>
      )}
      {feedback.editor}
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
