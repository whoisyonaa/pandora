import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VaultKey, unwrapVaultKey, wrapVaultKey } from "../crypto";
import { lock } from "../../app/store";

const fixture = "Test entry · e\u0301";
const params = { m:19456, t:2, p:1 };
type Mode = "normal" | "unavailable" | "abort" | "bad-output" | "hold" | "pause";
let mode: Mode;
const instances: Harness[] = [];

// Only this adapter is simulated. The built worker also runs independently
// against the original implementation in scripts/test-vault-worker.cjs.
class Harness {
  onmessage?: (e: {data:unknown}) => void;
  onmessageerror?: () => void;
  onerror?: (e: { preventDefault():void }) => void;
  cancelled = false;
  ready = false;
  submitted = false;
  detached = false;
  normalized = false;
  minimal = false;
  output?: Uint8Array;
  constructor() {
    instances.push(this);
    queueMicrotask(() => {
      if (mode === "pause") return;
      if (mode === "unavailable") this.onerror?.({ preventDefault() {} });
      else { this.ready = true; this.onmessage?.({ data:"ready" }); }
    });
  }
  postMessage(job: { password:Uint8Array; m:number; t:number; p:number; salt:string }, transfer: ArrayBuffer[]) {
    this.submitted = true;
    const worker = structuredClone(job, {transfer});
    this.detached = job.password.byteLength === 0;
    this.normalized = new TextDecoder().decode(worker.password) === fixture.normalize("NFC");
    this.minimal = this.ready && Object.keys(worker).sort().join() === "m,p,password,salt,t" &&
      worker.m === params.m && worker.t === params.t && worker.p === params.p && atob(worker.salt).length === 16;
    worker.password.fill(0);
    queueMicrotask(() => {
      if (mode === "hold") return;
      if (mode === "abort") return this.onerror?.({ preventDefault() {} });
      this.output = crypto.getRandomValues(new Uint8Array(mode === "bad-output" ? 24 : 32));
      this.onmessage?.({data:this.output});
    });
  }
  terminate() { this.cancelled = true; }
}

beforeEach(() => { instances.length = 0; mode = "normal"; vi.stubGlobal("Worker", Harness); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("single-use password derivation", () => {
  it("waits for readiness, transfers only the normalized input and parameters, and wipes the result", async () => {
    const key = VaultKey.generate();
    try {
      await wrapVaultKey(key, fixture, params);
      expect(instances.length).toBe(1);
      const w = instances[0]!;
      expect(w.submitted && w.detached && w.minimal && w.normalized && w.cancelled).toBe(true);
      expect(w.output?.every(x => x===0)).toBe(true);
    } finally { key.destroy(); }
  });

  it("uses the identical local Argon2id path only if startup failed before transfer", async () => {
    mode = "unavailable";
    const key = VaultKey.generate();
    try {
      const wrap = await wrapVaultKey(key, fixture, params);
      expect(instances.length).toBe(1);
      expect(instances[0]?.cancelled && !instances[0]?.submitted).toBe(true);
      vi.stubGlobal("Worker", undefined);
      const opened = await unwrapVaultKey(wrap, fixture.normalize("NFC"));
      try { expect(opened.keyId).toBe(key.keyId); } finally { opened.destroy(); }
    } finally { key.destroy(); }
  });

  it.each(["abort","bad-output"] as const)("never repeats or downgrades work after transfer (%s)", async fault => {
    mode = fault;
    const key = VaultKey.generate();
    try {
      await expect(wrapVaultKey(key, fixture, params)).rejects.toThrow(/вычислен|обработ/i);
      expect(instances.length).toBe(1);
      expect(instances[0]?.cancelled).toBe(true);
      expect(instances[0]?.output?.some(x => x !== 0) ?? false).toBe(false);
    } finally { key.destroy(); }
  });

  it("discards a late startup message when the vault locked before transfer", async () => {
    mode = "pause";
    const key = VaultKey.generate();
    const result = Promise.allSettled([wrapVaultKey(key,fixture,params)]);
    try {
      await vi.waitFor(() => expect(instances.length).toBe(1));
      const first = instances[0]!;
      const late = first.onmessage!;
      const closing = lock();
      late({data:"ready"});
      await closing;
      expect((await result)[0]?.status).toBe("rejected");
      expect(first.submitted).toBe(false);
      expect(first.cancelled).toBe(true);
    } finally { key.destroy(); }
  });

  it("runs one memory-heavy job at a time and releases both active and queued work on lock", async () => {
    mode = "hold";
    const key = VaultKey.generate();
    const results = Promise.allSettled([wrapVaultKey(key, fixture, params), wrapVaultKey(key, fixture, params)]);
    try {
      await vi.waitFor(() => expect(instances.length).toBe(1));
      await lock();
      expect((await results).map(x => x.status)).toEqual(["rejected","rejected"]);
      expect(instances.length).toBe(1);
      expect(instances[0]?.cancelled).toBe(true);
      mode = "normal";
      await wrapVaultKey(key, fixture, params);
      expect(instances.length).toBe(2);
    } finally { key.destroy(); }
  });
});
