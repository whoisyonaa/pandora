import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, existsSync, openSync, closeSync, writeFileSync, fsyncSync, fstatSync, readSync, readFileSync, renameSync, readdirSync, unlinkSync, lstatSync } from "node:fs";
import { join } from "node:path";

export const MAX_BYTES = 64 * 1024 * 1024;
const sha = (bytes) => createHash("sha256").update(bytes).digest("base64url");
const exact = (obj, fields) => obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === fields.length && fields.every((k) => Object.hasOwn(obj, k));
const iso = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v));
const base64 = (s, bytes) => typeof s === "string" && s.length === Math.ceil(bytes / 3) * 4 &&
  Buffer.from(s, "base64").length === bytes && Buffer.from(s, "base64").toString("base64") === s;
// All complete groups of four Base64 characters encode exactly three bytes.
// Round-trip just the last group (which carries the optional padding) rather
// than allocate a second full decoded and re-encoded 64 MiB snapshot.
function ciphertext(value) {
  if (value.length < 24 || value.length % 4 !== 0 || /[^A-Za-z0-9+/=]/.test(value)) return false;
  const padding = value.indexOf("=");
  if (padding !== -1 && padding < value.length - 2) return false;
  const tail = value.slice(-4);
  return Buffer.from(tail, "base64").toString("base64") === tail;
}
const box = (v) => exact(v, ["iv", "ct"]) && base64(v.iv, 12) && typeof v.ct === "string";
const nat = (n, min, max) => Number.isInteger(n) && min <= n && n <= max;

/**
 * No decryption code. Reject local envelopes, unknown headers, raw exports, malformed
 * boxes and non-canonical JSON. Authentication of the encrypted content belongs to clients.
 */
export function validSnapshot(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_BYTES) return false;
  let v;
  const text = bytes.toString("utf8");
  try { v = JSON.parse(text); } catch { return false; }
  if (!exact(v, ["format", "version", "kind", "kdf", "keyId", "wrappedKey", "wrapAt", "payload", "updatedAt", "deviceId"])) return false;
  const k = v.kdf;
  return v.format === "pandora-vault" && v.version === 2 && v.kind === "sync" && base64(v.keyId, 9) &&
    iso(v.wrapAt) && iso(v.updatedAt) && typeof v.deviceId === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(v.deviceId) &&
    exact(k, ["alg", "m", "t", "p", "salt"]) && k.alg === "argon2id" && base64(k.salt, 16) &&
    nat(k.m, 19456, 1048576) && nat(k.t, 2, 12) && nat(k.p, 1, 4) &&
    box(v.wrappedKey) && base64(v.wrappedKey.ct, 48) && box(v.payload) &&
    ciphertext(v.payload.ct) && JSON.stringify(v) === text;
}

const makeTag = (revision, bytes) => '"p1-' + revision + "-" + sha(bytes) + '"';
const bodyView = (row) => Buffer.from(row.body.buffer, row.body.byteOffset, row.body.byteLength);
function checked(row) {
  if (!row) return row;
  if (!Number.isSafeInteger(row.revision) || row.revision < 1 || !(row.body instanceof Uint8Array) ||
      row.body.byteLength > MAX_BYTES || row.etag !== makeTag(row.revision, row.body)) throw new Error("copy_invalid");
  return row;
}

const SCHEMA = {
  devices: "CREATE TABLE devices (id TEXT PRIMARY KEY NOT NULL, digest TEXT NOT NULL UNIQUE, created TEXT NOT NULL) STRICT",
  snapshots: "CREATE TABLE snapshots (revision INTEGER PRIMARY KEY AUTOINCREMENT, etag TEXT UNIQUE NOT NULL, received TEXT NOT NULL, body BLOB NOT NULL) STRICT",
  copy_scope: "CREATE TABLE copy_scope (id INTEGER PRIMARY KEY CHECK(id=1), scope TEXT NOT NULL) STRICT",
};
const APPLICATION_ID = 0x50445631; // PDV1
const createTable = (key) => SCHEMA[key].replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ") + ";";

// An accidental --data path must not enable WAL in, or add tables to, another
// SQLite DB. Only look at schema metadata before accepting an existing file.
// Pre-release servers had the exact same tables but no application/version ID.
function checkIdentity(db, fresh) {
  const app = db.prepare("PRAGMA application_id").get().application_id;
  const version = db.prepare("PRAGMA user_version").get().user_version;
  const tables = db.prepare("SELECT name,sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 4").all();
  if (fresh && tables.length === 0 && app === 0 && version === 0) return;
  const known = (app === 0 && version === 0) || (app === APPLICATION_ID && version === 1);
  if (!known || !tables.some(t => t.name === "devices") || !tables.some(t => t.name === "snapshots") ||
      tables.some(t => !Object.hasOwn(SCHEMA, t.name) || t.sql !== SCHEMA[t.name])) throw new Error("wrong_database");
}

