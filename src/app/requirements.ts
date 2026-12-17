/** Fail before importing the store or opening a file. No crypto fallback. */
type Engine = Pick<typeof globalThis,
  "isSecureContext" | "crypto" | "WebAssembly" | "TextEncoder" | "TextDecoder" | "HTMLElement" | "structuredClone">;

export async function runtimeReady(engine: Engine = globalThis): Promise<boolean> {
  try {
    if (!engine.isSecureContext || typeof engine.structuredClone !== "function" ||
        !engine.HTMLElement?.prototype || !("inert" in engine.HTMLElement.prototype) ||
        typeof engine.TextEncoder !== "function" || typeof engine.TextDecoder !== "function" ||
        typeof engine.crypto?.getRandomValues !== "function" || typeof engine.crypto?.randomUUID !== "function" ||
        typeof engine.WebAssembly?.Module !== "function") return false;
    const subtle = engine.crypto.subtle;
    if (!subtle || typeof subtle.importKey !== "function" || typeof subtle.encrypt !== "function" ||
        typeof subtle.decrypt !== "function" || typeof subtle.deriveBits !== "function") return false;
    // Empty module: ensure WebAssembly is permitted by this origin's CSP.
    new engine.WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]));
    return (await subtle.digest("SHA-256", new Uint8Array(0))).byteLength === 32;
  } catch { return false; }
}
