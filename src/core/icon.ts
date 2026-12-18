const ALLOWED = /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;

export function normalizeIcon(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.length <= 400_000 && ALLOWED.test(value) ? value : null;
}

/** One parser for the editor, external links, domain rules, search and native favicon requests. */
export function website(value: string): URL | null {
  const raw = value.trim();
  if (!raw || raw.length > 2_000 || /[\u0000-\u001f\u007f\\]/.test(raw) || raw.startsWith("/")) return null;
  const absolute = /^https?:\/\//i.test(raw);
  if (!absolute && /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/?#:]+:\d+(?:[/?#]|$)/.test(raw)) return null;
  try {
    const parsed = new URL(absolute ? raw : "https://" + raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (parsed.username || parsed.password || !parsed.hostname || parsed.hostname.length > 253) return null;
    if (!parsed.hostname.startsWith("[") && !parsed.hostname.replace(/\.$/, "").split(".").every((label) => /^(?!-)[a-z0-9-]{1,63}(?<!-)$/.test(label))) return null;
    return parsed;
  } catch { return null; }
}

export function exactHost(value: string): string {
  return website(value)?.hostname.replace(/\.$/, "") ?? "";
}

export function hostOf(value: string): string {
  return exactHost(value).replace(/^www\./, "");
}

export function openableUrl(value: string): string | null {
  return website(value)?.toString() ?? null;
}

/** Return a DNS host and nothing else. Native adapters also reject non-public DNS results before connecting. */
export function faviconHost(value: string): string | null {
  const url = website(value);
  if (!url || url.port) return null;
  const host = exactHost(value);
  if (!host.includes(".") || host.includes(":") || /^\d+(?:\.\d+){3}$/.test(host)) return null;
  if (/(?:^|\.)(?:localhost|local|internal|lan|home|corp|private|localdomain|test|invalid|example|onion|arpa|alt)$/i.test(host)) return null;
  return host;
}

export async function loadFavicon(value: string, fetchIcon: ((host: string) => Promise<string | null>) | undefined) {
  const host = faviconHost(value);
  if (!host || !fetchIcon) return null;
  try {
    const image = await fetchIcon(host);
    if (image || host.split(".").length !== 2 || host.startsWith("www.")) return normalizeIcon(image);
    // Some apex domains redirect to www. Never follow a server-supplied URL.
    const alternate = faviconHost("www." + host);
    return alternate ? normalizeIcon(await fetchIcon(alternate)) : null;
  } catch { return null; }
}

/** Stable hue for a monogram tile. */
export function hueFor(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h) % 360;
}

export function monogram(title: string, url: string): string {
  const source = title.trim() || hostOf(url) || "?";
  const ch = Array.from(source)[0] ?? "?";
  return ch.toUpperCase();
}
