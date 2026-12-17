"use strict";
/** Offline verification of the actual production worker using synthetic inputs.
 * The Android instrumentation fixture checks the same public known answer. */
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomBytes, timingSafeEqual } = require("node:crypto");
const { Worker: NodeWorker, parentPort, isMainThread } = require("node:worker_threads");
const { pathToFileURL } = require("node:url");
const fs = require("node:fs");
const path = require("node:path");

function workerAsset() {
  const dir = path.resolve(__dirname, "../dist/assets");
  const assets = fs.readdirSync(dir).filter(v => /^vault-kdf[.]worker-[a-zA-Z0-9_-]+[.]js$/.test(v));
  assert.equal(assets.length, 1, "Missing or duplicate local KDF worker");
  const file = path.join(dir, assets[0]);
  assert.equal(fs.realpathSync(file), file);
  return file;
}

async function verifyBrowser(name) {
  const worker = new Worker(new URL("./assets/" + name, document.baseURI), { type:"module" });
  let timer;
  try {
    const bytes = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Worker timed out")), 20000);
      worker.onerror = () => reject(new Error("Worker unavailable"));
      let sent = false;
      worker.onmessage = ({data}) => {
        if (data === "ready" && !sent) {
          sent = true;
          const password = new TextEncoder().encode("Pandora KDF diagnostic / 1");
          worker.postMessage({ password, m:19456, t:2, p:1, salt:"AAECAwQFBgcICQoLDA0ODw==" }, [password.buffer]);
          if (password.byteLength !== 0) reject(new Error("No transfer"));
        } else if (sent && data instanceof Uint8Array && data.length === 32) resolve(data);
        else reject(new Error("Unexpected reply"));
      };
    });
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    bytes.fill(0);
    return Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") ===
      "9bead3f927936c0aefc176b8c584af8bd4ce2b239432af839cbf936ebc2f5253";
  } finally { clearTimeout(timer); worker.terminate(); }
}

async function check(m, t, p) {
  const { argon2id } = require("hash-wasm");
  const password = new TextEncoder().encode("Test material / Ё / 37");
  const salt = randomBytes(16);
  const expected = await argon2id({ password, salt, memorySize:m, iterations:t, parallelism:p, hashLength:32, outputType:"binary" });
  const instance = new NodeWorker(__filename);
  const watchdog = setTimeout(() => { void instance.terminate(); }, 45_000);
  let ticks = 0;
  const tick = setInterval(() => ticks++, 10);
  try {
    const read = () => Promise.race([
      once(instance, "message").then(([message]) => message),
      once(instance, "exit").then(() => { throw new Error("Worker exited early"); }),
    ]);
    assert.equal(await read(), "ready");
    ticks = 0;
    const pending = read();
    const start = performance.now();
    instance.postMessage({ password, m, t, p, salt:salt.toString("base64") }, [password.buffer]);
    assert.equal(password.byteLength, 0, "The source buffer must detach");
    const answer = await pending;
    const elapsed = Math.round(performance.now() - start);
    assert(answer instanceof Uint8Array && answer.byteLength === 32 && timingSafeEqual(answer, expected), "Worker differs from the original KDF");
    answer.fill(0);
    console.log("PASS production worker:", m, "KiB,", t, "iterations,", p, "lanes,", elapsed, "ms,", ticks, "parent 10-ms ticks");
  } finally {
    expected.fill(0);
    if (password.byteLength) password.fill(0);
    clearTimeout(watchdog);
    clearInterval(tick);
    await instance.terminate();
  }
}

async function run() {
  if (!isMainThread) {
    // Provide just the message-port surface used by the dedicated Web Worker.
    globalThis.self = globalThis;
    globalThis.postMessage = (value, transfers) => parentPort.postMessage(value, transfers);
    parentPort.on("message", (data) => globalThis.onmessage?.({ data }));
    await import(pathToFileURL(workerAsset()).href);
    return;
  }
  await check(19 * 1024, 2, 1);
  await check(64 * 1024, 3, 1);
  await check(32 * 1024, 2, 2);
}

module.exports = { workerAsset, verifyBrowser };
if (require.main === module) run().catch(() => {
  console.error("Worker verification failed. No input or derived material logged.");
  process.exitCode = 1;
  if (!isMainThread) parentPort.close();
});
