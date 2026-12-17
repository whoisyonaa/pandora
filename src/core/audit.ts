import { daysSince } from "./clock";
import { estimateStrength } from "./strength";
import type { Entry } from "./types";

export type AuditReport = {
  weak: Entry[];
  reused: Entry[][];
  old: Entry[];
  insecure: Entry[];
  total: number;
  issues: number;
};

export const OLD_AFTER_DAYS = 365;

function passwordChangedAt(e: Entry): string {
  return e.passwordHistory[0]?.changedAt ?? e.createdAt;
}

export function auditEntries(entries: Entry[]): AuditReport {
  const live = entries.filter((e) => !e.deletedAt && e.type === "login" && e.password);
  const groups = new Map<string, Entry[]>();
  for (const e of live) {
    const group = groups.get(e.password);
    if (group) group.push(e);
    else groups.set(e.password, [e]);
  }
  const bySecret = Array.from(groups.values());
  const weak = bySecret.filter((group) => estimateStrength(group[0]!.password).score <= 1).flat();
  const reused = bySecret.filter((g) => g.length > 1).sort((a, b) => b.length - a.length);
  const old = live.filter((e) => daysSince(passwordChangedAt(e)) > OLD_AFTER_DAYS);
  const insecure = live.filter((e) => /^http:\/\//i.test(e.url.trim()));
  const flagged = new Set([...weak, ...reused.flat(), ...old, ...insecure].map((e) => e.id));
  return { weak, reused, old, insecure, total: live.length, issues: flagged.size };
}
