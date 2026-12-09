export const nowIso = () => new Date().toISOString();

export function time(value: string | null | undefined): number {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

export function daysSince(value: string | null | undefined, now = Date.now()): number {
  const t = time(value);
  return t ? Math.max(0, Math.floor((now - t) / 86_400_000)) : 0;
}
