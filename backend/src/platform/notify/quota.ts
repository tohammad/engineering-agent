import type { QuotaAlert } from "./cards.js";

const rank = { warn: 1, critical: 2, exhausted: 3 } as const;

/**
 * Which alerts are worth a message now: ones at or above the chosen level that are new, or have got worse since the last
 * look. An alert that goes away is forgotten, so it is announced again if it comes back (the next day, say).
 */
export function newQuotaAlerts(current: QuotaAlert[], seen: Map<string, number>, minLevel: keyof typeof rank): QuotaAlert[] {
  const fresh: QuotaAlert[] = [];
  const keys = new Set<string>();
  for (const alert of current) {
    const key = alert.title.replace(/\s+\d+%.*$/, "").replace(/\s+limit reached$/, "");
    keys.add(key);
    const before = seen.get(key) ?? 0;
    if (rank[alert.level] >= rank[minLevel] && rank[alert.level] > before) fresh.push(alert);
    seen.set(key, Math.max(rank[alert.level], before));
  }
  for (const key of [...seen.keys()]) if (!keys.has(key)) seen.delete(key);
  return fresh;
}
