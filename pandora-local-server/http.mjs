import { createServer as httpServer } from "node:http";
import { createServer as httpsServer } from "node:https";
import { readFileSync } from "node:fs";
import { isIP } from "node:net";
import { MAX_BYTES } from "./store.mjs";

const notFound = { error: "not_found" };
const loopback = (h) => h === "127.0.0.1" || h === "::1";
const headers = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Pandora-Protocol": "1",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
};
const revisionHeaders = (row) => ({ ETag: row.etag, "X-Pandora-Revision": String(row.revision) });

function send(res, status, obj, fields = {}) {
  if (res.destroyed || res.writableEnded) return;
  const data = obj === undefined ? undefined : JSON.stringify(obj);
  res.writeHead(status, { ...headers, ...(data ? { "Content-Type": "application/json; charset=utf-8" } : {}), ...fields });
  res.end(data);
}

function precondition(req) {
  const match = req.headers["if-match"];
  const fresh = req.headers["if-none-match"];
  if (fresh === "*" && !match) return null;
  if (!fresh && typeof match === "string" && /^"p1-[1-9][0-9]{0,15}-[A-Za-z0-9_-]{43}"$/.test(match)) return match;
  return undefined;
}

async function readBody(req, res) {
  const claimed = Number(req.headers["content-length"] ?? 0);
  if (!Number.isSafeInteger(claimed) || claimed > MAX_BYTES) {
    send(res, 413, { error: "too_large" }, { Connection: "close" });
    return null;
  }
  let bytes;
  let count = 0;
  for await (const chunk of req) {
    const end = count + chunk.length;
    if (end > MAX_BYTES || (claimed && end > claimed)) {
      send(res, 413, { error: "too_large" }, { Connection: "close" });
      return null;
    }
    // Allocate after the first bytes arrive. Ordinary fixed-length client
    // uploads don't need an array of chunks plus another full concatenation.
    if (!bytes) bytes = Buffer.alloc(claimed || Math.max(65_536, end));
    if (bytes.length < end) {
      const next = Buffer.alloc(Math.min(MAX_BYTES, Math.max(end, bytes.length * 2)));
      bytes.copy(next, 0, 0, count);
      bytes = next;
    }
    chunk.copy(bytes, count);
    count = end;
  }
  if (!req.complete || !count || (claimed && count !== claimed)) return null;
  return bytes.subarray(0, count);
}

export function createServer(store, { host, cert, key, log = () => {} }) {
  if (!isIP(host)) throw new Error("invalid_host");
  if (!!cert !== !!key || (!cert && !loopback(host))) throw new Error("tls_required");
  let activeUploads = 0;
  let activeDownloads = 0;
  const authFailures = new Map();
  const period = 30_000;
  const prune = setInterval(() => {
    for (const [k, v] of authFailures) if (Date.now() - v.start > period) authFailures.delete(k);
  }, period);
  prune.unref();

  async function serve(req, res) {
    const address = req.socket.remoteAddress;
    // Browser sessions have no general API access. Native clients omit Origin or send their fixed app identity.
    const origin = req.headers.origin;
    if (origin && !["app://pandora", "https://localhost"].includes(origin)) return send(res, 403, { error: "origin" });
    if (req.url === "/healthz" && req.method === "GET") {
      store.health();
      return send(res, 200, { status: "ok", protocol: 1 });
    }
    if (req.url !== "/v1/vault") return send(res, 404, notFound);
    if (!["GET", "PUT"].includes(req.method)) return send(res, 405, { error: "method" }, { Allow: "GET, PUT" });

    const auth = req.headers.authorization;
    if (!store.authorized(auth)) {
      const prev = authFailures.get(address);
      const state = prev && Date.now() - prev.start < period ? prev : { count: 0, start: Date.now() };
      state.count++;
      if (authFailures.size < 2048 || prev) authFailures.set(address, state);
      if (state.count > 10) return send(res, 429, { error: "retry_later" }, { "Retry-After": "30" });
      return send(res, 401, { error: "unauthorized" }, { "WWW-Authenticate": "Bearer" });
    }
    if (req.method === "GET") {
      if (activeDownloads >= 4) return send(res, 503, { error: "busy" }, { "Retry-After": "3" });
      const row = store.read();
      if (!row) return send(res, 404, notFound);
      const meta = revisionHeaders(row);
      if (req.headers["if-none-match"] === row.etag) return send(res, 304, undefined, meta);
      activeDownloads++;
      res.once("close", () => { activeDownloads--; });
      res.writeHead(200, { ...headers, ...meta, "Content-Type": "application/octet-stream", "Content-Length": row.body.byteLength });
      return res.end(row.body);
    }
    const expected = precondition(req);
    if (expected === undefined) return send(res, 428, { error: "precondition_required" });
    if (req.headers["content-encoding"] || req.headers["content-type"]?.split(";")[0]?.toLowerCase() !== "application/octet-stream") {
      return send(res, 415, { error: "unsupported_media" });
    }
    if (activeUploads >= 2) return send(res, 503, { error: "busy" }, { "Retry-After": "3" });

    activeUploads++;
    try {
      const bytes = await readBody(req, res);
      if (res.destroyed || res.writableEnded) return;
      if (!bytes) return send(res, 422, { error: "invalid_snapshot" });
      const result = store.put(bytes, expected, auth);
      if (result.status === 422) return send(res, 422, { error: "invalid_snapshot" });
      if (result.status === 412) return send(res, 412, { error: "revision_changed" });
      if (result.status === 401) return send(res, 401, { error: "unauthorized" });
      log({ event: "stored", revision: result.revision, bytes: bytes.length });
      return send(res, result.status, undefined, revisionHeaders(result));
    } finally {
      activeUploads--;
    }
  }
  const listener = (req, res) => {
    serve(req, res).catch(() => {
      if (!req.complete || res.destroyed) return;
      log({ event: "request_failed" });
      if (!res.headersSent) send(res, 503, { error: "service_unavailable" });
      else res.destroy();
    });
  };
  const opts = { requestTimeout: 60_000, headersTimeout: 15_000, keepAliveTimeout: 5_000, maxHeaderSize: 16_384 };
  const server = cert ? httpsServer({ ...opts, cert: readFileSync(cert), key: readFileSync(key), minVersion: "TLSv1.2" }, listener)
    : httpServer(opts, listener);
  server.maxConnections = 64;
  server.maxRequestsPerSocket = 200;
  server.setTimeout(65_000, (socket) => socket.destroy());
  server.on("close", () => clearInterval(prune));
  return server;
}
