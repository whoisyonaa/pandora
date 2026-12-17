import { ArchiveRestore, CheckCircle2, ChevronRight, Eye, EyeOff, FileUp, History, RefreshCw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { boot, commitDoc, detectImport, errorText, lock, nextFrame, previewArchive, restoreArchive, toast, useStore, type ImportKind } from "../app/store";
import type { BackupInfo } from "../app/persistence";
import { applyCsv, CSV_LABELS, previewCsv, previewCsvInSlices, selectedCsv, type CsvProgress, type Columns, type CsvColumn, type CsvDelimiter, type CsvPreview } from "../core/csv";
import { readImportFile } from "../core/readImportFile";
import { MAX_VAULT_BYTES } from "../core/crypto";
import { compareArchive, restoreCopies } from "../core/features";
import { importLegacyText } from "../core/legacy";
import { folderRecovery } from "../core/folderRecovery";
import type { Entry, VaultDoc } from "../core/types";
import { deviceId, platform } from "../platform";
import { AuthLayout } from "./auth/AuthLayout";
import { ask, closeDialog } from "./dialogs";
import { Button, IconButton, SecretField, TextField } from "./primitives";
import { PAGE, Pages } from "./Pages";
import { Sheet } from "./Sheet";
import { exactHost } from "../core/icon";
import { useTransientSelection } from "./hooks";
import { similarRows } from "./similarRows";

function toggled<T>(selected: ReadonlySet<T>, id: T) {
  const next = new Set(selected);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

function ReviewIdentity({ entry }: { entry: Pick<Entry, "username" | "url"> }) {
  return <div role="status" className="archive-id">
    <span>Логин: <bdi>{entry.username || "не указан"}</bdi></span>
    <span>Домен: <bdi dir="ltr">{exactHost(entry.url) || "не указан"}</bdi></span>
  </div>;
}

function useCsvPlan(source: VaultDoc, text: string, mapping: Columns, header: boolean, delimiter: CsvDelimiter) {
  const args = useMemo(() => [source, text, deviceId(), mapping, header, delimiter] as const,
    [source, text, mapping, header, delimiter]);
  const sliced = text.length >= 16_384 || source.entries.length + source.folders.length >= 512;
  const fast = useMemo(() => {
    if (sliced) return null;
    try { return previewCsv(...args); }
    catch (error) { return errorText(error); }
  }, [sliced, args]);
  type Result = { args: typeof args; preview?: CsvPreview | string; progress?: CsvProgress };
  const [result, setResult] = useState<Result | null>(null);
  useLayoutEffect(() => {
    if (!sliced) { setResult(null); return; }
    const stop = new AbortController();
    const signal = stop.signal;
    let nextUpdate = 0;
    void previewCsvInSlices({ signal, onProgress(progress) {
      if (signal.aborted || performance.now() < nextUpdate) return;
      nextUpdate = performance.now() + 100;
      setResult({ args, progress });
    } }, ...args).then(
      preview => { if (!signal.aborted) setResult({ args, preview }); },
      error => { if (!signal.aborted) setResult({ args, preview:errorText(error) }); },
    );
    return () => stop.abort();
  }, [args, sliced]);
  // No render with the previous mapping's rows, even before cleanup fires.
  const active = result?.args === args ? result : null;
  return { preview:sliced ? active?.preview ?? null : fast, progress:active?.progress };
}

type ReviewProps = { action: HTMLDivElement | null; onClose: () => void; onBusy: (v: boolean) => void };

function OutsideSelection({ count, disabled, keep }: { count: number; disabled: boolean; keep: () => void }) {
  if (!count) return null;
  return <div className="reader-scope">
    <span className="fine-print" role="status">За пределами фильтра выбрано: {count}.</span>
    <Button type="button" tone="ghost" disabled={disabled} onClick={keep}>Снять выбор вне фильтра</Button>
  </div>;
}

function CsvReview({ text, doc, action, onClose, onBusy }: ReviewProps & { text: string; doc: VaultDoc }) {
  const [source, setSource] = useState(doc);
  const [mapping, setMapping] = useState<Columns>({});
  const [selected, setSelected] = useState<Set<number> | null>(null);
  const [requested, requestPage] = useState(0);
  const [showAll, setShowAll] = useState(false);
  const [header, setHeader] = useState(true);
  const [delimiter, setDelimiter] = useState<CsvDelimiter>("auto");
  const [view, setView] = useState("all");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const changed = doc !== source;
  const [shown, show] = useTransientSelection<string>(busy || changed);
  const setPage = (page: number) => { show(null); requestPage(page); };
  const { preview, progress } = useCsvPlan(source, text, mapping, header, delimiter);
  const initial = useMemo(() => !preview || typeof preview === "string" ? new Set<number>() : selectedCsv(preview), [preview]);
  const active = selected ?? initial;
  const selectedOnly = view === "chosen" ? active : null;
  const narrowed = view !== "all" || !!query.trim();
  const summary = useMemo(() => {
    let review = 0, invalid = 0;
    if (preview && typeof preview !== "string") for (const {status} of preview.rows) {
      if (status === "invalid") invalid++;
      if (status === "review" || status === "duplicate") review++;
    }
    return { review, invalid };
  }, [preview]);
  const rows = useMemo(() => {
    if (!preview || typeof preview === "string") return [];
    const q = query.trim().toLowerCase();
    if (!q && view === "all") return preview.rows;
    return preview.rows.filter(({line, status, entry}) => {
      if (view === "review" && status !== "duplicate" && status !== "review") return false;
      if (view === "invalid" && status !== "invalid") return false;
      if (selectedOnly && !selectedOnly.has(line)) return false;
      return !q || String(line) === q || entry?.title.toLowerCase().includes(q);
    });
  }, [preview, query, view, selectedOnly]);
  const scope = useMemo(() => {
    let outside = active.size, fresh = 0;
    if (!narrowed) return { outside:0, fresh:0 };
    for (const row of rows) {
      if (active.has(row.line)) outside--;
      if (row.status === "new") fresh++;
    }
    return { outside, fresh };
  }, [narrowed, rows, active]);
  const page = Math.max(0, Math.min(requested, Math.ceil(rows.length / PAGE) - 1));
  const reset = () => { setSelected(null); setPage(0); setView("all"); setQuery(""); setError(""); };
  const headerControl = <div className="mapping-grid">
    <label className="field"><span>Разделитель CSV</span>
      <select value={delimiter} aria-label="Разделитель CSV" disabled={busy} onChange={e => {
        setDelimiter(e.currentTarget.value as CsvDelimiter); setMapping({}); reset();
      }}>
        <option value="auto">Автоматически</option>
        <option value="comma">Запятая (,)</option>
        <option value="semicolon">Точка с запятой (;)</option>
        <option value="tab">Табуляция</option>
      </select>
    </label>
    <label className="reader-check">
      <input type="checkbox" checked={header} disabled={busy} onChange={(e) => {
        setHeader(e.target.checked); setShowAll(true); setMapping({}); reset();
      }} />В первой строке названия колонок
    </label>
  </div>;
  if (preview === null) return <div className="reader">
    {headerControl}
    <p className="meta-label" role="status" aria-label="Сравнение CSV">
      Сравниваем CSV
      <span aria-hidden="true"> · {progress && progress.checked < progress.total
        ? "В хранилище: " + progress.checked + " из " + progress.total : "Строк: " + (progress?.rows ?? 0)}</span>
    </p>
    <p className="fine-print">Данные ещё не добавлены. Можно выбрать другой файл или закрыть окно.</p>
  </div>;
  if (typeof preview === "string") return <div className="reader">{headerControl}<p className="field-error" role="alert">{preview}</p></div>;
  const { invalid, review } = summary;
  const recognised = Object.values(preview.cols).some((v) => v != null);
  const showMapping = showAll || !!preview.ambiguous.length || !recognised;
  const apply = async () => {
    if (!active.size || busy || changed) return;
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      const result = applyCsv(doc, preview, active, deviceId());
      await commitDoc((cur) => {
        if (cur !== source) throw new Error("Список изменился. Сравните строки ещё раз");
        return result.doc;
      });
      toast("Добавлено: " + result.added + ". Пропущено: " + result.skipped);
      onClose();
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); onBusy(false); }
  };
  return <div className="reader">
    <div className="meta-label">{preview.source} · Строк: {preview.rows.length}</div>
    <div className="reader-summary" role="status">
      <span><b>{active.size}</b> Добавится</span>
      <span><b>{review}</b> На проверку</span>
      <span><b>{invalid}</b> С ошибками</span>
    </div>
    <p className="dialog-body">Записи не заменяются. Чтобы сохранить обе версии, отметьте совпадение. Пропустим строк: {preview.rows.length - active.size}.</p>
    {changed && !busy && <div className="field-error" role="alert">Хранилище изменилось. Обновите сравнение и выберите строки заново.
      <Button onClick={() => { setSource(doc); reset(); }}>Обновить сравнение</Button>
    </div>}
    {headerControl}
    {!recognised && !preview.ambiguous.length && <p className="field-error" role="alert">Колонки не распознаны. Укажите соответствия или снимите отметку, если в первой строке данные.</p>}
    {recognised && !preview.ambiguous.length && !!preview.unmapped.length && <p className="fine-print" role="status">
      Не будут перенесены данные из колонок: {preview.unmapped.join(", ")}. При необходимости сопоставьте их с полями ниже.
    </p>}
    <button className="link-btn" onClick={() => setShowAll(!showAll)} type="button" aria-expanded={showMapping} disabled={busy}>
      {showAll ? "Скрыть колонки" : "Сопоставить колонки"}
    </button>
    {!!preview.ambiguous.length && <p role="alert" className="field-error">Уточните: {preview.ambiguous.map((f) => CSV_LABELS[f]).join(", ")}. Для каждого поля нужна отдельная колонка.</p>}
    {showMapping && <div className="mapping-grid">
      {(Object.keys(CSV_LABELS) as CsvColumn[]).map((field) => (
        <label className="field" key={field}>
          <span>{CSV_LABELS[field]}</span>
          <select disabled={busy} aria-label={"Колонка: " + CSV_LABELS[field]} value={preview.ambiguous.includes(field) && mapping[field] === undefined ? "?" : preview.cols[field] ?? ""}
            onChange={(e) => {
              setMapping({ ...mapping, [field]: e.currentTarget.value === "" ? null : Number(e.currentTarget.value) });
              setShowAll(true);
              reset();
            }}>
            {preview.ambiguous.includes(field) && <option value="?" disabled>Выберите…</option>}
            <option value="">Не брать</option>
            {preview.headers.map((h, i) => <option key={i} value={i}>{i+1}{h ? " · " + h : ""}</option>)}
          </select>
        </label>
      ))}
    </div>}
    <div className="mapping-grid">
      <label className="field"><span>Показать строки</span>
        <select value={view} disabled={busy} onChange={(e) => { setView(e.currentTarget.value); setPage(0); }}>
          <option value="all">Все · {preview.rows.length}</option>
          <option value="review">На проверку · {review}</option>
          <option value="invalid">С ошибками · {invalid}</option>
          <option value="chosen">Выбранные · {active.size}</option>
        </select>
      </label>
      <TextField label="Название или номер строки" type="search" autoComplete="off" value={query} disabled={busy}
        onChange={(e) => { setQuery(e.currentTarget.value); setPage(0); }} />
    </div>
    <div className="reader-actions">
      <Button type="button" tone="ghost" disabled={busy} onClick={() => { show(null); setSelected(null); }}>Только новые</Button>
      <Button type="button" tone="ghost" disabled={busy} onClick={() => { show(null); setSelected(new Set()); }}>Снять выбор</Button>
    </div>
    <OutsideSelection count={scope.outside} disabled={busy || changed} keep={() => {
      setPage(0);
      setSelected(new Set(rows.flatMap(r => active.has(r.line) ? [r.line] : [])));
    }} />
    {scope.fresh > 0 && <Button disabled={busy || changed} onClick={() => {
      setPage(0);
      setSelected(new Set(rows.flatMap(r => r.status === "new" ? [r.line] : [])));
    }}>Только новые из результатов · {scope.fresh}</Button>}
    <Pages count={rows.length} page={page} set={setPage} />
    <div className="reader-rows">
      {!rows.length && <p role="status" className="fine-print">Нет подходящих строк</p>}
      {rows.slice(page*PAGE, page*PAGE + PAGE).map((row) => {
        const entry = row.entry;
        const peek = !changed && entry?.type === "login" && !!(entry.username || exactHost(entry.url));
        const open = peek && shown === entry.id;
        return <div key={row.line} className="reader-row csv-row" data-status={row.status}>
          <label className="archive-choice">
            <input type="checkbox" checked={active.has(row.line)} disabled={row.status === "invalid" || busy}
              aria-label={"Строка " + row.line} onChange={() => { show(null); setSelected(toggled(active, row.line)); }} />
            <span className="meta-label">{row.line}</span>
            <span className="reader-main"><b>{entry?.title ?? "Проверьте строку"}</b>
              <small>{row.status === "new" ? "Новая запись" : row.reason}{row.folders.length ? " · " + row.folders.slice(-3).join(" / ") : ""}</small>
            </span>
          </label>
          {peek && <IconButton disabled={busy} aria-expanded={open} active={open}
            label={(open ? "Скрыть аккаунт: строка " : "Уточнить аккаунт: строка ") + row.line}
            onClick={() => show(open ? null : entry.id)}>{open ? <EyeOff size={16} /> : <Eye size={16} />}</IconButton>}
          {open && <ReviewIdentity entry={entry} />}
        </div>;
      })}
    </div>
    <p className="fine-print">CSV не зашифрован. Когда закончите, удалите исходный файл из общедоступных папок.</p>
    {action && createPortal(<>
      {error && <p role="alert" className="field-error">{error}</p>}
      <Button type="button" tone="primary" block disabled={!active.size || changed || !!preview.ambiguous.length} busy={busy}
        onClick={() => void apply()}>Добавить записи · {active.size}</Button>
    </>, action)}
  </div>;
}

