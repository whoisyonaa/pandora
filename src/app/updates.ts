import type { Platform } from "../platform/types";

export const PANDORA_GITHUB = "https://github.com/whoisyonaa/pandora";
const releases = PANDORA_GITHUB + "/releases";
const api = "https://api.github.com/repos/whoisyonaa/pandora/releases/latest";

type Transport = Pick<Platform, "kind" | "version" | "http">;
type Version = [number, number, number];
type Asset = { name: string; version: string };
export type UpdateStatus =
  | { kind: "available"; release: string; asset: Asset }
  | { kind: "current" }
  | { kind: "limited"; retryAt?: number }
  | { kind: "missing" | "network" | "timeout" | "invalid" | "unsupported" };

function readVersion(text: string): Version | undefined {
  if (text !== text.trim() || !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(text)) return;
  const [major = 0, minor = 0, patch = 0] = text.split(".").map(Number);
  return [major, minor, patch];
}
function cmp(a: Version, b: Version) {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export async function checkForUpdate(platform: Transport, timeoutMs = 15_000): Promise<UpdateStatus> {
  if (platform.kind === "web") return { kind: "unsupported" };
  const installed = readVersion(platform.version.replace(/-preview$/, ""));
  if (!installed) return { kind: "unsupported" };
  let cancelTimer: (() => void) | undefined;
  try {
    const response = await Promise.race([
      platform.http({ method: "GET", url: api, headers: { accept: "application/vnd.github+json" } }),
      new Promise<undefined>(done => {
        const timer = setTimeout(done, timeoutMs);
        cancelTimer = () => clearTimeout(timer);
      }),
    ]);
    if (!response) return { kind: "timeout" };
    const readHeader = (name: string) => Object.entries(response.headers).find(([key]) => key.toLowerCase() === name)?.[1].trim();
    const retry = readHeader("retry-after");
    if (response.status === 429 || (response.status === 403 && (retry || readHeader("x-ratelimit-remaining") === "0"))) {
      const now = Date.now();
      const reset = readHeader("x-ratelimit-reset");
      const delay = retry && /^\d{1,8}$/.test(retry) ? now + Number(retry) * 1000 : retry ? Date.parse(retry) : 0;
      const epoch = reset && /^\d{1,10}$/.test(reset) ? Number(reset) * 1000 : 0;
      const retryAt = Math.max(Number.isFinite(delay) ? delay : 0, epoch);
      return retryAt > now ? { kind: "limited", retryAt } : { kind: "limited" };
    }
    if (response.status === 404) return { kind: "missing" };
    if (response.status !== 200 || response.body.length > 1_000_000) return { kind: "invalid" };
    return inspectRelease(response.body, platform.kind, installed);
  } catch {
    return { kind: "network" };
  } finally {
    cancelTimer?.();
  }
}

function inspectRelease(body: string, platform: "android" | "electron", installed: Version): UpdateStatus {
  let data: unknown;
  try { data = JSON.parse(body); } catch { return { kind: "invalid" }; }
  if (!record(data) || data.draft !== false || data.prerelease !== false || !Array.isArray(data.assets)) return { kind: "invalid" };
  const tag = data.tag_name;
  if (typeof tag !== "string" || tag !== tag.trim() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(tag)) return { kind: "invalid" };
  const release = releases + "/tag/" + tag;
  if (data.html_url !== release) return { kind: "invalid" };
  const prefix = platform === "android" ? "Pandora-Android-" : "Pandora-Setup-";
  const suffix = platform === "android" ? ".apk" : ".exe";
  let selected: { asset: Asset; version: Version } | undefined;
  for (const item of data.assets) {
    if (!record(item) || item.state !== "uploaded" || typeof item.name !== "string") continue;
    const name = item.name;
    if (!name.startsWith(prefix) || !name.endsWith(suffix)) continue;
    const text = name.slice(prefix.length, -suffix.length);
    const version = readVersion(text);
    if (!version || item.browser_download_url !== releases + "/download/" + tag + "/" + name) continue;
    if (!selected || cmp(version, selected.version) > 0) selected = { asset: { name, version: text }, version };
  }
  if (!selected) return { kind: "missing" };
  return cmp(selected.version, installed) > 0 ? { kind: "available", release, asset: selected.asset } : { kind: "current" };
}
