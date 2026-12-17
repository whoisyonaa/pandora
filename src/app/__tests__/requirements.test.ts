import { describe, expect, it } from "vitest";
import { runtimeReady } from "../requirements";

function supported() {
  class TestElement extends HTMLElement {}
  Object.defineProperty(TestElement.prototype, "inert", { value: false });
  return { crypto, structuredClone, TextEncoder, TextDecoder, WebAssembly, HTMLElement: TestElement, isSecureContext: true };
}

describe("startup requirements", () => {
  it("accepts native Crypto and an available WebAssembly engine", async () => {
    expect(await runtimeReady(supported())).toBe(true);
  });

  it("declines unavailable interfaces without falling back to another algorithm", async () => {
    for (const patch of [
      { isSecureContext: false }, { crypto: undefined }, { crypto: { subtle: undefined } },
      { WebAssembly: undefined }, { structuredClone: undefined }, { TextDecoder: undefined },
      { WebAssembly: { Module: class { constructor() { throw new Error("disabled by policy"); } } } },
    ]) {
      expect(await runtimeReady({ ...supported(), ...patch } as unknown as ReturnType<typeof supported>)).toBe(false);
    }
  });
});