type FileChoice = { kind: ImportKind; name: string; text: string };

function ArchiveReview({ archive, file, action, onClose, onBusy }: ReviewProps & { archive: VaultDoc; file: FileChoice }) {
  const doc = useStore((s) => s.session?.doc);
  const phase = useStore((s) => s.phase);
  const diskIssue = useStore((s) => s.diskIssue);
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState("");
  const [selected, choose] = useState(new Set<string>());
  const [recoverFolders, setRecoverFolders] = useState(false);
  const setSelected: typeof choose = (next) => { setRecoverFolders(false); choose(next); };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [source, setSource] = useState(doc);
  const changed = source !== doc;
  const list = useMemo(() => compareArchive(source, archive), [archive, source]);
  const similar = useMemo(() => similarRows(archive.entries), [archive]);
  const placement = useMemo(() => source && folderRecovery(source, archive), [archive, source]);
  const plan = useMemo(() => placement?.(selected), [placement, selected]);
  // The comparison retains only field names. Look up one identity on demand,
  // inside the unlocked session, never the URL path or other account fields.
  const [shown, show] = useTransientSelection<string>(busy || changed || !doc);
  const opened = shown ? archive.entries.find(e => e.id === shown) : undefined;
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return needle ? list.filter(item => item.title.toLowerCase().includes(needle)) : list;
  }, [query, list]);
  const outside = useMemo(() => !query.trim() ? 0 :
    filtered.reduce((n, row) => selected.has(row.id) ? n - 1 : n, selected.size), [filtered, query, selected]);
  const visible = filtered.slice(page * PAGE, page * PAGE + PAGE);
  const restore = async () => {
    if (busy || changed || !selected.size) return;
    setBusy(true);
    onBusy(true);
    try {
      await commitDoc((current) => {
        if (current !== source) throw new Error("Хранилище изменилось. Проверьте копию ещё раз");
        return restoreCopies(current, archive, selected, deviceId(), { recoverFolders });
      });
      toast("Создано копий: " + selected.size + ". Отметки использованных кодов учтены");
      onClose();
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); onBusy(false); }
  };
  const install = async () => {
    const result = await ask({
      title: phase === "welcome" ? "Открыть как основное хранилище?" : "Восстановить основное хранилище?",
      body: "Ещё раз введите пароль копии. Пароль сохранится, ключ шифрования будет новым. Синхронизацию и быстрый вход нужно настроить заново." +
        (phase === "recover" ? " Текущий файл, если он есть, сохранится в резервных копиях." : ""),
      input: { label: "Мастер-пароль копии", secret: true },
      confirm: "Восстановить", danger: phase === "recover",
      run: (password) => restoreArchive(file.text, password),
    });
    if (result !== null) onClose();
  };
  return <div className="reader">
    <div className="verified-line"><CheckCircle2 size={18} /> Копия расшифрована и проверена</div>
    <p className="dialog-body">Записей: {list.length} · Папок: {archive.folders.length} · В корзине: {list.filter((e) => e.deleted).length}</p>
    <p className="fine-print">{doc ? "Выберите записи для создания отдельных копий. Версии не заменяются. Отметки об использовании кодов 2FA сохранятся во всех связанных записях." : "Режим просмотра. Данные на устройстве не изменены. Сеть не используется."}</p>
    {changed && doc && !busy && <div className="field-error" role="alert">Хранилище изменилось. Сверьте записи и выберите их заново.
      <Button type="button" onClick={() => { setSource(doc); setSelected(new Set()); setPage(0); setError(""); }}>Обновить сравнение</Button>
    </div>}
    {list.length > 8 && <TextField label="Поиск в копии" type="search" autoComplete="off" value={query} onChange={(e) => { show(null); setQuery(e.target.value); setPage(0); }} />}
    {doc && <div className="reader-actions">
      <Button tone="ghost" disabled={busy || !visible.length}
        onClick={() => setSelected((s) => new Set([...s, ...visible.map((i) => i.id)]))}>Выбрать страницу · {visible.length}</Button>
      {filtered.length > PAGE && <Button tone="ghost" disabled={busy}
        onClick={() => setSelected((s) => new Set([...s, ...filtered.map((i) => i.id)]))}>Все результаты · {filtered.length}</Button>}
      <Button type="button" tone="ghost" disabled={busy} onClick={() => setSelected(new Set())}>Снять выбор</Button>
    </div>}
    {doc && <OutsideSelection count={outside} disabled={busy || changed} keep={() => {
      show(null);
      setSelected(new Set(filtered.flatMap(row => selected.has(row.id) ? [row.id] : [])));
    }} />}
    {plan && !changed && plan.affected > 0 && <div className="restore-folders">
      {plan.recoverable > 0 && <label className="reader-check">
        <input type="checkbox" checked={recoverFolders} disabled={busy || plan.overLimit}
          onChange={(e) => { show(null); setRecoverFolders(e.target.checked); }} />
        Вернуть расположение в папках
      </label>}
      <div className="fine-print" role="status">
        {plan.overLimit ? "Не хватает места для новых папок. Копии можно создать без них. " : plan.recoverable > 0 &&
          <>Можно вернуть в папки: {plan.recoverable}. Новых папок: {plan.add}. Совпадающие пути используем без переименования. </>}
        {plan.affected > plan.recoverable && <>Не удалось точно определить папку: {plan.affected - plan.recoverable}. </>}
        {(!recoverFolders || plan.affected > plan.recoverable) && <>Без прежней папки: {plan.affected - (recoverFolders ? plan.recoverable : 0)}.</>}
      </div>
    </div>}
    <Pages count={filtered.length} page={page} set={(n) => { show(null); setPage(n); }} />
    <div className="reader-rows">
      {!visible.length && <p className="fine-print" role="status">Нет подходящих записей</p>}
      {visible.map((item) => {
        const match = similar.get(item.id);
        const rank = match && match.position + " из " + match.count;
        const identity = opened?.id === item.id ? opened : undefined;
        return <div key={item.id} className="reader-row archive-row">
          <label className="archive-choice">
            {doc && <input checked={selected.has(item.id)} type="checkbox" disabled={busy || changed}
              onChange={() => setSelected(toggled(selected, item.id))} />}
            <span className="reader-main">
              <b dir="auto">{item.title}</b>
              {rank && <small>Похожие записи: {rank}</small>}
              <small>{item.state}{item.deleted ? " · Из корзины" : ""} · <time dateTime={item.updatedAt}>
                {match ? new Date(item.updatedAt).toLocaleString("ru") : new Date(item.updatedAt).toLocaleDateString("ru")}
              </time></small>
              {!!item.changes.length && <small>Отличаются: {item.changes.join(", ")}</small>}
            </span>
          </label>
          {rank && doc && !changed && item.type === "login" && <div className="archive-peek">
            <Button type="button" disabled={busy} tone="ghost" aria-expanded={!!identity}
              aria-label={(identity ? "Скрыть аккаунт: " : "Уточнить аккаунт: ") + item.title + " · " + rank}
              onClick={() => show(identity ? null : item.id)}>{identity ? "Скрыть аккаунт" : "Уточнить аккаунт"}</Button>
            {identity && <ReviewIdentity entry={identity} />}
          </div>}
        </div>;
      })}
    </div>
    {doc ? action && createPortal(<>
      {error && <p role="alert" className="field-error">{error}</p>}
      <Button type="button" tone="primary" block disabled={changed || !selected.size} busy={busy}
        onClick={() => void restore()}>Создать копии · {selected.size}</Button>
    </>, action)
      : phase === "locked" ? <p className="dialog-body">Для выборочного восстановления сначала войдите в основное хранилище.</p>
      : diskIssue === "read" ? <p className="field-error">Основной файл сейчас недоступен. Восстановление отключено до повторного чтения.</p>
      : <Button type="button" tone="primary" block onClick={() => void install()}>Восстановить хранилище</Button>}
  </div>;
}

