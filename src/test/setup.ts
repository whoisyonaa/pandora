import "@testing-library/jest-dom/vitest";
import { webcrypto } from "node:crypto";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}

if (typeof window !== "undefined") {
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        addListener: () => undefined,
        removeListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => undefined;
}

// Node 20 WebCrypto rejects ArrayBuffers created in the jsdom realm (test-only issue; Chromium is fine).
// Re-home every BufferSource into a Node Buffer before it reaches crypto.subtle.
if (typeof window !== "undefined") {
  const rehome = (v: unknown): unknown => {
    if (v instanceof ArrayBuffer || Object.prototype.toString.call(v) === "[object ArrayBuffer]") return Buffer.from(new Uint8Array(v as ArrayBuffer));
    if (ArrayBuffer.isView(v)) return Buffer.from(new Uint8Array((v as ArrayBufferView).buffer, (v as ArrayBufferView).byteOffset, (v as ArrayBufferView).byteLength));
    if (v && typeof v === "object" && !(v as { type?: string }).type && Object.getPrototypeOf(v) === Object.prototype) {
      return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, rehome(x)]));
    }
    return v;
  };
  const subtle = webcrypto.subtle;
  const wrapped = new Proxy(subtle, {
    get(target, prop) {
      const fn = (target as unknown as Record<string | symbol, unknown>)[prop];
      if (typeof fn !== "function") return fn;
      return (...args: unknown[]) => (fn as (...a: unknown[]) => unknown).apply(target, args.map(rehome));
    },
  });
  Object.defineProperty(globalThis, "crypto", {
    configurable: true,
    value: { getRandomValues: <T extends ArrayBufferView>(a: T) => webcrypto.getRandomValues(a as never) as T, randomUUID: () => webcrypto.randomUUID(), subtle: wrapped },
  });
}
