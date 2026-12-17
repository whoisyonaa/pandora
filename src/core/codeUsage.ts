import { time } from "./clock";
import type { Entry, UsedCode, VaultDoc } from "./types";

/**
 * Restoring a copy or keeping both sides of a conflict creates a new entry ID,
 * but not a second usable recovery code. Stable random code IDs (never code
 * values or hashes of them) link the copies. Markers live inside the encrypted
 * document even after a record is permanently removed.
 */
export function usedCodes(...sources: Pick<VaultDoc, "entries" | "usedCodes">[]): Map<string, string> {
  const used = new Map<string, string>();
  const values = new Map<string, string>();
  const links = new Map<string, string>();
  // A code entered independently on two devices gets two random IDs. Merge
  // only explicit links for one account — never correlate values across sites.
  const root = (id: string) => {
    let cur = id;
    while (links.has(cur)) cur = links.get(cur)!;
    if (id !== cur) links.set(id, cur);
    return cur;
  };
  const register = (id: string, value: string) => {
    if (values.has(id) && values.get(id) !== value) throw new Error("В копиях расходятся значения одного резервного кода. Файл не изменён");
    values.set(id, value);
  };
  const mark = (id: string, at: string) => {
    const previous = used.get(id);
    if (!previous || time(at) < time(previous) || (time(at) === time(previous) && at < previous)) used.set(id, at);
  };
  for (const source of sources) {
    for (const marker of source.usedCodes ?? []) mark(marker.id, marker.at);
    for (const entry of source.entries) for (const code of entry.backupCodes ?? []) {
      register(code.id, code.value);
      for (const id of code.aliases ?? []) {
        register(id, code.value);
        const a = root(code.id), b = root(id);
        if (a !== b) links.set(a < b ? b : a, a < b ? a : b);
      }
      if (code.usedAt) mark(code.id, code.usedAt);
    }
  }
  if (links.size && used.size) {
    for (const [id, at] of used) mark(root(id), at);
    for (const id of links.keys()) {
      const at = used.get(root(id));
      if (at) mark(id, at);
    }
  }
  return used;
}

export function markers(used: ReadonlyMap<string, string>): Pick<VaultDoc, "usedCodes"> {
  if (!used.size) return {};
  const list: UsedCode[] = Array.from(used, ([id, at]) => ({ id, at }));
  return { usedCodes: list.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) };
}

export function applyMarks(entry: Entry, used: ReadonlyMap<string, string>): Entry {
  if (!entry.backupCodes?.length || !used.size) return entry;
  let changed = false;
  const backupCodes = entry.backupCodes.map((code) => {
    const at = used.get(code.id);
    if (!at || code.usedAt === at ||
        (code.usedAt && (time(code.usedAt) < time(at) || (time(code.usedAt) === time(at) && code.usedAt < at)))) return code;
    changed = true;
    return { ...code, usedAt: at };
  });
  return changed ? { ...entry, backupCodes } : entry;
}
