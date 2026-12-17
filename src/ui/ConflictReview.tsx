import { reviewedCopy } from "../content/reviewedCopy";
import { useEffect, useRef, useState } from "react";
import { useTransientSelection } from "./hooks";
import { ChevronLeft, ChevronRight, Eye, EyeOff } from "lucide-react";
import { fieldNames, type Conflict, type ConflictField, type Resolution } from "../app/conflicts";
import { dismissConflicts, resolveSync, useStore } from "../app/store";
import type { Entry } from "../core/types";
import { Sheet } from "./Sheet";
import { Button, IconButton, SecretField, Switch } from "./primitives";

const protect = (field: ConflictField) => ["password", "notes", "username", "url"].includes(field);
function renderValue(entry: Entry, field: ConflictField, reveal: boolean, folder?: string) {
  const value = entry[field];
  if (protect(field) && !reveal && value) return "••••••••";
  if (field === "icon") return entry.icon ? <img alt="Значок сайта" width="26" height="26" src={entry.icon} /> : "Без иконки";
  if (field === "tags") return entry.tags.join(", ") || "Без меток";
  if (field === "favorite") return value ? "Да" : "Нет";
  if (field === "type") return value === "note" ? "Заметка" : "Аккаунт";
  if (field === "deletedAt") return value ? "В корзине" : "Активна";
  if (field === "folderId") return value ? folder || "Папка недоступна" : "Без папки";
  return String(value ?? "") || "Пусто";
}

const done = (row: Conflict, choice: Resolution | undefined) =>
  !!choice && (choice.keepBoth || row.fields.every((field) => !!choice.take[field]));

export function ConflictReview() {
  const pending = useStore(s => s.conflicts);
  const sync = useStore((s) => s.sync);
  const [choices, setChoices] = useState<Map<string, Resolution>>(new Map());
  const [page, setPage] = useState(0);
  const [revealed, setRevealed] = useTransientSelection<ConflictField>(sync.status === "running");
  const [password, setPassword] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const busy = sync.status === "running";

  useEffect(() => {
    const pane = heading.current?.closest(".sheet-body");
    if (pane) pane.scrollTop = 0;
    heading.current?.focus({ preventScroll: true });
  }, [page]);

  const row = pending?.items[page];
  if (!pending || !row) return null;
  const count = pending.items.length;
  const choice: Resolution = choices.get(row.id) ?? { id: row.id, take: {} };
  const unresolved = pending.items.findIndex((item) => !done(item, choices.get(item.id)));
  const complete = unresolved === -1;
  const ready = complete && (!pending.requiresPassword || !!password);
  const update = (item: Resolution) => {
    if (busy) return;
    if (item.keepBoth) setRevealed(null);
    if (!done(row, item)) setPassword("");
    setChoices((items) => new Map(items).set(item.id, item));
  };
  const go = (index: number) => {
    if (busy || index < 0 || index >= count) return;
    setRevealed(null);
    setPassword("");
    setPage(index);
  };
  const save = async () => {
    if (!ready || busy) return;
    setRevealed(null);
    setPassword("");
    await resolveSync(Array.from(choices.values()), password || undefined, pending);
  };
  return <Sheet open busy={busy} title="Сравните изменения" size="large" onClose={() => dismissConflicts(pending)}
    footer={<div className="conflict-footer">
      {count > 1 && <nav className="reader-pages" aria-label="Спорные записи">
        <IconButton label="Предыдущая запись" disabled={busy || !page} onClick={() => go(page - 1)}><ChevronLeft size={18} /></IconButton>
        <span className="meta-label" role="status">Запись {page + 1} из {count}</span>
        <IconButton label="Следующая запись" disabled={busy || page + 1 >= count} onClick={() => go(page + 1)}><ChevronRight size={18} /></IconButton>
      </nav>}
      <div className="reader-actions">
        <Button tone="ghost" disabled={busy} onClick={() => dismissConflicts(pending)}>Решить позже</Button>
        <Button tone="primary" disabled={!ready} busy={busy} onClick={() => void save()}>Применить выбор</Button>
      </div>
    </div>}>
    <div className="reader" aria-busy={busy}>
      <p className="dialog-body">Выберите версию для каждого спорного поля. Остальные изменения объединятся автоматически.</p>
      <section className="conflict-block" key={row.id}>
        <h3 ref={heading} tabIndex={-1}>{row.local.title || row.remote.title || "Без названия"}</h3>
        <Switch checked={!!choice.keepBoth} disabled={busy} label="Сохранить обе версии" description="Версия с устройства сохранится как отдельная запись"
          onChange={(checked) => update({ ...choice, keepBoth: checked })} />
        {!choice.keepBoth && row.fields.map((field) => {
          const shown = !busy && revealed === field;
          return <fieldset className="conflict-field" disabled={busy} key={field}>
            <legend>{fieldNames[field]}</legend>
            {protect(field) && <Button type="button" tone="ghost" aria-pressed={shown} icon={shown ? <EyeOff size={15}/> : <Eye size={15}/>}
              onClick={() => setRevealed(shown ? null : field)}>
              {shown ? "Скрыть" : "Показать значения"}
            </Button>}
            <div className="conflict-pair">
              {(["local", "remote"] as const).map((side) => <label key={side} className="compare-option" data-active={choice.take[field] === side}>
                <span><input type="radio" name={"conflict-" + field} checked={choice.take[field] === side} onChange={() => update({ ...choice, take: { ...choice.take, [field]: side } })} />
                  {side === "local" ? "Устройство" : "Сервер"}</span>
                <b dir="auto">{renderValue(row[side], field, shown, row.folders?.[side])}</b>
                <small>{new Date(row[side].updatedAt).toLocaleString("ru")}</small>
              </label>)}
            </div>
          </fieldset>;
        })}
      </section>
      {unresolved !== -1 && done(row, choice) &&
        <Button disabled={busy} onClick={() => go(unresolved)}>К нерешённой записи №{unresolved + 1}</Button>}
      {complete && pending.requiresPassword &&
        <SecretField disabled={busy} label={reviewedCopy.repeatVaultCopyPassword} autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />}
      {sync.status === "error" && sync.message !== "Есть параллельные изменения" && <p role="alert" className="field-error">{sync.message}</p>}
    </div>
  </Sheet>;
}
