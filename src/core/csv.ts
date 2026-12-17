import { newId, utf8 } from "./bytes";
import { nowIso } from "./clock";
import { exactHost } from "./icon";
import { defaultEntryTitle } from "./vault";
import { entrySchema, parseDoc } from "./schema";
import type { Entry, Folder, VaultDoc } from "./types";

type Row = { line: number; fields: string[]; problem?: string };

const separators = { comma: ",", semicolon: ";", tab: "\t" } as const;
export type CsvDelimiter = "auto" | keyof typeof separators;

// null checkpoints keep long quoted fields, headers and preambles interruptible.
const SCAN_CHUNK = 32_768;
function* delimiterOf(text: string, offset: number): Generator<null, string> {
  let inQuote = false;
  const frequency: Record<string, number> = { ",": 0, ";": 0, "\t": 0 };
  for (let i = offset; i < text.length; i++) {
    if (i > offset && (i - offset) % SCAN_CHUNK === 0) yield null;
    const c = text[i]!;
    if (c === '"') inQuote = !inQuote;
    if (inQuote) continue;
    if (c === "\r" || c === "\n") break;
    if (Object.hasOwn(frequency, c)) frequency[c] = frequency[c]! + 1;
  }
  return Object.keys(frequency).sort((a,b) => frequency[b]! - frequency[a]!)[0]!;
}

/** Ignore blank preamble lines and an exact spreadsheet sep= directive only.
 * Keep physical source line numbers, including CRLFs and quoted line breaks. */
function* layout(src: string, mode: CsvDelimiter): Generator<null, {start:number; line:number; sep:string}> {
  let start = src.charCodeAt(0) === 0xfeff ? 1 : 0, line = 1;
  const nextLine = (i: number) => i + (src[i] === "\r" && src[i + 1] === "\n" ? 2 : 1);
  let checkpoint = SCAN_CHUNK;
  while (start < src.length) {
    let i = start;
    while (src[i] === " " || src[i] === "\t") {
      i++;
      if (i >= checkpoint) { checkpoint = i + SCAN_CHUNK; yield null; }
    }
    if (src[i] !== "\n" && src[i] !== "\r") break;
    start = nextLine(i);
    if (start >= checkpoint) { checkpoint = start + SCAN_CHUNK; yield null; }
    line++;
  }
  const mark = /^sep=([,;\t])[\r\n]$/i.exec(src.slice(start, start + 6));
  if (mark) {
    start = nextLine(start + 5);
    line++;
  }
  const sep = mode === "auto" ? mark?.[1] ?? (yield* delimiterOf(src, start)) : separators[mode];
  return { start, line, sep };
}

/** Slice once per cell instead of growing a string for every character of a
 * large note. Invalid quoting disqualifies the whole row, never a partial field. */
function* scan(src: string, mode: CsvDelimiter = "auto"): Generator<Row | null, void> {
  const begin = yield* layout(src, mode);
  let count = 0;
  let checkpoint = begin.start + SCAN_CHUNK;
  let line = begin.line, first = line, start = begin.start;
  let quoted = false, escaped = false, quoteEnd = -1;
  let cells: string[] = [];
  let problem: string | undefined;
  const finishCell = (end: number) => {
    if (cells.length >= 256) throw new Error("В CSV больше 256 колонок");
    const value = src.slice(start, quoteEnd < 0 ? end : quoteEnd);
    cells.push(escaped ? value.replaceAll('""', '"') : value);
    quoteEnd = -1;
    escaped = false;
    start = end + 1;
  };
  const finish = (end: number) => {
    finishCell(end);
    const row = cells.some(s => s.length > 0) || problem ? { line:first, fields:cells, problem } : null;
    if (row && ++count > 100_001) throw new Error("В CSV больше 100 000 записей");
    cells = [];
    problem = undefined;
    return row;
  };
  for (let i = begin.start; i < src.length; i++) {
    if (i >= checkpoint) { checkpoint = i + SCAN_CHUNK; yield null; }
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { escaped = true; i++; }
        else { quoted = false; quoteEnd = i; }
      } else if (ch === "\n" || (ch === "\r" && src[i + 1] !== "\n")) line++;
    } else if (ch === begin.sep) finishCell(i);
    else if (ch === "\n" || ch === "\r") {
      const row = finish(i);
      if (row) yield row;
      if (ch === "\r" && src[i + 1] === "\n") i++;
      start = i + 1;
      first = ++line;
    } else if (ch === '"' && i === start) {
      quoted = true;
      start++;
    } else if (ch === '"' || quoteEnd >= 0) problem = "Неверное оформление кавычек";
  }
  if (quoted) problem = "Не закрыты кавычки";
  if (start < src.length || cells.length || quoteEnd >= 0 || problem) {
    const row = finish(src.length);
    if (row) yield row;
  }
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  for (const row of scan(text)) {
    if (!row) continue;
    if (row.problem) throw new Error("Строка " + row.line + ": " + row.problem);
    rows.push(row.fields);
  }
  return rows;
}