export function openStore(directory, { create = false, keep = 20 } = {}) {
  if (!nat(keep, 2, 500)) throw new Error("invalid_number");
  const path = join(directory, "vault.sqlite3");
  if (create) mkdirSync(directory, { mode: 0o700, recursive: true });
  const exists = existsSync(path);
  if (!create && !exists) throw new Error("not_initialized");
  if (exists && !lstatSync(path).isFile()) throw new Error("wrong_database");
  const db = new DatabaseSync(path, { allowExtension: false });
  try {
    return initialize(db, create, keep, !exists);
  } catch (error) {
    db.close();
    throw error;
  }
}

function initialize(db, create, keep, fresh) {
  db.exec("PRAGMA busy_timeout=4000; PRAGMA trusted_schema=OFF;");
  checkIdentity(db, fresh);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
  if (create) {
    db.exec("BEGIN IMMEDIATE;" + createTable("devices") + createTable("snapshots") +
      "PRAGMA application_id=" + APPLICATION_ID + "; PRAGMA user_version=1; COMMIT;");
  }
  const allowed = db.prepare("SELECT id FROM devices WHERE digest=?");
  // AUTOINCREMENT retains its high-water mark even when an older revision is
  // explicitly pruned. Never reuse a missing latest revision as a fresh head.
  const head = db.prepare(`
    SELECT s.revision, s.etag,
      (SELECT seq FROM sqlite_sequence WHERE name = 'snapshots') AS counter
    FROM (SELECT 1) LEFT JOIN snapshots s ON s.revision = (SELECT max(revision) FROM snapshots)
  `);
  const bodies = db.prepare("SELECT body,revision,etag FROM snapshots WHERE revision=?");
  const add = db.prepare("INSERT INTO snapshots(revision,etag,received,body) VALUES (?,?,?,?)");
  const trim = db.prepare("DELETE FROM snapshots WHERE revision <= ?");
  const latest = () => {
    const { revision, etag, counter } = head.get();
    if (revision == null && !counter) return null;
    if (!Number.isSafeInteger(revision) || revision < 1 || revision !== counter) throw new Error("copy_invalid");
    return { revision, etag };
  };
  const read = (id) => {
    if (id != null) return checked(bodies.get(id));
    const current = () => {
      const last = latest();
      if (!last) return null;
      const row = checked(bodies.get(last.revision));
      if (!row) throw new Error("copy_invalid");
      return row;
    };
    return db.isTransaction ? current() : transaction(false, current);
  };
  const authorized = (auth) => typeof auth === "string" && /^Bearer pdv1_[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/.test(auth) &&
    !!allowed.get(sha(auth.slice(7)));

  function transaction(write, fn) {
    db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec("ROLLBACK");
      throw error;
    }
  }

  function put(bytes, expected, authorization) {
    if (!validSnapshot(bytes)) return { status: 422 };
    return transaction(true, () => {
      // Re-check both the authorization and current revision inside the write lock.
      if (!authorized(authorization)) return { status: 401 };
      const last = latest();
      if ((last?.etag ?? null) !== expected) return { status: 412 };
      if (last) read(last.revision); // Don't rotate away recovery points on a damaged head.
      const revision = (last?.revision ?? 0) + 1;
      if (!Number.isSafeInteger(revision)) throw new Error("copy_invalid");
      const etag = makeTag(revision, bytes);
      add.run(revision, etag, new Date().toISOString(), bytes);
      if (read(revision)?.etag !== etag) throw new Error("copy_invalid");
      trim.run(revision - keep);
      return { status: last ? 204 : 201, revision, etag };
    });
  }

  function verify() {
    // Stable snapshot even while a separate process is serving requests.
    return transaction(false, () => {
      if (db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") throw new Error("copy_invalid");
      const revisions = db.prepare("SELECT revision FROM snapshots ORDER BY revision DESC").all();
      const newest = latest()?.revision ?? null;
      for (const [index, { revision }] of revisions.entries()) {
        const row = read(revision);
        if (!row || revision !== newest - index || !validSnapshot(bodyView(row))) throw new Error("copy_invalid");
      }
      return { checked: revisions.length, latest: newest, oldest: revisions.at(-1)?.revision ?? null };
    });
  }

  function backup(id, dir, retain) {
    if (!nat(retain, 1, 1000)) throw new Error("invalid_number");
    // One random non-secret archive namespace per database, never part of a sync response.
    // Lazily initialize it so earlier pre-release databases continue to work.
    db.exec(createTable("copy_scope"));
    db.prepare("INSERT OR IGNORE INTO copy_scope(id, scope) VALUES (1, ?)").run(randomBytes(12).toString("hex"));
    return transaction(true, () => {
      const scope = db.prepare("SELECT scope FROM copy_scope WHERE id=1").get()?.scope;
      if (typeof scope !== "string" || !/^[a-f0-9]{24}$/.test(scope)) throw new Error("copy_invalid");
      return writeCopy(read(id), dir, retain, scope);
    });
  }

  function issue() {
    const id = randomBytes(8).toString("hex");
    const token = "pdv1_" + id + "." + randomBytes(32).toString("base64url");
    db.prepare("INSERT INTO devices(id,digest,created) VALUES(?,?,?)").run(id, sha(token), new Date().toISOString());
    return token;
  }

  return {
    authorized, issue, put, read, verify, backup,
    health: () => { latest(); return true; },
    revoke: (id) => db.prepare("DELETE FROM devices WHERE id=?").run(id).changes,
    list: () => db.prepare("SELECT id,created FROM devices ORDER BY created").all(),
    history: () => db.prepare("SELECT revision, received, length(body) AS bytes FROM snapshots ORDER BY revision DESC").all(),
    close: () => db.close(),
  };
}

function syncDirectory(dir) {
  if (process.platform === "win32") return;
  const handle = openSync(dir, "r");
  try { fsyncSync(handle); } finally { closeSync(handle); }
}

// Confirm prior copies before counting them towards retention. Stream older
// data through a single bounded buffer; a replaced/edited archive belongs to
// the operator and never consumes a slot or becomes eligible for deletion.
function unchangedCopy(path, expected, buffer) {
  const initial = lstatSync(path, { bigint:true, throwIfNoEntry:false });
  if (!initial?.isFile() || initial.nlink !== 1n || initial.size > BigInt(MAX_BYTES)) return false;
  const same = s => !!s?.isFile() && s.dev === initial.dev && s.ino === initial.ino && s.nlink === 1n &&
    s.mtimeNs === initial.mtimeNs && s.ctimeNs === initial.ctimeNs && s.size === initial.size;
  let fd;
  try {
    fd = openSync(path, "r");
    if (!same(fstatSync(fd, { bigint:true }))) return false;
    const hash = createHash("sha256");
    let total = 0;
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      total += n;
      if (total > MAX_BYTES) return false;
      hash.update(buffer.subarray(0, n));
    }
    if (BigInt(total) !== initial.size || hash.digest("base64url") !== expected) return false;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  } finally { if (fd !== undefined) closeSync(fd); }
  return same(lstatSync(path, { bigint:true, throwIfNoEntry:false }));
}

