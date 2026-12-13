import type { UsageEvent } from "./types.js";

export interface StoryCost {
  runs: number;
  tokens: number;
  costUsd: number;
  /** What each stage used, the dearest first. */
  byStage: Array<{ phase: string; runs: number; tokens: number; costUsd: number }>;
  /** True when some of it was a run shared with other stories and split between them. */
  shared: boolean;
  /** Calls whose cost the engine does not report (Cursor): counted as runs only. */
  unmetered: number;
  /** How the accounts that did this work are paid for: billed per token, part of a subscription, or both. */
  billing: "api" | "subscription" | "mixed" | "unknown";
}

const tokensOf = (event: UsageEvent) => event.inputTokens + event.outputTokens + event.cacheWriteTokens;

/**
 * What the agent used on each story: its own runs, and a share of any run that covered several stories at once (a key like "A-1+A-2"), split
 * equally. Only keys asked for are returned; a story with nothing recorded is left out. Cost is the SDK's estimate, not a bill.
 */
export function costByStory(events: UsageEvent[], keys: string[], billingOf: (accountId: string) => "api" | "subscription" | "none" = () => "none"): Record<string, StoryCost> {
  const wanted = new Set(keys);
  const out: Record<string, StoryCost> = {};
  const modes = new Map<string, Set<string>>();
  for (const event of events) {
    const covered = (event.runKey ?? "").split("+").filter(Boolean);
    const mine = covered.filter((key) => wanted.has(key));
    if (!mine.length) continue;
    for (const key of mine) {
      const row = (out[key] ??= { runs: 0, tokens: 0, costUsd: 0, byStage: [], shared: false, unmetered: 0, billing: "unknown" });
      (modes.get(key) ?? modes.set(key, new Set()).get(key)!).add(billingOf(event.accountId));
      const share = 1 / covered.length;
      if (covered.length > 1) row.shared = true;
      row.runs += 1;
      if (event.unmetered) {
        row.unmetered += 1;
        continue;
      }
      row.tokens += tokensOf(event) * share;
      row.costUsd += event.costUsd * share;
      const phase = event.phase ?? "other";
      const stage = row.byStage.find((item) => item.phase === phase) ?? (row.byStage[row.byStage.push({ phase, runs: 0, tokens: 0, costUsd: 0 }) - 1]);
      stage.runs += 1;
      stage.tokens += tokensOf(event) * share;
      stage.costUsd += event.costUsd * share;
    }
  }
  for (const [key, row] of Object.entries(out)) {
    const seen = [...(modes.get(key) ?? [])].filter((mode) => mode === "api" || mode === "subscription");
    row.billing = seen.length === 0 ? "unknown" : seen.length === 2 ? "mixed" : (seen[0] as "api" | "subscription");
    row.byStage.sort((a, b) => b.costUsd - a.costUsd);
    row.tokens = Math.round(row.tokens);
    for (const stage of row.byStage) stage.tokens = Math.round(stage.tokens);
  }
  return out;
}