export const CSV_LABELS = { title: "Название", url: "Адрес", username: "Логин", password: "Пароль", notes: "Заметка", folder: "Папка", favorite: "Избранное", type: "Тип" };
export type CsvColumn = keyof typeof CSV_LABELS;
export type Columns = Partial<Record<CsvColumn, number | null>>;
const ALIASES: Record<CsvColumn, string[]> = {
  title: ["name", "title", "название", "account"],
  url: ["url", "login_uri", "website", "web site", "uri", "адрес"],
  username: ["username", "login_username", "login", "user name", "email", "логин"],
  password: ["password", "login_password", "пароль"],
  notes: ["note", "notes", "comments", "заметки", "заметка", "extra"],
  folder: ["folder", "group", "grouping", "папка"],
  favorite: ["favorite", "fav", "избранное"],
  type: ["type", "тип"],
};

export type CsvSource = "Google / Chrome" | "Bitwarden" | "KeePassXC" | "Firefox" | "1Password" | "CSV";
export type CsvChoice = { line: number; status: "new" | "duplicate" | "review" | "invalid"; entry: Entry | null; folders: string[]; reason: string };
export type CsvPreview = {
  headers: string[]; cols: Columns; ambiguous: CsvColumn[]; source: CsvSource; rows: CsvChoice[];
  /** One-based numbers only. Never echo possible secrets from unrecognised headings. */
  unmapped: number[];
};

function detect(headers: string[], override: Columns) {
  const h = headers.map((x) => x.trim().toLowerCase());
  const cols: Columns = {};
  const ambiguous: CsvColumn[] = [];
  for (const key of Object.keys(ALIASES) as CsvColumn[]) {
    const candidates = h.flatMap((name, idx) => ALIASES[key].includes(name) ? [idx] : []);
    if (override[key] !== undefined) {
      const idx = override[key];
      if (idx !== null && (!Number.isInteger(idx) || idx < 0 || idx >= headers.length)) throw new Error("Проверьте номера колонок");
      cols[key] = idx;
    } else if (candidates.length > 1) {
      ambiguous.push(key);
      cols[key] = null;
    } else cols[key] = candidates[0] ?? null;
  }
  const used = new Map<number, CsvColumn>();
  for (const [field, value] of Object.entries(cols) as [CsvColumn, number | null][]) {
    if (value === null) continue;
    const previous = used.get(value);
    if (previous) ambiguous.push(previous, field);
    else used.set(value, field);
  }
  const source: CsvSource = h.includes("login_password") ? "Bitwarden"
    : h.includes("group") && h.includes("title") ? "KeePassXC"
    : h.includes("httprealm") || h.includes("formactionorigin") ? "Firefox"
    : h.includes("name") && h.includes("url") && h.includes("password") ? "Google / Chrome"
    : h.includes("title") && h.includes("password") ? "1Password" : "CSV";
  return { cols, source, ambiguous: Array.from(new Set(ambiguous)) };
}

