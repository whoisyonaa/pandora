export const nowIso = () => new Date().toISOString();

export function time(value: string | null | undefined): number {
  if (!value) return 0;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : 0;
}

/** A locally edited version must not sort before its known predecessor
 * when device clocks differ. At equal times the incremented rev wins.
 * Keep actual use/deletion times separate from this version-ordering stamp. */
export function versionTime(now: string, ...known: (string | undefined)[]) {
  let result = now;
  for (const prior of known) if (prior && time(prior) > time(result)) result = prior;
  return result;
}

export function daysSince(value: string | null | undefined, now = Date.now()): number {
  const t = time(value);
  return t ? Math.max(0, Math.floor((now - t) / 86_400_000)) : 0;
}
