import { sha256Text, toBase64, utf8 } from "../core/bytes";
import type { WebDavConfig } from "../core/types";
import type { HttpRequest, HttpResponse } from "../platform/types";
import { fileUrl, strongEtag } from "./webdav";

export const KOOFR_ROOT = "https://app.koofr.net/dav/Koofr";
export const KOOFR_WEB_APP = "https://app.koofr.net/";
export const KOOFR_DEFAULT_FOLDER = "Pandora";
const snapshotName = "pandora-vault.v2.pdv";

export type KoofrErrorCode = "folder" | "email" | "password" | "address" | "network" | "auth" |
  "missing-folder" | "busy" | "unsafe-etag" | "unsafe-write" | "cleanup" | "cancelled";
export class KoofrError extends Error {
  constructor(readonly code: KoofrErrorCode, readonly cleanupFile?: string) {
    super(code);
    this.name = "KoofrError";
  }
}

export type KoofrFields = { folder: string; email: string; appPassword: string };
export type KoofrTransport = (request: Omit<HttpRequest, "method"> & {
  method: "GET" | "HEAD" | "PUT" | "DELETE";
}) => Promise<HttpResponse>;
type Target = Pick<WebDavConfig, "url" | "provider" | "username" | "password" | "remotePath"> &
  Partial<Pick<WebDavConfig, "legacyRemotePath" | "koofrProof">>;

export function canonicalKoofrFolder(input: string) {
  const folder = input.trim().normalize("NFC");
  if (/[\u0000-\u001f\u007f]/.test(input) || !/^[\p{L}\p{M}\p{N}_-][\p{L}\p{M}\p{N} _-]{0,59}$/u.test(folder))
    throw new KoofrError("folder");
  return folder;
}

function auth(username: string, password: string) {
  const validMail = /^[^\s@:<>\u0000-\u001f\u007f]+@[^\s@:<>\u0000-\u001f\u007f]+$/;
  if (username.length > 500 || !validMail.test(username)) throw new KoofrError("email");
  if (!password || password.length > 2000 || /[\u0000-\u001f\u007f]/.test(password))
    throw new KoofrError("password");
  const value = "Basic " + toBase64(utf8(username + ":" + password));
  if (value.length > 8192) throw new KoofrError("password");
  return value;
}

export function makeKoofrConfig(fields: KoofrFields): WebDavConfig {
  const folder = canonicalKoofrFolder(fields.folder);
  const username = fields.email.trim();
  auth(username, fields.appPassword);
  return {
    url: KOOFR_ROOT, provider: "koofr", username, password: fields.appPassword,
    remotePath: folder + "/" + snapshotName, legacyRemotePath: null,
    legacyMerged: true, lastSyncAt: null, lastEtag: null,
  };
}

export function koofrFolderFromConfig(config: Target) {
  const segments = config.remotePath.split("/");
  const folder = segments[0] ?? "";
  if (config.provider !== "koofr" || config.url !== KOOFR_ROOT || config.legacyRemotePath != null ||
      segments.length !== 2 || segments[1] !== snapshotName || canonicalKoofrFolder(folder) !== folder)
    throw new KoofrError("address");
  return folder;
}

export function validateKoofrDestination(config: Target) {
  koofrFolderFromConfig(config);
  auth(config.username, config.password);
}

function proofFor(config: Target) {
  validateKoofrDestination(config);
  // This local binding is stored in the encrypted settings, not sent to Koofr.
  return sha256Text(JSON.stringify(["pandora-koofr-write-v1", config.url, config.remotePath, config.username, config.password]));
}

export async function hasKoofrWriteProof(config: Target) {
  if (!config.koofrProof || !/^[0-9a-f]{64}$/.test(config.koofrProof)) return false;
  try { return config.koofrProof === await proofFor(config); }
  catch { return false; }
}

function transport(http: KoofrTransport, config: WebDavConfig, check: () => void) {
  const folder = koofrFolderFromConfig(config);
  const authorization = auth(config.username, config.password);
  return {
    folder,
    async request(method: "HEAD" | "GET" | "PUT" | "DELETE", url: string,
      headers: Record<string, string> = {}, body?: string, cleanup = false) {
      if (!cleanup) check();
      let response: HttpResponse;
      try {
        response = await http({
          method, url, headers: {
            Authorization: authorization, "Cache-Control": "no-cache", Pragma: "no-cache",
            ...(body === undefined ? {} : { "Content-Type": "application/octet-stream" }), ...headers,
          }, ...(body === undefined ? {} : {body}),
        });
      } catch { throw new KoofrError("network"); }
      if (!cleanup) check();
      if (response.status === 401 || response.status === 403) throw new KoofrError("auth");
      if (response.status === 429 || (response.status >= 500 && response.status !== 501)) throw new KoofrError("busy");
      return response;
    },
  };
}

