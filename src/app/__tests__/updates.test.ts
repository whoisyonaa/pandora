import { expect, it, vi } from "vitest";
import { checkForUpdate, PANDORA_GITHUB } from "../updates";
import type { HttpResponse } from "../../platform/types";

const root = PANDORA_GITHUB + "/releases";
const page = root + "/tag/v1.1.1";
function asset(name: string, url = root + "/download/v1.1.1/" + name) {
  return { name, state: "uploaded", browser_download_url: url };
}
function release(assets: unknown[], fields = {}): HttpResponse {
  return { status: 200, headers: {}, body: JSON.stringify({ tag_name: "v1.1.1", html_url: page, draft: false, prerelease: false, assets, ...fields }) };
}

it("checks only the official endpoint and uses platform asset versions, not the tag", async () => {
  const http = vi.fn(async () => release([asset("Pandora-Setup-1.1.0.exe"), asset("Pandora-Android-1.1.1.apk")]));
  expect(await checkForUpdate({ kind: "electron", version: "1.1.0-preview", http })).toEqual({ kind: "current" });
  expect(await checkForUpdate({ kind: "android", version: "1.1.0", http })).toMatchObject({ kind: "available", release: page, asset: { version: "1.1.1" } });
  expect(http).toHaveBeenCalledWith({ method: "GET", url: "https://api.github.com/repos/whoisyonaa/pandora/releases/latest", headers: { accept: "application/vnd.github+json" } });
});

it("orders releases numerically and never offers a downgrade", async () => {
  const http = async () => release([asset("Pandora-Setup-1.2.0.exe"), asset("Pandora-Setup-1.10.0.exe")]);
  expect(await checkForUpdate({ kind: "electron", version: "1.9.0", http })).toMatchObject({ kind: "available", asset: { version: "1.10.0" } });
  expect(await checkForUpdate({ kind: "electron", version: "1.11.0", http })).toEqual({ kind: "current" });
});

it("rejects unrelated URLs, incomplete and prerelease assets", async () => {
  const http = async () => release([
    asset("Pandora-Android-1.2.0.apk", "https://github.com.example.test/"),
    asset("Pandora-Android-1.2.0-beta.apk"), { ...asset("Pandora-Android-1.2.0.apk"), state: "new" },
    asset("Pandora-Setup-1.2.0.exe"),
  ]);
  expect(await checkForUpdate({ kind: "android", version: "1.1.1", http })).toEqual({ kind: "missing" });
});

it.each([{ draft: true }, { prerelease: true }, { tag_name: "../v1" }, { html_url: page + "?redirect=1" }])("rejects malformed or nonfinal releases", async fields => {
  const http = async () => release([asset("Pandora-Android-1.2.0.apk")], fields);
  expect(await checkForUpdate({ kind: "android", version: "1.1.1", http })).toEqual({ kind: "invalid" });
});

it("distinguishes rate limits from plain 403, missing releases, network failure and timeouts", async () => {
  const check = (status: number, headers: Record<string, string> = {}) => checkForUpdate({
    kind: "android", version: "1.1.1", http: async () => ({ status, headers, body: "" }),
  });
  expect(await check(429, { "Retry-After": "30" })).toMatchObject({ kind: "limited", retryAt: expect.any(Number) });
  expect(await check(403, { "X-RateLimit-Remaining": "0" })).toEqual({ kind: "limited" });
  expect(await check(403)).toEqual({ kind: "invalid" });
  expect(await check(404)).toEqual({ kind: "missing" });
  expect(await checkForUpdate({ kind: "android", version: "1.1.1", http: async () => { throw new Error(); } })).toEqual({ kind: "network" });
  expect(await checkForUpdate({ kind: "android", version: "1.1.1", http: () => new Promise(() => {}) }, 1)).toEqual({ kind: "timeout" });
});
