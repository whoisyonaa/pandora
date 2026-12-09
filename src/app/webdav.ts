import { toBase64, utf8 } from "../core/bytes";
import type { WebDavConfig } from "../core/types";
import type { HttpResponse, Platform } from "../platform/types";

export class SyncError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "SyncError";
  }
}

export function validateWebDav(cfg: Pick<WebDavConfig, "url" | "username" | "password" | "remotePath">): string | null {
  if (!cfg.url.trim()) return "Укажите адрес WebDAV";
  try {
    const u = new URL(cfg.url.trim());
    if (u.protocol !== "https:") return "Адрес должен начинаться с https://";
    if (u.username || u.password) return "Уберите логин и пароль из адреса, для них есть отдельные поля";
  } catch {
    return "Адрес WebDAV указан неверно";
  }
  if (!cfg.username.trim()) return "Укажите логин";
  if (!cfg.password) return "Укажите пароль приложения";
  if (!cfg.remotePath.trim() || cfg.remotePath.includes("..")) return "Имя файла указано неверно";
  return null;
}

export function fileUrl(base: string, path: string): string {
  const root = base.trim().replace(/\/+$/, "");
  const encoded = path
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean)
    .map(encodeURIComponent)
    .join("/");
  return `${root}/${encoded}`;
}

export function createWebDav(platform: Platform, cfg: WebDavConfig) {
  const problem = validateWebDav(cfg);
  if (problem) throw new SyncError(problem);
  const auth = `Basic ${toBase64(utf8(`${cfg.username.trim()}:${cfg.password}`))}`;

  async function call(method: "GET" | "PUT", path: string, extra: Record<string, string> = {}, body?: string): Promise<HttpResponse> {
    let res: HttpResponse;
    try {
      res = await platform.http({
        method,
        url: fileUrl(cfg.url, path),
        headers: { Authorization: auth, "Cache-Control": "no-cache", Pragma: "no-cache", ...(body !== undefined ? { "Content-Type": "application/octet-stream" } : {}), ...extra },
        body,
      });
    } catch (error) {
      throw new SyncError(`Нет связи с сервером синхронизации${error instanceof Error && error.message ? `: ${error.message}` : ""}`);
    }
    if (res.status === 401 || res.status === 403) {
      throw new SyncError("Сервер не принял логин или пароль. Для Koofr нужен пароль приложения, а не пароль от аккаунта", res.status);
    }
    return res;
  }

  return {
    async get(path: string): Promise<{ text: string; etag: string | null } | null> {
      const res = await call("GET", path);
      if (res.status === 404) return null;
      if (res.status !== 200) throw new SyncError(`Не удалось скачать файл, ответ сервера ${res.status}`, res.status);
      if (!res.body.trim()) throw new SyncError("Файл синхронизации на сервере пустой");
      return { text: res.body, etag: res.headers.etag ?? null };
    },
    /** Conditional upload. Returns false on a lost race (412), so the caller can re-merge and retry. */
    async put(path: string, text: string, etag: string | null, expectNew: boolean): Promise<boolean> {
      const cond: Record<string, string> = etag ? { "If-Match": etag } : expectNew ? { "If-None-Match": "*" } : {};
      const res = await call("PUT", path, cond, text);
      if (res.status === 412) return false;
      if (res.status === 409) throw new SyncError("Папка для файла синхронизации не существует на сервере", 409);
      if (![200, 201, 204].includes(res.status)) throw new SyncError(`Не удалось сохранить файл, ответ сервера ${res.status}`, res.status);
      return true;
    },
  };
}
