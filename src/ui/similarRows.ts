/** Number visually identical labels without ever using a password, note or
 *  code. Positions are scoped to the supplied set; invoking this on a subset
 *  must not reveal how many other accounts exist. Only parse expensive
 *  subtitles for title collisions. Ordering is independent of display sort. */
export function similarRows<T extends { id: string; title: string; createdAt: string }>(
  entries: readonly T[], subtitle?: (entry: T) => string,
) {
  const clean = (s: string) => s.normalize("NFC").trim().replace(/\s+/gu, " ");
  const titles = new Map<string, T | T[]>();
  const labels = new Map<string, { position: number; count: number }>();
  for (const entry of entries) {
    const title = clean(entry.title);
    const previous = titles.get(title);
    if (Array.isArray(previous)) previous.push(entry);
    else titles.set(title, previous ? [previous, entry] : entry);
  }
  for (const group of titles.values()) {
    if (!Array.isArray(group)) continue;
    const bySubtitle = new Map<string, T[]>();
    for (const e of group) {
      const sub = subtitle ? clean(subtitle(e)) : "";
      const same = bySubtitle.get(sub);
      if (same) same.push(e);
      else bySubtitle.set(sub, [e]);
    }
    for (const rows of bySubtitle.values()) {
      if (rows.length < 2) continue;
      rows.sort((a, b) => {
        const time = Date.parse(a.createdAt) - Date.parse(b.createdAt);
        return time || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      });
      rows.forEach((row, i) => labels.set(row.id, { position: i + 1, count: rows.length }));
    }
  }
  return labels;
}
