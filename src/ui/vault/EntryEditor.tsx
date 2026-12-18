import { settingsCopy as labels } from "../../content/settings";
import { reviewedCopy } from "../../content/reviewedCopy";
import { NO_FOLDERS } from "../shared";
import { Folder, ImagePlus, Inbox, Sparkles, Star, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { cancelEdit, commitDoc, errorText, updateLocal, useStore } from "../../app/store";
import { faviconHost, hostOf, loadFavicon, openableUrl } from "../../core/icon";
import { entrySchema } from "../../core/schema";
import type { Entry } from "../../core/types";
import { preserveDraft } from "../../core/features";
import { folderCaption } from "../../core/folders";
import { saveEntry } from "../../core/vault";
import { deviceId, platform } from "../../platform";
import { ask } from "../dialogs";
import { Generator } from "../Generator";
import { useHotkeys, useIsMobile } from "../hooks";
import { Button, EntryIcon, IconButton, SecretField, Segmented, StrengthMeter, TextField } from "../primitives";
import { Sheet } from "../Sheet";
import { CodeEditor } from "./BackupCodes";
import { pickFolder } from "./FolderPicker";

async function toIcon(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp", "image/x-icon", "image/vnd.microsoft.icon"].includes(file.type) || file.size > 5_000_000) throw new Error("Нужна картинка до 5 МБ");
  const bitmap = await createImageBitmap(file);
  try {
    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d")!;
    const scale = Math.max(size / bitmap.width, size / bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    ctx.drawImage(bitmap, (size - w) / 2, (size - h) / 2, w, h);
    return canvas.toDataURL("image/png");
  } finally { bitmap.close(); }
}

export function isDirty(original: Entry | undefined, draft: Entry): boolean {
  if (!original) return Boolean(draft.title || draft.username || draft.password || draft.url || draft.notes || draft.tags.length || draft.icon || draft.backupCodes?.length || draft.type !== "login");
  const keys: (keyof Entry)[] = ["type", "title", "url", "username", "password", "notes", "folderId", "favorite", "icon"];
  return keys.some((k) => original[k] !== draft[k]) || JSON.stringify(original.tags) !== JSON.stringify(draft.tags) || JSON.stringify(original.backupCodes) !== JSON.stringify(draft.backupCodes);
}

export function hasDirtyEntry() {
  const st = useStore.getState();
  const draft = st.editing;
  if (!draft) return false;
  const original = st.editingInitial?.entry.id === draft.id ? st.editingInitial.entry : st.session?.doc.entries.find((e) => e.id === draft.id);
  return isDirty(original, draft);
}

export async function confirmDiscard(): Promise<boolean> {
  if (document.querySelector('.editor[aria-busy="true"]')) return false;
  if (!hasDirtyEntry()) return true;
  return (await ask({ title: "Не сохранять изменения?", confirm: "Не сохранять", cancel: "Продолжить", danger: true })) !== null;
}

/** Shared read-before-leave policy for navigation, command palette, entry context menus and drops. */
export async function navigate(run: () => void) {
  const state = useStore.getState();
  const draft = state.editing;
  if (!state.session) return;
  if (draft && !(await confirmDiscard())) return;
  if (useStore.getState().session?.key !== state.session.key || useStore.getState().editing !== draft) return;
  if (draft) cancelEdit();
  run();
}

type DraftIssue = { field: string; message: string };

function checkEntry(entry: Entry): DraftIssue | null {
  const result = entrySchema.safeParse(entry);
  if (result.success) return null;
  const issue = result.error.issues[0];
  const name = String(issue?.path[0] ?? "");
  const field = ["title", "tags", "notes"].includes(name) ||
    (entry.type === "login" && ["url", "username", "password"].includes(name)) ? name : "form";
  if (name === "tags") return { field, message: "До 100 меток длиной до 100 символов. Данные не обрезаны" };
  if (field !== "form" && issue?.code === "too_big") {
    return { field, message: "Допустимо до " + issue.maximum + " символов. Данные не обрезаны" };
  }
  return { field, message: "Проверьте формат данных. Запись не изменена" };
}

export function EntryEditor() {
  const draft = useStore((s) => s.editing);
  const folders = useStore((s) => s.session?.doc.folders ?? NO_FOLDERS);
  const exists = useStore((s) => !!s.editingInitial?.persisted);
  const path = useMemo(() => folderCaption(folders, draft?.folderId), [folders, draft?.folderId]);
  const mobile = useIsMobile();
  const [genOpen, setGenOpen] = useState(false);
  const [error, setError] = useState<DraftIssue | null>(null);
  const errorFor = (field: string) => error?.field === field ? error.message : undefined;
  const formRef = useRef<HTMLFormElement>(null);
  const [tagText, setTagText] = useState(draft?.tags.join(", ") ?? "");
  const fileRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  const autoIcons = useStore((s) => !!s.session?.local.security.autoIcons);
  const [busy, setBusy] = useState(false);
  const [iconBusy, setIconBusy] = useState(false);
  const [skip, setSkip] = useState(false);
  const manual = useRef(false);
  const storedHost = useStore((s) => s.editingInitial?.persisted ? faviconHost(s.editingInitial.entry.url) : null);
  const [preview, setPreview] = useState<{ host:string; id:string } | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const iconTask = useRef<{ host: string; promise: Promise<string | null> } | null>(null);
  const iconHost = draft?.type === "login" ? faviconHost(draft.url) : null;

  useEffect(() => {
    if (!exists) titleRef.current?.focus();
  }, [exists]);

  useEffect(() => {
    if (!busy && error) formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], .editor-warning')?.focus();
  }, [error, busy]);

  const set = (patch: Partial<Entry>) => {
    if (error && (Object.hasOwn(patch, error.field) || patch.type)) setError(null);
    useStore.setState((s) => (s.editing && s.editing.id === draft?.id && !busy ? { editing: { ...s.editing, ...patch } } : {}));
  };
  const requestIcon = (host: string) => {
    if (iconTask.current?.host === host) return iconTask.current.promise;
    const promise = loadFavicon(host, platform().fetchIcon);
    iconTask.current = { host, promise };
    return promise;
  };
  // A partial hostname (e.g. a pause at ".co" before typing ".com") can
  // resolve to a different site. Only request a user-completed host. Opening
  // an old or imported record and editing its note is not a network action.
  const previewApproved = !!preview && preview.id === draft?.id && preview.host === iconHost;
  useEffect(() => {
    const id = draft?.id;
    if (!previewApproved || !iconHost || !id || draft?.icon || skip || manual.current || busy) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      setIconBusy(true);
      const icon = await requestIcon(iconHost);
      if (!cancelled && !manual.current) {
        setUnavailable(!icon);
        if (icon) useStore.setState((s) => s.editing?.id === id && faviconHost(s.editing.url) === iconHost && !s.editing.icon
          ? { editing: { ...s.editing, icon } } : {});
        setIconBusy(false);
      }
    }, 240);
    return () => { cancelled = true; clearTimeout(timer); setIconBusy(false); };
  }, [autoIcons, preview, previewApproved, iconHost, draft?.id, draft?.icon, skip, busy]);

  const save = async (copy = false) => {
    const { editing: d, editingInitial: initial } = useStore.getState();
    if (!d || !initial || initial.entry.id !== d.id || busy || document.querySelector(".sheet")) return;
    if (!d.title.trim() && !(d.type === "note" ? d.notes.trim() : d.url.trim() || d.username.trim()) && !initial.persisted) {
      setError({ field: "title", message: d.type === "note" ? "Добавьте название или текст заметки" : "Добавьте название, сайт или логин" });
      return;
    }
    const changedUrl = d.type === "login" && d.url.trim() && (!initial.persisted || d.url !== initial.entry.url);
    const url = changedUrl ? openableUrl(d.url) : d.url;
    if (url === null) {
      setError({ field: "url", message: "Проверьте адрес. Например: microsoft.com" });
      return;
    }
    const issue = checkEntry({ ...d, url });
    if (issue) return setError(issue);
    if (copy) {
      if (!initial.persisted || error?.field !== "version") return;
      const confirm = await ask({
        title: "Создать отдельную запись?", confirm: "Создать копию",
        body: "Исходная запись останется без изменений. Копия получит новый идентификатор. Использованные коды не восстановятся. Если папка удалена, запись появится в «Без папки».",
      });
      const after = useStore.getState();
      if (confirm === null || !after.session || after.editing !== d || after.editingInitial !== initial) return;
    }
    let changed = false;
    let savedId = d.id;
    setBusy(true);
    setError(null);
    try {
      let icon = d.icon;
      if (iconHost && ((autoIcons && iconHost !== storedHost) || previewApproved) && !skip && !manual.current && !icon) {
        // Saving credentials stays responsive even if DNS is stalled.
        const job = requestIcon(iconHost);
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          icon = await Promise.race([job, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1800); })]);
        } finally { clearTimeout(timer); }
      }
      const state = useStore.getState();
      if (!state.session || state.editing !== d || state.editingInitial !== initial) return;
      await commitDoc((doc) => {
        // A stale draft must not revive a removed record or undo another committed write.
        const current = doc.entries.find((entry) => entry.id === d.id);
        const stale = (initial.persisted ? JSON.stringify(initial.entry) : undefined) !== JSON.stringify(current) ||
          doc.tombstones.some((row) => row.kind === "entry" && row.id === d.id);
        if (copy) {
          if (!stale) throw new Error("Запись снова совпадает. Проверьте данные и сохраните обычным способом");
          const next = preserveDraft(doc, initial.entry, { ...d, url, icon }, deviceId());
          savedId = next.entries[0]!.id;
          return next;
        }
        if (stale) {
          changed = initial.persisted;
          throw new Error("Запись изменилась или удалена. Черновик не перезаписал новую версию.");
        }
        if (d.folderId && (!initial.persisted || initial.entry.folderId !== d.folderId) && !doc.folders.some(f => f.id === d.folderId)) {
          throw new Error("Папка удалена. Выберите другую или «Без папки»");
        }
        return saveEntry(doc, { ...d, url, icon }, deviceId());
      });
      if (useStore.getState().editingInitial === initial && useStore.getState().session) {
        useStore.setState((s) => ({ selectedId: savedId, editing: null, editingInitial: null, mobileStack: s.mobileStack.length ? ["entry"] : [] }));
      }
    } catch (err) {
      setError({ field: changed ? "version" : "form", message: errorText(err) });
    } finally { setBusy(false); }
  };

  const cancel = async () => {
    if (!busy && await confirmDiscard()) {
      cancelEdit();
      if (!exists) useStore.setState({ selectedId: null, mobileStack: [] });
    }
  };

  useHotkeys({ "mod+s": (e) => (e.preventDefault(), save()), Escape: () => !document.querySelector(".sheet") && void cancel() }, !mobile);

  if (!draft) return null;
  const isLogin = draft.type === "login";

  return (
    <form ref={formRef} noValidate aria-busy={busy} inert={busy}
      className={`editor${mobile ? " is-mobile" : ""}`}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      {mobile ? (
        <header className="appbar">
          <button type="button" className="appbar-text" onClick={() => void cancel()}>
            Отмена
          </button>
          <h1>{exists ? "Изменить" : "Новая запись"}</h1>
          <button type="submit" className="appbar-text is-primary">
            Готово
          </button>
        </header>
      ) : (
        <header className="editor-head">
          <h2>{exists ? "Изменить запись" : "Новая запись"}</h2>
          <div className="editor-head-actions">
            <Button type="button" tone="ghost" onClick={() => void cancel()}>
              Отмена
            </Button>
            <Button type="submit" tone="primary">
              Сохранить
            </Button>
          </div>
        </header>
      )}

      <div className="editor-body">
        {(error?.field === "form" || error?.field === "version") && <div className="editor-warning field-error" role="alert" tabIndex={-1}>
          <p>{error.message}</p>
          {error.field === "version" && <Button disabled={busy} onClick={() => void save(true)}>Сохранить черновик отдельно</Button>}
        </div>}
        <div className="editor-identity">
          <button type="button" className="icon-picker" onClick={() => fileRef.current?.click()} aria-label="Выбрать иконку">
            <EntryIcon title={draft.title || hostOf(draft.url)} url={draft.url} icon={draft.icon} size={56} />
            <span className="icon-picker-badge">
              <ImagePlus size={13} />
            </span>
          </button>
          {draft.icon && (
            <IconButton type="button" label="Убрать иконку" onClick={() => { manual.current = false; setSkip(true); set({ icon: null }); }}>
              <X size={16} />
            </IconButton>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/x-icon"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try {
                setBusy(true);
                const icon = await toIcon(f);
                if (!formRef.current) return;
                manual.current = true; setSkip(true); set({ icon }); setError(null);
              } catch {
                setError({ field: "form", message: "Выберите корректное изображение PNG, JPEG, WebP или ICO до 5 МБ" });
              } finally { setBusy(false); }
            }}
          />
          <Segmented
            label="Тип записи"
            value={draft.type}
            onChange={(type) => set({ type })}
            options={[
              { value: "login", label: "Вход" },
              { value: "note", label: "Заметка" },
            ]}
          />
        </div>

        <TextField ref={titleRef} label="Название" placeholder={hostOf(draft.url) || "Например, Госуслуги"} value={draft.title} onChange={(e) => set({ title: e.target.value })} error={errorFor("title")} enterKeyHint="next" />
        {isLogin && (
          <>
            <TextField label="Сайт" error={errorFor("url")} type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="example.com" value={draft.url}
            onFocus={() => setPreview(null)}
            onBlur={({relatedTarget: next}) => {
              if (autoIcons && iconHost && iconHost !== storedHost && !draft.icon && !skip &&
                  next instanceof Element && next.matches("input,textarea,select") && formRef.current?.contains(next))
                setPreview({ host:iconHost, id:draft.id });
            }} onChange={(e) => {
              setPreview(null);
              setUnavailable(false);
              const value = e.target.value;
              const changed = faviconHost(value) !== iconHost;
              if (changed && !manual.current) setSkip(false);
              set({ url: value, ...(changed && !manual.current ? { icon: null } : {}) });
            }} hint={iconBusy ? labels.iconBusy : undefined} enterKeyHint="next" />
            {!!platform().fetchIcon && autoIcons && iconHost && !draft.icon && !iconBusy && !busy &&
              (unavailable || skip || (storedHost === iconHost && !previewApproved)) &&
              <button type="button" className="link-btn icon-opt-in" onClick={() => {
                iconTask.current = null;
                setUnavailable(false);
                setSkip(false);
                setPreview({ host:iconHost, id:draft.id });
              }}>{unavailable ? "Повторить загрузку иконки" : "Получить иконку"}</button>}
            {unavailable && !draft.icon && <p className="fine-print" role="status">{labels.missing}</p>}
            {!!platform().fetchIcon && !autoIcons && iconHost && !draft.icon && !iconBusy &&
              <button type="button" className="link-btn icon-opt-in" disabled={busy} onClick={() => {
                iconTask.current = null;
                setUnavailable(false);
                setSkip(false);
                setPreview({host:iconHost, id:draft.id});
              }}>{labels.fetch} · {iconHost}</button>}
            {!!platform().fetchIcon && !autoIcons && !!iconHost && !draft.icon &&
              <button type="button" className="link-btn icon-opt-in" onClick={async () => {
                const ok = await ask({ title: "Загружать иконки сайтов?", body: reviewedCopy.siteIconPrivacy, confirm: "Включить" });
                if (ok === null || !formRef.current) return;
                try {
                  updateLocal((local) => ({ ...local, security: { ...local.security, autoIcons: true } }));
                  setPreview({ host:iconHost, id:draft.id });
                }
                catch (error) { setError({ field: "form", message: errorText(error) }); }
              }}>Включить автоматические иконки</button>}
            <TextField label="Логин" error={errorFor("username")} autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={draft.username} onChange={(e) => set({ username: e.target.value })} enterKeyHint="next" />
            <SecretField
              label="Пароль"
              error={errorFor("password")}
              autoComplete="new-password"
              value={draft.password}
              onChange={(e) => set({ password: e.target.value })}
              extra={
                <IconButton type="button" label="Сгенерировать пароль" active={genOpen} onClick={() => setGenOpen((v) => !v)}>
                  <Sparkles size={17} />
                </IconButton>
              }
            />
            <StrengthMeter password={draft.password} />
            {genOpen && !mobile && (
              <div className="gen-popover">
                <Generator website={draft.url}
                  compact
                  onUse={(v) => {
                    set({ password: v });
                    setGenOpen(false);
                  }}
                />
              </div>
            )}
          </>
        )}

        {isLogin && <CodeEditor codes={draft.backupCodes} set={(backupCodes) => set({ backupCodes })} />}
        <div className="field">
          <label htmlFor="notes">Заметка</label>
          <textarea id="notes" aria-invalid={!!errorFor("notes") || undefined} aria-describedby={errorFor("notes") ? "notes-error" : undefined} spellCheck={false} autoCapitalize="off" autoCorrect="off" rows={isLogin ? 3 : 10} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} placeholder={isLogin ? "Дополнительные сведения…" : "Текст заметки"} />
          {errorFor("notes") && <div className="field-error" role="alert" id="notes-error">{errorFor("notes")}</div>}
        </div>

        <div className="editor-row">
          <button
            type="button"
            className="chip-btn"
            onClick={async () => {
              const f = await pickFolder(draft.folderId);
              if (f !== undefined) set({ folderId: f });
            }}
          >
            {draft.folderId ? <Folder size={16} /> : <Inbox size={16} />}
            <span className="folder-caption" title={path || undefined}><bdi>{path || "Без папки"}</bdi></span>
          </button>
          <button type="button" className={`chip-btn${draft.favorite ? " is-on" : ""}`} aria-pressed={draft.favorite} onClick={() => set({ favorite: !draft.favorite })}>
            <Star size={16} fill={draft.favorite ? "currentColor" : "none"} /> Избранное
          </button>
        </div>
        <TextField label="Метки через запятую" error={errorFor("tags")} value={tagText} onChange={(e) => { const value = e.target.value; setTagText(value); set({ tags: value.split(",").map((t) => t.trim()).filter(Boolean) }); }} placeholder="работа, банк" />
      </div>

      {mobile && genOpen && (
        <Sheet open={genOpen} onClose={() => setGenOpen(false)} title="Генератор">
          <Generator website={draft.url}
            onUse={(v) => {
              set({ password: v });
              setGenOpen(false);
            }}
          />
        </Sheet>
      )}
    </form>
  );
}
