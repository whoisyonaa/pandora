import { reviewedCopy } from "../content/reviewedCopy";
import { toBase64, utf8 } from "../core/bytes";
import { MAX_VAULT_BYTES } from "../core/crypto";
import type { WebDavConfig } from "../core/types";
import type { HttpResponse, Platform } from "../platform/types";
import { hasKoofrWriteProof, validateKoofrDestination } from "./koofr";

export class SyncError extends Error {
  constructor(message: string, readonly status?: number, readonly retryAfterMs = 0) {
    super(message);
    this.name = "SyncError";
  }
}

export class SyncProtocolError extends SyncError {}

/** Accept a delta or a bounded HTTP date, never echo an untrusted response.
 * Longer pauses do not fit an unlocked session and require a manual check. */
function retryAfter(header?: string) {
  if (!header) return 0;
  const value = header.trim();
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : / GMT$/i.test(value) ? Date.parse(value) - Date.now() : 0;
  if (wait > 86_400_000) throw new SyncError("Сервер запросил длительную паузу. Уточните время следующей синхронизации");
  return Number.isFinite(wait) && wait > 0 ? wait : 0;
}

export const LOCAL_PATH = "v1/vault";
export const isLocal = (cfg: WebDavConfig) => cfg.provider === "local";

export function normalizeServer(value: string) {
  const trimmed = value.trim();
  if (!trimmed || /[\\\u0000-\u001f\u007f]/.test(trimmed)) throw new SyncError("Укажите адрес сервера");
  let address: URL;
  try {
    address = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(trimmed) ? trimmed : "https://" + trimmed);
  } catch { throw new SyncError("Проверьте имя сервера и порт"); }
  if (address.protocol !== "https:") throw new SyncError("Для передачи токена нужен адрес https://");
  if (address.username || address.password || /[?#]/.test(trimmed)) throw new SyncError("Укажите адрес без данных входа, параметров и якоря");
  if (address.port === "0") throw new SyncError("Проверьте порт сервера");
  const href = address.href.replace(/\/+$/, "");
  if (href.length > 2_000) throw new SyncError("Слишком длинный адрес сервера");
  return href.endsWith("/" + LOCAL_PATH) ? href.slice(0, -LOCAL_PATH.length - 1) : href;
}

type ProviderInput = Pick<WebDavConfig, "url" | "username" | "password" | "remotePath" | "provider"> &
  Partial<Pick<WebDavConfig, "legacyRemotePath" | "legacyMerged">>;

export function normalizeWebDav(value: string) {
  const raw = value.trim();
  if (!raw) throw new SyncError("Укажите адрес WebDAV");
  if (!/^https:\/\//i.test(raw)) throw new SyncError("Адрес должен начинаться с https://");
  if (/[\\?#\u0000-\u001f\u007f]/.test(raw)) throw new SyncError("Уберите параметры и специальные символы из адреса");
  let parsed: URL;
  try { parsed = new URL(raw); }
  catch { throw new SyncError("Адрес WebDAV указан неверно"); }
  if (parsed.password || parsed.username) throw new SyncError("Уберите данные входа из адреса");
  if (parsed.port === "0") throw new SyncError("Проверьте порт сервера");
  if (parsed.href.length > 2_000) throw new SyncError("Слишком длинный адрес WebDAV");
  return parsed.href.replace(/\/+$/, "");
}

export function validateWebDav(cfg: ProviderInput): string | null {
  try {
    if (cfg.provider === "koofr") {
      try { validateKoofrDestination(cfg); }
      catch { return "Проверьте почту, пароль приложения и папку Koofr"; }
      return null;
    }
    if (cfg.provider === "local") {
      normalizeServer(cfg.url);
      if (!/^[A-Za-z0-9._~+/=-]{16,2000}$/.test(cfg.password)) return "Укажите токен устройства без пробелов";
      if (cfg.remotePath !== LOCAL_PATH) return "Некорректный путь локального сервера";
      return null;
    }
    const base = normalizeWebDav(cfg.url);
    if (!cfg.username.trim() || cfg.username.trim().length > 500 || cfg.username.includes(":")) return "Проверьте логин";
    if (!cfg.password) return "Укажите пароль приложения";
    if (cfg.password.length > 2000 || toBase64(utf8(cfg.username.trim() + ":" + cfg.password)).length + 6 > 8192)
      return "Слишком длинные данные входа";
    const target = fileUrl(base, cfg.remotePath);
    if (cfg.legacyMerged === false && cfg.legacyRemotePath !== null) {
      if (!cfg.legacyRemotePath || !validPath(cfg.legacyRemotePath)) return "Укажите имя старого файла Pandora";
      if (fileUrl(base, cfg.legacyRemotePath) === target) return "Укажите разные имена для текущего и старого файла";
    }
    return null;
  } catch (error) {
    return error instanceof SyncError ? error.message : "Проверьте адрес и имя файла";
  }
}

const validPath = (path: string) => path.length <= 1000 && !/[\\\u0000-\u001f\u007f]/.test(path) &&
  path.split("/").some(p => !!p.trim()) && !path.split("/").some((p) => [".", ".."].includes(p.trim()));

export function fileUrl(base: string, path: string): string {
  if (!validPath(path)) throw new SyncError("Имя файла указано неверно");
  const root = base.trim().replace(/\/+$/, "");
  const encoded = path.split("/").map((p) => p.trim()).filter(Boolean).map(encodeURIComponent).join("/");
  const url = root + "/" + encoded;
  if (url.length > 2048) throw new SyncError("Слишком длинный адрес файла. Сократите путь");
  return url;
}

export const strongEtag = (etag?: string | null): etag is string => typeof etag === "string" && /^"[\x21\x23-\x7e]{1,496}"$/.test(etag);

export type RemoteMeta = { etag: string | null; revision?: number };
function metadata(res: HttpResponse, local: boolean): RemoteMeta {
  const etag = res.headers.etag?.trim() || null;
  if (!local) return { etag: strongEtag(etag) ? etag : null };
  const revision = Number(res.headers["x-pandora-revision"]);
  if (!strongEtag(etag) || !Number.isSafeInteger(revision) || revision < 1) {
    throw new SyncError("Сервер не вернул версию снимка. Данные не подтверждены");
  }
  return { etag, revision };
}

export function createWebDav(platform: Platform, cfg: WebDavConfig, check: () => void = () => {}) {
  const problem = validateWebDav(cfg);
  if (problem) throw new SyncError(problem);
  const local = isLocal(cfg);
  const base = local ? normalizeServer(cfg.url) : normalizeWebDav(cfg.url);
  const auth = local ? "Bearer " + cfg.password : "Basic " + toBase64(utf8(cfg.username.trim() + ":" + cfg.password));

  async function call(method: "GET" | "PUT", path: string, extra: Record<string, string> = {}, body?: string): Promise<HttpResponse> {
    check();
    if (cfg.provider === "koofr" && path !== cfg.remotePath) throw new SyncError("Koofr: недопустимый путь");
    if (local && path !== LOCAL_PATH) throw new SyncError("Неверный путь снимка");
    const url = fileUrl(base, path);
    let res: HttpResponse;
    try {
      res = await platform.http({
        method, url,
        headers: { Authorization: auth, "Cache-Control": "no-cache", Pragma: "no-cache", ...(body !== undefined ? { "Content-Type": "application/octet-stream" } : {}), ...extra },
        body,
      });
    } catch {
      check();
      throw new SyncError("Нет связи с сервером. Проверьте сеть и сертификат. Локальные данные сохранены", 0);
    }
    check();
    if (res.status === 401 || res.status === 403) {
      throw new SyncError(local ? "Сервер не принял токен устройства" : "Сервер не принял логин или пароль приложения", res.status);
    }
    if (res.status === 429 || res.status >= 500) {
      throw new SyncError("Сервер временно недоступен. Повторим позже", res.status, retryAfter(res.headers["retry-after"]));
    }
    if (local && res.headers["x-pandora-protocol"] !== "1") {
      throw new SyncProtocolError("Сервер не подтвердил протокол Pandora 1. Проверьте адрес");
    }
    return res;
  }

  function snapshot(res: HttpResponse): (RemoteMeta & { text: string }) | null {
    if (res.status === 404) return null;
    if (res.status !== 200) throw new SyncError("Не удалось скачать файл, ответ сервера " + res.status, res.status);
    if (!res.body.trim() || res.body.length > MAX_VAULT_BYTES) throw new SyncError("Пустой или слишком большой снимок");
    return { text: res.body, ...metadata(res, local) };
  }

  return {
    async get(path: string) {
      return snapshot(await call("GET", path));
    },
    async revalidate(path: string, etag: string, revision: number) {
      if (!local || !strongEtag(etag) || !Number.isSafeInteger(revision) || revision < 1)
        throw new SyncError("Нет подтверждённой версии для проверки");
      const res = await call("GET", path, { "If-None-Match": etag });
      if (res.status !== 304) return snapshot(res);
      const meta = metadata(res, true);
      if (res.body || meta.etag !== etag || meta.revision !== revision)
        throw new SyncError("Сервер не подтвердил сохранённую ревизию. Данные не изменены");
      return "unchanged" as const;
    },
    async put(path: string, text: string, etag: string | null, expectNew: boolean): Promise<RemoteMeta | null> {
      if (cfg.provider === "koofr" && !await hasKoofrWriteProof(cfg))
        throw new SyncError("Koofr: сначала проверьте безопасную запись в настройках");
      if (!expectNew && !strongEtag(etag)) {
        throw new SyncError(reviewedCopy.webDavRequiresStrongVersion);
      }
      if (text.length > MAX_VAULT_BYTES) throw new SyncError("Снимок превышает 64 МиБ");
      const cond: Record<string, string> = expectNew ? { "If-None-Match": "*" } : { "If-Match": etag! };
      const res = await call("PUT", path, cond, text);
      if (res.status === 412) return null;
      if (res.status === 409) throw new SyncError("Папка для файла синхронизации не существует на сервере", 409);
      if (![200, 201, 204].includes(res.status)) throw new SyncError("Не удалось сохранить файл, ответ сервера " + res.status, res.status);
      return metadata(res, local);
    },
  };
}

/**
 * Verify the public compatibility endpoint before sending a user-supplied token
 * to a newly entered address. TLS still authenticates the host; this is not pinning.
 */
export async function checkLocalProtocol(io: Platform, url: string, check: () => void) {
  const endpoint = fileUrl(normalizeServer(url), "healthz");
  check();
  let response: HttpResponse;
  try {
    response = await io.http({ method: "GET", url: endpoint, headers: { "Cache-Control": "no-store" } });
  } catch {
    check();
    throw new SyncError("Нет связи с сервером. Проверьте сеть и HTTPS-сертификат. Токен не отправлен", 0);
  }
  check();
  if (response.status === 200 && response.headers["x-pandora-protocol"] === "1" && response.body.length < 4096) {
    try {
      const health = JSON.parse(response.body) as { status: string; protocol: number };
      if (health.status === "ok" && health.protocol === 1) return;
    } catch { /* Use one stable error, never display a remote page or exception. */ }
  }
  throw new SyncError(reviewedCopy.localProtocolUnconfirmed);
}
