import type { AgentConfig } from "../config/index.js";
import { accountBilling } from "../config/accounts.js";

import { UsageStore } from "./store.js";
import { Level, PlanSnapshot, UsageEvent } from "./types.js";
import { AccountStatus, Alert, Breakdown, Tally, addToTally, breakdownBy, buildAccountStatus, dailySeries, dayWindow, emptyTally, monthWindow, worse } from "./windows.js";

export interface UsageReport {
  at: string;
  timeZone: string;
  thresholds: { warnAt: number; criticalAt: number };
  enforce: "warn" | "block";
  level: Level;
  alerts: Alert[];
  accounts: AccountStatus[];
  /** What was used today and this month by all accounts together, grouped. */
  breakdown: { phase: Breakdown[]; story: Breakdown[]; model: Breakdown[]; application: Breakdown[] };
  series: Array<{ day: string; tokens: number; costUsd: number; runs: number }>;
  total: { day: Tally; month: Tally };
  /** Things a person should know about what is and is not measured. */
  notes: string[];
}

const modelRows = (events: UsageEvent[]): Breakdown[] => {
  const groups = new Map<string, Breakdown>();
  for (const event of events) {
    for (const [name, model] of Object.entries(event.models)) {
      const row = groups.get(name) ?? { key: name, tokens: 0, costUsd: 0, runs: 0 };
      row.tokens += model.inputTokens + model.outputTokens + model.cacheWriteTokens;
      row.costUsd += model.costUsd;
      row.runs += 1;
      groups.set(name, row);
    }
  }
  return [...groups.values()].sort((a, b) => b.costUsd - a.costUsd).slice(0, 8);
};

/** Everything the usage page and the warnings need, from the recorded events and the accounts' declared plans. */
export async function buildUsageReport(store: Pick<UsageStore, "since" | "plans">, config: Pick<AgentConfig, "accounts" | "usage">, now = new Date()): Promise<UsageReport> {
  const { timeZone, thresholds } = config.usage;
  const seriesFrom = new Date(dailySeries([], now, timeZone, 14)[0].day);
  const starts = [seriesFrom, ...config.accounts.map((account) => monthWindow(now, timeZone, account.usagePlan?.monthStartsOn).start), monthWindow(now, timeZone, 1).start];
  const from = new Date(Math.min(...starts.map((date) => date.getTime())));
  const [events, plans] = await Promise.all([store.since(from), store.plans()]);
  const accounts = config.accounts.map((account) => ({ ...buildAccountStatus({ accountId: account.id, engine: account.engine, plan: account.usagePlan, events, snapshot: plans.find((item: PlanSnapshot) => item.accountId === account.id), now, timeZone, thresholds }), billing: accountBilling(account) }));
  const day = dayWindow(now, timeZone);
  const month = monthWindow(now, timeZone, 1);
  const inMonth = events.filter((event) => Date.parse(event.at) >= month.start.getTime() && Date.parse(event.at) < month.end.getTime());
  const today = events.filter((event) => Date.parse(event.at) >= day.start.getTime() && Date.parse(event.at) < day.end.getTime());
  const sum = (list: UsageEvent[]) => list.reduce((total, event) => addToTally(total, event), emptyTally());
  const alerts = accounts.flatMap((item) => item.alerts).sort((a, b) => ["warn", "critical", "exhausted"].indexOf(b.level) - ["warn", "critical", "exhausted"].indexOf(a.level));
  const cursor = config.accounts.filter((account) => account.engine === "cursor");
  const notes = [
    "Tokens are input, output and cache writes. Cache reads are shown separately and are not counted, because providers charge them at a fraction.",
    "Claude's tokens and cost are what the Claude SDK reports for each call. The cost is an estimate, not a bill.",
    "Providers do not tell this agent how much of your quota is left. The daily and monthly limits are the ones declared for each account in accounts.yaml; the plan windows are the provider's own, read from Claude after each call.",
    ...(cursor.length ? [`Cursor does not report tokens to this agent, so ${cursor.map((account) => account.id).join(", ")} ${cursor.length === 1 ? "is" : "are"} counted in runs and time only. Set daily_runs or monthly_runs for ${cursor.length === 1 ? "it" : "them"} to be warned.`] : []),
    `Days and months are counted in ${timeZone}.`,
  ];
  return {
    at: now.toISOString(),
    timeZone,
    thresholds: { warnAt: thresholds.warnAt, criticalAt: thresholds.criticalAt },
    enforce: config.usage.enforce,
    level: accounts.reduce<Level>((level, item) => worse(level, item.level), "ok"),
    alerts,
    accounts,
    breakdown: { phase: breakdownBy(inMonth, (event) => event.phase), story: breakdownBy(inMonth, (event) => event.runKey, 10), model: modelRows(inMonth), application: breakdownBy(inMonth, (event) => event.applicationId, 6) },
    series: dailySeries(events, now, timeZone, 14),
    total: { day: sum(today), month: sum(inMonth) },
    notes,
  };
}

/** The part of a report the warning banner and the start box need. */
export function usageSummary(report: UsageReport) {
  return { at: report.at, level: report.level, enforce: report.enforce, alerts: report.alerts.slice(0, 6), accounts: report.accounts.map((item) => ({ id: item.accountId, level: item.level, plan: item.plan, alerts: item.alerts })) };
}

/**
 * Whether a run on this account may start. With enforce "block", an account that has used up a limit it declared, or whose
 * plan says it is full, is refused unless the person confirms. With "warn" nothing is refused: the alerts are shown.
 */
export function startCheck(report: UsageReport, accountId: string) {
  const account = report.accounts.find((item) => item.accountId === accountId);
  const alerts = account?.alerts ?? [];
  const exhausted = alerts.filter((alert) => alert.level === "exhausted");
  return { alerts, blocked: report.enforce === "block" && exhausted.length > 0, reason: exhausted.map((alert) => alert.detail).join(" ") };
}

/**
 * The usage store as one person sees it: only their own events, and none of the account-level plan windows, which come from whichever
 * subscription last reported and so could belong to someone else.
 */
export function usageStoreFor(store: UsageStore, owner: string): Pick<UsageStore, "since" | "plans"> {
  const mine = owner.trim().toLowerCase();
  return { since: async (from: Date) => (await store.since(from)).filter((event) => event.owner === mine), plans: async () => [] };
}

/** A tiny cache, so a page that polls does not read the month's events every time. */
export function cachedReport(store: UsageStore, config: Pick<AgentConfig, "accounts" | "usage">, ttlMs = 10_000) {
  let held: { at: number; report: Promise<UsageReport> } | undefined;
  return (fresh = false) => {
    if (!held || fresh || Date.now() - held.at > ttlMs) held = { at: Date.now(), report: buildUsageReport(store, config) };
    return held.report;
  };
}