function identity(e: Entry) {
  return e.type === "note" ? JSON.stringify(["note", e.title, e.notes]) :
    JSON.stringify(["login", exactHost(e.url) || e.url || e.title, e.username]);
}
const comparable = ["type", "title", "url", "username", "password", "notes", "favorite"] as const;
const folderKey = (id: string | null) => id ? "id:" + id : "";
const parentName = (parentId: string | null, name: string) => JSON.stringify([parentId, name.toLocaleLowerCase("ru")]);
function folderIndex(folders: Folder[]) {
  const index = new Map<string, Folder | null>();
  for (const f of folders) {
    const key = parentName(f.parentId, f.name);
    index.set(key, index.has(key) ? null : f);
  }
  return index;
}

function fingerprint(e: Entry, folder: string) {
  return JSON.stringify([...comparable.map((field) => e[field]), folder]);
}

type Match = { entry: Entry; folder: string; line: number };
function compareMatch(previous: Match, entry: Entry, folder: string) {
  const changes = comparable.filter((field) => previous.entry[field] !== entry[field]).map((field) => CSV_LABELS[field].toLowerCase());
  if (previous.folder !== folder) changes.push("папка");
  return (previous.line ? "Сравнение со строкой " + previous.line : "Похожая запись в хранилище") +
    ". Отличия: " + changes.join(", ");
}

export type CsvProgress = { checked:number; total:number; rows:number };
const headerProblem = () => new Error("Проверьте заголовок CSV. Если в первой строке данные, снимите отметку");

/** The scanner supplies a single row at a time; raw arrays are not retained for
 * the whole preview. Neither field contents nor partial selections reach the UI. */
