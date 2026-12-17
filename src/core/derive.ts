import { computeDigest, type Derivation } from "./kdf-engine";

let queue = Promise.resolve();
let generation = 0;
let cancelCurrent: (() => void) | undefined;
const cancelled = () => new Error("Вычисление отменено при блокировке хранилища");
const failed = () => new Error("Не удалось завершить вычисление ключа. Повторите вход");

/** Stop any active job, then reject earlier requests waiting for memory. */
export function cancelDerivations() {
  generation++;
  cancelCurrent?.();
}

/** null means worker startup failed BEFORE any secret was transferred.
 * Once sent, a failure is terminal and cannot start another KDF operation. */
async function runOffThread(job: Derivation): Promise<Uint8Array | null> {
  if (typeof Worker !== "function") return null;
  let worker: Worker;
  try {
    worker = new Worker(new URL("./vault-kdf.worker.ts", import.meta.url), { type:"module", name:"Pandora" });
  } catch { return null; }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  try {
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      let transferred = false;
      const interrupted = () => {
        closed = true;
        if (transferred) reject(failed());
        else resolve(null);
      };
      cancelCurrent = () => { closed = true; reject(cancelled()); };
      timer = setTimeout(interrupted, 3_000);
      worker.onerror = e => { e.preventDefault(); interrupted(); };
      worker.onmessageerror = interrupted;
      worker.onmessage = ({data}) => {
        if (closed) {
          if (data instanceof Uint8Array && data.byteLength) data.fill(0);
          return;
        }
        if (!transferred && data === "ready") {
          clearTimeout(timer);
          timer = setTimeout(interrupted, 180_000);
          transferred = true;
          try { worker.postMessage(job, [job.password.buffer as ArrayBuffer]); }
          catch { reject(failed()); }
          return;
        }
        if (transferred && data instanceof Uint8Array && data.length === 32 && data.buffer.byteLength === 32) {
          closed = true;
          resolve(data);
        } else {
          if (data instanceof Uint8Array && data.byteLength) data.fill(0);
          interrupted();
        }
      };
    });
  } finally {
    closed = true;
    clearTimeout(timer);
    cancelCurrent = undefined;
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
    worker.terminate();
  }
}

/** At most one memory-intensive job per renderer, including the fallback.
 * The fallback is exactly the same Argon2id call, with unchanged cost. */
export async function deriveDigest(job: Derivation): Promise<Uint8Array> {
  const current = generation;
  const result = queue.then(async () => {
    if (current !== generation) throw cancelled();
    const value = await runOffThread(job);
    if (current !== generation) {
      value?.fill(0);
      throw cancelled();
    }
    const hash = value ?? await computeDigest(job);
    if (current !== generation) {
      hash.fill(0);
      throw cancelled();
    }
    return hash;
  });
  queue = result.then(() => undefined, () => undefined);
  try { return await result; }
  finally { if (job.password.byteLength) job.password.fill(0); }
}
