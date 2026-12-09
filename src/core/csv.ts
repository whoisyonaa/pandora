import { newId } from "./bytes";
import { nowIso } from "./clock";
import { hostOf } from "./icon";
import type { Entry, Folder, VaultDoc } from "./types";

/** RFC 4180 parser: quoted fields, escaped quotes, embedded newlines, CRLF, BOM. (0.x split on newlines and broke on multi-line notes.) */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"' && field === "") quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

type Columns = { title?: number; url?: number; username?: number; password?: number; notes?: number; folder?: number; favorite?: number; type?: number };

const ALIASES: Record<keyof Columns, string[]> = {
  title: ["name", "title", "название", "account"],
  url: ["url", "login_uri", "website", "web site", "uri", "адрес"],
  username: ["username", "login_username", "login", "user name", "email", "логин"],
  password: ["password", "login_password", "пароль"],
  notes: ["note", "notes", "comments", "заметки", "extra"],
  folder: ["folder", "group", "grouping", "папка"],
  favorite: ["favorite", "fav"],
  type: ["type"],
};

export type CsvSource = "Google / Chrome" | "Bitwarden" | "KeePassXC" | "Firefox" | "1Password" | "CSV";

function detect(headers: string[]): { cols: Columns; source: CsvSource } {
  const h = headers.map((x) => x.trim().toLowerCase());
  const cols: Columns = {};
  (Object.keys(ALIASES) as (keyof Columns)[]).forEach((key) => {
    const idx = h.findIndex((name) => ALIASES[key].includes(name));
    if (idx >= 0) cols[key] = idx;
  });
  const source: CsvSource = h.includes("login_password")
    ? "Bitwarden"
    : h.includes("group") && h.includes("title")
      ? "KeePassXC"
      : h.includes("httprealm") || h.includes("formactionorigin")
        ? "Firefox"
        : h.includes("name") && h.includes("url") && h.includes("password")
          ? "Google / Chrome"
          : h.includes("title") && h.includes("password")
            ? "1Password"
            : "CSV";
  return { cols, source };
}

export type CsvImportResult = {
  doc: VaultDoc;
  source: CsvSource;
  added: number;
  skipped: number;
  folders: number;
};

/** Imports into a document. Exact duplicates (same site, login and password) are skipped. */
export function importCsv(doc: VaultDoc, text: string, deviceId: string): CsvImportResult {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error("В файле нет записей");
  const { cols, source } = detect(rows[0]!);
  if (cols.password === undefined && cols.username === undefined) throw new Error("Не нашёл колонки с логином и паролем");
  const now = nowIso();
  const cell = (r: string[], c?: number) => (c === undefined ? "" : (r[c] ?? "").trim());
  const fingerprint = (url: string, user: string, pw: string) => `${hostOf(url)}\u0000${user}\u0000${pw}`;
  const existing = new Set(doc.entries.filter((e) => !e.deletedAt).map((e) => fingerprint(e.url, e.username, e.password)));
  const folders: Folder[] = [...doc.folders];
  const createdFolders: Folder[] = [];
  const folderFor = (path: string): string | null => {
    const parts = path.split(/[\\/]/).map((p) => p.trim()).filter(Boolean).filter((p, i) => !(i === 0 && /^(root|корень)$/i.test(p)));
    let parent: string | null = null;
    for (const name of parts) {
      let f = folders.find((x) => x.parentId === parent && x.name.toLowerCase() === name.toLowerCase());
      if (!f) {
        f = { id: newId(), name: name.slice(0, 200), parentId: parent, createdAt: now, updatedAt: now, rev: 1, deviceId };
        folders.push(f);
        createdFolders.push(f);
      }
      parent = f.id;
    }
    return parent;
  };
  const entries: Entry[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const url = cell(r, cols.url);
    const username = cell(r, cols.username);
    const password = cell(r, cols.password);
    const notes = cell(r, cols.notes);
    const type = cell(r, cols.type).toLowerCase();
    if (!password && !username && !notes) {
      skipped += 1;
      continue;
    }
    const fp = fingerprint(url, username, password);
    if (existing.has(fp)) {
      skipped += 1;
      continue;
    }
    existing.add(fp);
    entries.push({
      id: newId(),
      type: type === "note" || (!password && !username && notes) ? "note" : "login",
      title: (cell(r, cols.title) || hostOf(url) || username || "Без названия").slice(0, 2000),
      url: url.slice(0, 2000),
      username: username.slice(0, 2000),
      password: password.slice(0, 10_000),
      notes: notes.slice(0, 200_000),
      folderId: folderFor(cell(r, cols.folder)),
      tags: [],
      favorite: ["1", "true", "yes"].includes(cell(r, cols.favorite).toLowerCase()),
      icon: null,
      passwordHistory: [],
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      rev: 1,
      deviceId,
    });
  }
  return { doc: { ...doc, entries: [...entries, ...doc.entries], folders }, source, added: entries.length, skipped, folders: createdFolders.length };
}

/** A cell that starts with = + - @ is run as a formula by Excel/Sheets (CSV injection). Prefix it with a quote. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function exportCsv(doc: VaultDoc, folderName: (id: string | null) => string): string {
  const header = ["name", "url", "username", "password", "note", "folder"];
  const lines = doc.entries
    .filter((e) => !e.deletedAt)
    .map((e) => [e.title, e.url, e.username, e.password, e.notes, folderName(e.folderId)].map(csvCell).join(","));
  return [header.join(","), ...lines].join("\r\n") + "\r\n";
}