function Transfer({ onClose }: { onClose: () => void }) {
  const doc = useStore((s) => s.session?.doc);
  const [backups, setBackups] = useState<BackupInfo[]>([]);
  // Keep the final count and action visible while scrolling a long page. The
  // owning review still controls the decision and the exact snapshot it uses.
  const [action, setAction] = useState<HTMLDivElement | null>(null);
  const [file, setFile] = useState<FileChoice | null>(null);
  const [archive, setArchive] = useState<VaultDoc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [password, setPassword] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const revision = useRef(0);
  const reset = () => { revision.current++; setFile(null); setArchive(null); setError(""); setPassword(""); };
  useEffect(() => {
    void platform().vaultFile.backups().then(setBackups).catch(() => setError("Не удалось прочитать список резервных копий"));
  }, []);
  useEffect(() => {
    if (doc || !file) return;
    const revisionAtOpen = useStore.getState().authRevision;
    const expire = () => {
      reset();
      closeDialog(true);
      const current = useStore.getState();
      if (!current.session && current.authRevision === revisionAtOpen) void lock();
    };
    const hide = () => { if (document.hidden) expire(); };
    const timer = window.setTimeout(expire, 120_000);
    window.addEventListener("blur", expire);
    document.addEventListener("visibilitychange", hide);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("blur", expire);
      document.removeEventListener("visibilitychange", hide);
    };
  }, [archive, doc, file]);
  const choose = async (name: string, read: () => Promise<string>, size?: number) => {
    if (busy) return;
    setBusy(true);
    try {
      if (size && size > MAX_VAULT_BYTES) throw new Error("Максимальный размер файла — 64 МиБ");
      const text = await read();
      const kind = detectImport(text);
      if (!doc && kind !== "v2") throw new Error("Для проверки нужна зашифрованная копия Pandora .pdv");
      if (kind === "unknown") throw new Error("Не удалось распознать формат файла");
      setFile({ name, text, kind });
      setError("");
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  };
  const decrypt = async () => {
    if (!password || !file || busy) return;
    const seen = revision.current;
    setBusy(true);
    setError("");
    try {
      await nextFrame();
      if (seen !== revision.current) return;
      const snapshot = file.kind === "legacy" ? (await importLegacyText(file.text, password, deviceId())).doc : await previewArchive(file.text, password);
      if (seen !== revision.current) return;
      setArchive(snapshot);
      setPassword("");
    } catch (err) { if (seen === revision.current) setError(errorText(err)); }
    finally { setBusy(false); }
  };
  return <Sheet open busy={busy} onClose={onClose} size={file?.kind === "csv" || archive ? "large" : "medium"}
      title={doc ? "Импорт и восстановление" : "Проверка копии"}
      footer={<div className="review-tools">
        <div className="reader-actions">
          {file && <Button disabled={busy} onClick={reset}>Другой файл</Button>}
          <Button tone="ghost" disabled={busy} onClick={onClose}>Закрыть</Button>
        </div>
        <div className="review-result" ref={setAction} />
      </div>}>
    {!file && <div className="reader">
      <p className="dialog-body">{doc ? "CSV, Pandora 0.x или .pdv. Прежде чем что-то сохранить, можно проверить каждую запись." : "Выберите файл .pdv. Для проверки понадобится пароль, действовавший в момент создания копии."}</p>
      <Button icon={<FileUp size={16} />} block busy={busy} onClick={() => input.current?.click()}>Выбрать файл</Button>
      <input ref={input} type="file" hidden accept={doc ? ".csv,.tsv,.pdv,.pandora,.json,text/csv,text/tab-separated-values,application/json,application/octet-stream" : ".pdv,application/octet-stream"}
        onChange={(e) => { const f = e.currentTarget.files?.[0]; e.currentTarget.value = ""; if (f) void choose(f.name, () => readImportFile(f), f.size); }} />
      {!!backups.length && <div className="reader-rows">
        <div className="meta-label">Копии на этом устройстве</div>
        {backups.map((b) => <button type="button" className="reader-row" disabled={busy} key={b.name} onClick={() => void choose(b.name, () => platform().vaultFile.readBackup(b.name))}>
          <History size={17} /><span className="reader-main"><b>{new Date(b.at).toLocaleString("ru")}</b><small>{b.name}</small></span><ChevronRight size={16}/>
        </button>)}
      </div>}
    </div>}
    {file && <p className="file-name">{file.name}</p>}
    {file?.kind === "csv" && doc ? <CsvReview text={file.text} doc={doc} action={action} onClose={onClose} onBusy={setBusy} /> :
      archive && file ? <ArchiveReview archive={archive} file={file} action={action} onClose={onClose} onBusy={setBusy} /> :
      file ? <form className="dialog-form" onSubmit={(e) => { e.preventDefault(); void decrypt(); }}>
        <SecretField label="Мастер-пароль копии" autoFocus autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        <Button tone="primary" block busy={busy} disabled={!password} type="submit">Проверить копию</Button>
      </form> : null}
    {error && <p className="field-error" role="alert">{error}</p>}
  </Sheet>;
}

export function TransferButton({ auth = false }: { auth?: boolean }) {
  const [open, setOpen] = useState(false);
  return <>
    {auth ? <button type="button" className="link-btn" onClick={() => setOpen(true)}><ArchiveRestore size={15} /> Проверить копию .pdv</button>
      : <Button icon={<FileUp size={16} />} onClick={() => setOpen(true)}>Импортировать</Button>}
    {open && <Transfer onClose={() => setOpen(false)} />}
  </>;
}

export function Recovery() {
  const notice = useStore((s) => s.notice);
  const count = useStore((s) => s.backups.length);
  return <AuthLayout>
    <h1>Проверка хранилища</h1>
    <p className="auth-notice" role="alert">{notice}</p>
    <p className="auth-lead">{count ? "Локальных копий: " + count + ". Выберите подходящую для проверки." : "Можно открыть ранее сохранённый файл .pdv."} Автоматической замены файла не будет.</p>
    <TransferButton auth />
    <Button icon={<RefreshCw size={16} />} onClick={() => void boot()}>Повторить чтение</Button>
  </AuthLayout>;
}