function writeCopy(record, dir, retain, scope) {
  if (!record) throw new Error("absent_revision");
  const bytes = bodyView(record);
  if (!validSnapshot(bytes)) throw new Error("copy_invalid");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tag = new Date().toISOString().replace(/[-:.]/g, "");
  const prefix = "pandora-" + scope + "-";
  const digest = sha(bytes);
  const filename = prefix + tag + "-r" + record.revision + "-" + randomBytes(6).toString("hex") + "-" + digest + ".pdv";
  const final = join(dir, filename);
  const temp = final + ".tmp";
  const fd = openSync(temp, "wx", 0o600);
  let renamed = false;
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    if (sha(readFileSync(temp)) !== digest || existsSync(final)) throw new Error("copy_invalid");
    renameSync(temp, final);
    renamed = true;
    syncDirectory(dir);
    if (sha(readFileSync(final)) !== digest) throw new Error("copy_invalid");
  } finally {
    if (!renamed && existsSync(temp)) unlinkSync(temp);
  }
  // Keep private directories private. Never rotate an older-format, manually
  // changed or foreign-vault archive, even when a directory is shared.
  const pattern = /^\d{8}T\d{9}Z-r[1-9]\d*-[a-f0-9]{12}-([A-Za-z0-9_-]{43})\.pdv$/;
  const generated = readdirSync(dir, { withFileTypes: true })
    .filter(f => f.isFile() && f.name !== filename && f.name.startsWith(prefix) && pattern.test(f.name.slice(prefix.length)))
    .map(f => f.name).sort().reverse();
  if (generated.length >= retain) {
    let healthy = 1; // the file just written was checked above
    const buffer = Buffer.alloc(128 * 1024);
    for (const old of generated) {
      const file = join(dir, old);
      const expected = pattern.exec(old.slice(prefix.length))[1];
      if (!unchangedCopy(file, expected, buffer)) continue;
      if (++healthy > retain) unlinkSync(file);
    }
  }
  syncDirectory(dir);
  return filename;
}
