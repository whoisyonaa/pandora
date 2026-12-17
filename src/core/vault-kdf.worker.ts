import { computeDigest, type Derivation } from "./kdf-engine";

// This module is served as a local asset, never embedded into a document.
if (typeof document !== "undefined") throw new Error("Dedicated worker required");
const port = globalThis as unknown as {
  onmessage: ((e: MessageEvent<Derivation>) => void) | null;
  postMessage(value: unknown, transfer?: Transferable[]): void;
};

port.onmessage = async ({ data }) => {
  port.onmessage = null;
  let raw: Uint8Array | undefined;
  let output: Uint8Array | undefined;
  try {
    raw = await computeDigest(data);
    // Never transfer a larger backing store than the expected 32 bytes.
    output = Uint8Array.from(raw);
    raw.fill(0);
    data.password.fill(0);
    port.postMessage(output, [output.buffer as ArrayBuffer]);
  } catch {
    port.postMessage("failed");
  } finally {
    if (output?.byteLength) output.fill(0);
    if (raw?.byteLength) raw.fill(0);
    if (data.password.byteLength) data.password.fill(0);
  }
};
port.postMessage("ready");