function* previewSteps(doc: VaultDoc, text: string, deviceId: string, override: Columns = {}, hasHeader = true,
  delimiter: CsvDelimiter = "auto"): Generator<CsvProgress, CsvPreview> {
  const data = scan(text, delimiter);
  const total = doc.entries.length;
  let header: Row | undefined;
  for (;;) {
    const next = data.next();
    if (next.done) throw headerProblem();
    if (next.value) { header = next.value; break; }
    yield {checked:0,total,rows:0};
  }
  if (header.problem || header.fields.length < 2) throw headerProblem();
  // Unrecognised headings might be the first row of a headerless export. Do not display raw cells.
  const known = new Set(Object.values(ALIASES).flat());
  const headers = header.fields.map((name) => hasHeader && known.has(name.trim().toLowerCase()) ? name.trim() : "");
  const { cols, source, ambiguous } = detect(hasHeader ? header.fields : headers, override);
  const assigned = new Set(Object.values(cols));
  const unmapped = new Set<number>();
  const now = nowIso();
  const identities = new Map<string, Match>(), exact = new Map<string, number>();
  const foldersByName = folderIndex(doc.folders);
  // Resolve only CSV paths, never materialise all ancestor names of every
  // existing folder in a deeply nested KeePass export.
  const resolveFolder = (parts: string[]) => {
    let id: string | null = null;
    for (const part of parts) {
      const child: Folder | null | undefined = foldersByName.get(parentName(id, part));
      if (child === null) return null;
      if (!child) return "path:" + JSON.stringify(parts.map((p) => p.toLocaleLowerCase("ru")));
      id = child.id;
    }
    return folderKey(id);
  };
  const remember = (entry: Entry, folder: string, line: number) => {
    const key = identity(entry), signature = fingerprint(entry, folder);
    const previous = identities.get(key), duplicate = exact.get(signature);
    if (!previous) identities.set(key, { entry, folder, line });
    if (duplicate === undefined) exact.set(signature, line);
    return { previous, duplicate };
  };
  let checked = 0;
  for (const entry of doc.entries) {
    if (!entry.deletedAt) remember(entry, folderKey(entry.folderId), 0);
    if (++checked % 64 === 0) yield {checked,total,rows:0};
  }
  const convert = ({ fields, line, problem }: Row): CsvChoice => {
    const invalid = (reason: string): CsvChoice => ({ line, status: "invalid", entry: null, folders: [], reason });
    if (problem) return invalid(problem);
    if (fields.length !== headers.length) return invalid("Число ячеек отличается от заголовка");
    fields.forEach((field, index) => { if (field && !assigned.has(index)) unmapped.add(index + 1); });
    if (ambiguous.length) return invalid("Уточните соответствие колонок");
    const cell = (c: CsvColumn) => cols[c] == null ? "" : fields[cols[c]!] ?? "";
    const username = cell("username"), password = cell("password"), notes = cell("notes"), url = cell("url").trim();
    if (!username && !password && !notes) return invalid("Нет логина, пароля или заметки");
    if (cell("folder").length > 2_010_000) return invalid("Слишком длинный путь к папке");
    const folders = cell("folder").split(/[\\/]/).map((v) => v.trim()).filter(Boolean).filter((v, i) => i > 0 || !/^(root|корень)$/i.test(v));
    if (folders.length > 10_000) return invalid("Слишком много вложенных папок");
    if (folders.some((f) => f.length > 200)) return invalid("Слишком длинное название папки");
    const kind = cell("type").trim().toLowerCase();
    const login = ["login", "1", "логин"].includes(kind);
    const note = ["note", "secure note", "securenote", "2", "заметка"].includes(kind);
    const hiddenFields = note && !!(username || password || url);
    const caution = hiddenFields ? "У заметки есть поля аккаунта. Сохраним как логин" :
      kind && !login && !note ? "Незнакомый тип записи. Проверьте сопоставление колонок" : "";
    const type = !login && !username && !password && !url && notes ? "note" : "login";
    const entry: Entry = {
      id: newId(), type,
      title: cell("title").trim() || defaultEntryTitle(type, url),
      url, username, password, notes, folderId: null, tags: [],
      favorite: ["1", "true", "yes", "да"].includes(cell("favorite").trim().toLowerCase()),
      icon: null, passwordHistory: [], createdAt: now, updatedAt: now, deletedAt: null, rev: 1, deviceId,
    };
    const result = entrySchema.safeParse(entry);
    if (!result.success) {
      const issue = result.error.issues[0]!;
      const name = CSV_LABELS[issue.path[0] as CsvColumn] || "Поле";
      return invalid(name + (issue.code === "too_big" ? ": превышено " + issue.maximum + " символов" : ": проверьте значение"));
    }
    const target = resolveFolder(folders);
    const ambiguousPath = target === null;
    const folder = target ?? folderKey(null);
    const { duplicate, previous } = remember(entry, folder, line);
    const status = duplicate !== undefined ? "duplicate" : previous || caution || ambiguousPath ? "review" : "new";
    const comparison = duplicate !== undefined ? (duplicate ? "Совпадает со строкой " + duplicate : "Совпадает с записью в хранилище") :
      previous ? compareMatch(previous, entry, folder) : "";
    const warning = ambiguousPath ? "Несколько папок с таким именем. При выборе запись добавится без папки" : "";
    const reason = [caution, warning, comparison].filter(Boolean).join(". ") || "Будет добавлена";
    return { line, status, entry, folders: ambiguousPath ? [] : folders, reason };
  };
  const rows: CsvChoice[] = hasHeader ? [] : [convert(header)];
  for (const row of data) {
    if (row) {
      if (rows.length >= 100_000) throw new Error("В CSV больше 100 000 записей");
      rows.push(convert(row));
      if (rows.length % 32 !== 0) continue;
    }
    yield {checked,total,rows:rows.length};
  }
  if (!rows.length) throw headerProblem();
  return { headers, cols, source, ambiguous, rows, unmapped: [...unmapped].sort((a, b) => a - b) };
}

export function previewCsv(...args: Parameters<typeof previewSteps>): CsvPreview {
  const steps = previewSteps(...args);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

function nextSlice(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      reject(new DOMException("Предпросмотр закрыт", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 0);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, {once:true});
  });
}