export type KoofrProbeResult = { folderVerified: boolean; existingSnapshot: boolean | null };

/** Read-only. An unsupported collection HEAD is not evidence of a working folder. */
export async function inspectKoofr(http: KoofrTransport, config: WebDavConfig, check = () => {}): Promise<KoofrProbeResult> {
  const {folder, request} = transport(http, config, check);
  const parent = await request("HEAD", fileUrl(KOOFR_ROOT, folder) + "/");
  if (parent.status === 404 || parent.status === 409) throw new KoofrError("missing-folder");
  const folderVerified = [200, 204, 207].includes(parent.status);
  if (!folderVerified && ![405, 501].includes(parent.status)) throw new KoofrError("network");
  const target = await request("HEAD", fileUrl(KOOFR_ROOT, config.remotePath));
  if (target.status === 200 && !strongEtag(target.headers.etag?.trim())) throw new KoofrError("unsafe-etag");
  if (![200, 404, 405, 501].includes(target.status)) throw new KoofrError("network");
  return {folderVerified, existingSnapshot: target.status === 200 ? true : target.status === 404 ? false : null};
}

const success = (status: number) => status === 200 || status === 201 || status === 204;
const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");

/** Explicit user action only. Test conditional requests on one disposable
 * object with no vault information, then confirm its removal. */
export async function verifyKoofrWrites(http: KoofrTransport, config: WebDavConfig, check = () => {}, id = randomId()) {
  if (!/^[0-9a-f]{32}$/.test(id)) throw new KoofrError("unsafe-write");
  const {folder, request} = transport(http, config, check);
  const name = "pandora-sync-check-" + id + ".tmp";
  const url = fileUrl(KOOFR_ROOT, folder + "/" + name);
  const a = "Pandora sync check " + id + " a";
  const b = "Pandora sync check " + id + " b";
  const c = "Pandora sync check " + id + " c";
  const testContents = new Set([a, b, c]);

  const current = await request("GET", url);
  if (current.status === 200) throw new KoofrError("unsafe-write");
  if (current.status !== 404) throw new KoofrError("network");

  async function expectBytes(bytes: string) {
    const file = await request("GET", url);
    const tag = file.headers.etag?.trim();
    if (file.status !== 200 || file.body !== bytes) throw new KoofrError("unsafe-write");
    if (!strongEtag(tag)) throw new KoofrError("unsafe-etag");
    return tag;
  }

  let mayHaveCreated = false;
  try {
    check();
    mayHaveCreated = true;
    const made = await request("PUT", url, {"If-None-Match": "*"}, a);
    if (made.status === 412 || made.status === 409) {
      mayHaveCreated = false;
      throw new KoofrError(made.status === 409 ? "missing-folder" : "unsafe-write");
    }
    if (!success(made.status)) throw new KoofrError("unsafe-write");
    const tag = await expectBytes(a);

    const duplicate = await request("PUT", url, {"If-None-Match": "*"}, b);
    if (duplicate.status !== 412 || await expectBytes(a) !== tag) throw new KoofrError("unsafe-write");
    const miss = tag === '"pandora-probe-miss"' ? '"pandora-probe-miss-2"' : '"pandora-probe-miss"';
    const stale = await request("PUT", url, {"If-Match": miss}, c);
    if (stale.status !== 412 || await expectBytes(a) !== tag) throw new KoofrError("unsafe-write");
    const replaced = await request("PUT", url, {"If-Match": tag}, b);
    if (!success(replaced.status) || await expectBytes(b) === tag) throw new KoofrError("unsafe-write");
  } finally {
    if (mayHaveCreated) {
      try {
        const existing = await request("GET", url, {}, undefined, true);
        if (existing.status !== 404) {
          const tag = existing.headers.etag?.trim();
          if (existing.status !== 200 || !testContents.has(existing.body) || !strongEtag(tag))
            throw new KoofrError("cleanup", name);
          const deleted = await request("DELETE", url, {"If-Match": tag}, undefined, true);
          if (![200, 204, 404].includes(deleted.status) || (await request("GET", url, {}, undefined, true)).status !== 404)
            throw new KoofrError("cleanup", name);
        }
      } catch { throw new KoofrError("cleanup", name); }
    }
  }
  check();
  return proofFor(config);
}
