#!/usr/bin/env node
import { parseArgs } from "node:util";
import { resolve, join } from "node:path";
import { once } from "node:events";
import { openStore } from "./store.mjs";
import { createServer } from "./http.mjs";

process.umask(0o077);
const log = (event) => console.log(JSON.stringify(event));
const usage = `Pandora Local Server 1
  node server.mjs init      [--data DIR]
  node server.mjs issue     [--data DIR]
  node server.mjs devices   [--data DIR]
  node server.mjs revoke    --id DEVICE_ID [--data DIR]
  node server.mjs revisions [--data DIR]
  node server.mjs verify    [--data DIR]
  node server.mjs backup    [--out DIR] [--revision N] [--retain 14] [--data DIR]
  node server.mjs serve     [--host 127.0.0.1] [--port 8787] [--cert PATH --key PATH] [--keep 20] [--data DIR]
`;

function number(value, min, max) {
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) throw new Error("invalid_number");
  return Number(value);
}

async function main() {
  const { values, positionals, tokens } = parseArgs({ allowPositionals: true, strict: true, tokens: true,
    options: Object.fromEntries(["data", "host", "port", "cert", "key", "keep", "id", "out", "retain", "revision"].map((k) => [k, { type: "string" }])) });
  const [command] = positionals;
  if (!command || command === "help") { console.log(usage); return; }
  const options = {
    init: [], issue: [], devices: [], revisions: [], verify: [], revoke: ["id"],
    backup: ["out", "revision", "retain"], serve: ["host", "port", "cert", "key", "keep"],
  };
  if (positionals.length !== 1 || !Object.hasOwn(options, command)) throw new Error("invalid_command");
  // Never issue a token or rotate a copy if a repeated path or misplaced flag
  // makes the operator's intended target ambiguous.
  const permitted = new Set(["data", ...options[command]]);
  for (const token of tokens) {
    if (token.kind === "option" && (!permitted.delete(token.name) || !token.value?.trim())) throw new Error("invalid_option");
  }
  const dir = resolve(values.data ?? "./data");
  const keep = number(values.keep ?? "20", 2, 500);
  const store = openStore(dir, { create: command === "init", keep });
  let live = false;
  try {
    switch (command) {
      case "init": return log({ event: "ready", protocol: 1 });
      case "issue": return console.log(store.issue()); // Explicit CLI output only; never part of service logs.
      case "devices": return log(store.list());
      case "revisions": return log(store.history());
      case "verify": return log({ event: "verified", ...store.verify() });
      case "revoke": {
        if (!/^[a-f0-9]{16}$/.test(values.id ?? "")) throw new Error("invalid_id");
        if (!store.revoke(values.id)) throw new Error("unknown_id");
        return log({ event: "revoked" });
      }
      case "backup": {
        const revision = values.revision ? number(values.revision, 1, Number.MAX_SAFE_INTEGER) : undefined;
        const name = store.backup(revision, resolve(values.out ?? join(dir, "backups")), number(values.retain ?? "14", 1, 1000));
        return log({ event: "backup_ready", name });
      }
      case "serve": {
        const host = values.host ?? "127.0.0.1";
        const port = number(values.port ?? "8787", 0, 65535);
        const server = createServer(store, { host, cert: values.cert, key: values.key, log });
        server.listen(port, host);
        await once(server, "listening");
        live = true;
        log({ event: "listening", host, port: server.address().port, tls: !!values.cert });
        server.on("error", () => log({ event: "transport_error" }));
        let stopping = false;
        const shutdown = () => {
          if (stopping) return;
          stopping = true;
          server.close(() => { store.close(); log({ event: "closed" }); });
          const timeout = setTimeout(() => server.closeAllConnections(), 10_000);
          timeout.unref();
        };
        process.once("SIGTERM", shutdown);
        process.once("SIGINT", shutdown);
      }
    }
  } finally { if (!live) store.close(); }
}

main().catch((error) => {
  const known = ["not_initialized", "wrong_database", "invalid_command", "invalid_option", "invalid_number", "tls_required", "invalid_host", "invalid_id", "unknown_id", "copy_invalid", "absent_revision"];
  const code = String(error.code).startsWith("ERR_PARSE_ARGS_") ? "invalid_option" : known.includes(error.message) ? error.message : ["EADDRINUSE", "EACCES", "ENOENT", "ENOSPC"].includes(error.code) ? error.code : "configuration_or_storage_error";
  // No raw exceptions, paths, request lines, credentials or snapshots in logs.
  console.error(JSON.stringify({ error: code }));
  process.exitCode = 1;
});