/** Preserve the same parser and comparison rules without copying an unlocked
 * vault to a second execution context. The caller publishes only a final plan. */
export async function previewCsvInSlices(
  {signal, onProgress}: {signal:AbortSignal; onProgress?:(progress:CsvProgress) => void},
  ...args: Parameters<typeof previewSteps>
): Promise<CsvPreview> {
  let last: CsvProgress = {checked:0, total:args[0].entries.length, rows:0};
  onProgress?.(last);
  await nextSlice(signal);
  let deadline = performance.now() + 10;
  const steps = previewSteps(...args);
  for (;;) {
    if (signal.aborted) throw new DOMException("Предпросмотр закрыт", "AbortError");
    const step = steps.next();
    if (step.done) return step.value;
    const next = step.value;
    if (performance.now() < deadline && !(next.checked && !last.checked) && !(next.rows && !last.rows)) continue;
    onProgress?.(next);
    last = next;
    await nextSlice(signal);
    deadline = performance.now() + 10;
  }
}

export function selectedCsv(preview: CsvPreview): Set<number> {
  return new Set(preview.rows.filter((r) => r.status === "new").map((r) => r.line));
}

export function applyCsv(doc: VaultDoc, preview: CsvPreview, selected: ReadonlySet<number>, deviceId: string) {
  if (preview.ambiguous.length) throw new Error("Выберите колонки для спорных полей");
  const folders = [...doc.folders];
  const index = folderIndex(folders);
  const entries: Entry[] = [];
  const now = nowIso();
  for (const row of preview.rows) {
    if (!selected.has(row.line)) continue;
    if (!row.entry || row.status === "invalid") throw new Error("Исправьте строку " + row.line);
    let parentId: string | null = null;
    for (const name of row.folders) {
      const key = parentName(parentId, name);
      let f: Folder | null | undefined = index.get(key);
      if (f === null) throw new Error("Неоднозначный путь к папке. Обновите сравнение строк");
      if (!f) {
        f = { id: newId(), name, parentId, createdAt: now, updatedAt: now, rev: 1, deviceId };
        if (folders.length >= 10_000) throw new Error("После импорта будет больше 10 000 папок. Выберите меньше строк");
        folders.push(f);
        index.set(key, f);
      }
      parentId = f.id;
    }
    entries.push({ ...row.entry, folderId: parentId });
  }
  if (entries.length !== selected.size) throw new Error("Предпросмотр изменился. Повторите выбор строк");
  return { doc: parseDoc({ ...doc, entries: [...entries, ...doc.entries], folders }), source: preview.source,
    added: entries.length, skipped: preview.rows.length - entries.length, folders: folders.length - doc.folders.length };
}

export function importCsv(doc: VaultDoc, text: string, deviceId: string) {
  const preview = previewCsv(doc, text, deviceId);
  return applyCsv(doc, preview, selectedCsv(preview), deviceId);
}

/** This is a spreadsheet export, not a lossless backup. Never reverse a leading quote on import. */
function csvCell(value: string): string {
  const safe = /^(?:[\t\r\n]|[\s\u0000-\u001f]*[=+\-@])/.test(value) ? "'" + value : value;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export function exportCsv(doc: VaultDoc, folderName: (id: string | null) => string): string {
  const header = ["name", "url", "username", "password", "note", "folder", "type", "favorite"];
  const lines = [header.join(",")];
  let size = lines[0]!.length + 2;
  for (const e of doc.entries) {
    if (e.deletedAt) continue;
    const line = [e.title, e.url, e.username, e.password, e.notes, folderName(e.folderId), e.type, e.favorite ? "1" : "0"].map(csvCell).join(",");
    size += utf8(line).byteLength + 2;
    if (size > 64 * 1024 * 1024) throw new Error("CSV превышает 64 МиБ. Для полной копии используйте .pdv");
    lines.push(line);
  }
  return lines.join("\r\n") + "\r\n";
}
