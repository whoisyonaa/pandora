import { NO_ENTRIES, NO_FOLDERS } from "../shared";
import { Folder, ImagePlus, Inbox, Sparkles, Star, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cancelEdit, mutate, useStore } from "../../app/store";
import { hostOf } from "../../core/icon";
import type { Entry } from "../../core/types";
import { folderPath, saveEntry } from "../../core/vault";
import { deviceId } from "../../platform";
import { ask } from "../dialogs";
import { Generator } from "../Generator";
import { useHotkeys, useIsMobile } from "../hooks";
import { Button, EntryIcon, IconButton, SecretField, Segmented, StrengthMeter, TextField } from "../primitives";
import { Sheet } from "../Sheet";
import { pickFolder } from "./FolderPicker";

async function toIcon(file: File): Promise<string> {
  if (!file.type.startsWith("image/") || file.size > 5_000_000) throw new Error("Нужна картинка до 5 МБ");
  const bitmap = await createImageBitmap(file);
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
}

export function isDirty(original: Entry | undefined, draft: Entry): boolean {
  if (!original) return Boolean(draft.title || draft.username || draft.password || draft.url || draft.notes);
  const keys: (keyof Entry)[] = ["type", "title", "url", "username", "password", "notes", "folderId", "favorite", "icon"];
  return keys.some((k) => original[k] !== draft[k]) || original.tags.join(",") !== draft.tags.join(",");
}

export async function confirmDiscard(): Promise<boolean> {
  const st = useStore.getState();
  const draft = st.editing;
  if (!draft) return true;
  const original = st.session?.doc.entries.find((e) => e.id === draft.id);
  if (!isDirty(original, draft)) return true;
  return (await ask({ title: "Не сохранять изменения?", confirm: "Не сохранять", cancel: "Продолжить", danger: true })) !== null;
}

export function EntryEditor() {
  const draft = useStore((s) => s.editing);
  const folders = useStore((s) => s.session?.doc.folders ?? NO_FOLDERS);
  const exists = useStore((s) => Boolean(draft && s.session?.doc.entries.some((e) => e.id === draft.id)));
  const mobile = useIsMobile();
  const [genOpen, setGenOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tagText, setTagText] = useState(draft?.tags.join(", ") ?? "");
  const fileRef = useRef<HTMLInputElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!exists) titleRef.current?.focus();
  }, [exists]);

  const set = (patch: Partial<Entry>) => useStore.setState((s) => (s.editing ? { editing: { ...s.editing, ...patch } } : {}));

  const save = () => {
    const d = useStore.getState().editing;
    if (!d) return;
    if (!d.title.trim() && !d.url.trim() && !d.username.trim()) {
      setError("Добавьте название, сайт или логин");
      titleRef.current?.focus();
      return;
    }
    const tags = tagText.split(",").map((t) => t.trim()).filter(Boolean);
    mutate((doc) => saveEntry(doc, { ...d, tags }, deviceId()));
    useStore.setState((s) => ({ selectedId: d.id, editing: null, mobileStack: s.mobileStack.length ? ["entry"] : [] }));
  };

  const cancel = async () => {
    if (await confirmDiscard()) {
      cancelEdit();
      if (!exists) useStore.setState({ selectedId: null, mobileStack: [] });
    }
  };

  useHotkeys({ "mod+s": (e) => (e.preventDefault(), save()), Escape: () => !document.querySelector(".sheet") && void cancel() }, !mobile);

  if (!draft) return null;
  const isLogin = draft.type === "login";

  return (
    <form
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
        <div className="editor-identity">
          <button type="button" className="icon-picker" onClick={() => fileRef.current?.click()} aria-label="Выбрать иконку">
            <EntryIcon title={draft.title || hostOf(draft.url)} url={draft.url} icon={draft.icon} size={56} />
            <span className="icon-picker-badge">
              <ImagePlus size={13} />
            </span>
          </button>
          {draft.icon && (
            <IconButton type="button" label="Убрать иконку" onClick={() => set({ icon: null })}>
              <X size={16} />
            </IconButton>
          )}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            hidden
            onChange={async (e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (!f) return;
              try {
                set({ icon: await toIcon(f) });
              } catch (err) {
                setError(err instanceof Error ? err.message : "Не удалось загрузить картинку");
              }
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

        <TextField ref={titleRef} label="Название" placeholder={hostOf(draft.url) || "Например, Госуслуги"} value={draft.title} onChange={(e) => (set({ title: e.target.value }), setError(null))} error={error} enterKeyHint="next" />
        {isLogin && (
          <>
            <TextField label="Сайт" type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="example.com" value={draft.url} onChange={(e) => set({ url: e.target.value })} enterKeyHint="next" />
            <TextField label="Логин" autoCapitalize="off" autoCorrect="off" spellCheck={false} autoComplete="off" value={draft.username} onChange={(e) => set({ username: e.target.value })} enterKeyHint="next" />
            <SecretField
              label="Пароль"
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
                <Generator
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

        <div className="field">
          <label htmlFor="notes">Заметка</label>
          <textarea id="notes" rows={isLogin ? 3 : 10} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} placeholder={isLogin ? "Секретный вопрос, коды восстановления…" : "Текст заметки"} />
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
            {draft.folderId ? folderPath(folders, draft.folderId) : "Без папки"}
          </button>
          <button type="button" className={`chip-btn${draft.favorite ? " is-on" : ""}`} aria-pressed={draft.favorite} onClick={() => set({ favorite: !draft.favorite })}>
            <Star size={16} fill={draft.favorite ? "currentColor" : "none"} /> Избранное
          </button>
        </div>
        <TextField label="Метки через запятую" value={tagText} onChange={(e) => setTagText(e.target.value)} placeholder="работа, банк" />
      </div>

      {mobile && (
        <Sheet open={genOpen} onClose={() => setGenOpen(false)} title="Генератор">
          <Generator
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
