const ALLOWED = /^data:image\/(png|jpeg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=]+$/;

/** Keeps only small inline images. Remote URLs are dropped: loading them leaks which sites are in the vault. */
export function normalizeIcon(value: string | null | undefined): string | null {
  if (!value) return null;
  return ALLOWED.test(value) && value.length <= 400_000 ? value : null;
}

export function hostOf(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return "";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Returns a safe http(s) URL to open in the browser, or null. Blocks javascript:, file:, etc. */
export function openableUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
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
