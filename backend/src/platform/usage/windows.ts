import { AccountPlan, Level, PlanSnapshot, PlanWindow, UsageEvent, UsageLimits, UsageThresholds } from "./types.js";

// Pure: no clock, no I/O. Everything takes `now` and a time zone, so it can be tested exactly.

const HOUR = 3_600_000;
const DAY = 86_400_000;

function parts(date: Date, timeZone: string) {
  const formatted = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(date);
  const get = (type: string) => Number(formatted.find((item) => item.type === type)!.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour") % 24, minute: get("minute"), second: get("second") };
}

/** How far ahead of UTC the zone is at this instant, in minutes. */
function offsetMinutes(date: Date, timeZone: string) {
  const local = parts(date, timeZone);
  return Math.round((Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) - Math.floor(date.getTime() / 1000) * 1000) / 60_000);
}

/** The instant a wall-clock time is in a zone. Day and month overflow roll over (day 32 is the 1st of the next month). */
export function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string) {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const first = guess - offsetMinutes(new Date(guess), timeZone) * 60_000;
  // Across a daylight saving change the offset at the guess and at the answer differ, so it is checked once more.
  return new Date(guess - offsetMinutes(new Date(first), timeZone) * 60_000);
}

export const validTimeZone = (timeZone: string) => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
};

/** The start of the day `now` falls in, and the start of the next. */
export function dayWindow(now: Date, timeZone: string) {
  const { year, month, day } = parts(now, timeZone);
  return { start: zonedToUtc(year, month, day, 0, 0, timeZone), end: zonedToUtc(year, month, day + 1, 0, 0, timeZone) };
}

/** The plan's billing month `now` falls in: from the `startsOn`th day to the same day of the next month. */
export function monthWindow(now: Date, timeZone: string, startsOn = 1) {
  const day = Math.min(28, Math.max(1, Math.round(startsOn)));
  const { year, month, day: today } = parts(now, timeZone);
  const startMonth = today >= day ? month : month - 1;
  return { start: zonedToUtc(year, startMonth, day, 0, 0, timeZone), end: zonedToUtc(year, startMonth + 1, day, 0, 0, timeZone) };
}

export interface Tally {
  /** Input, output and cache writes. Cache reads are shown apart, because providers charge them at a fraction. */
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  runs: number;
  /** Calls the engine reported no tokens for. */
  unmetered: number;
}

export const emptyTally = (): Tally => ({ tokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, runs: 0, unmetered: 0 });

export function addToTally(tally: Tally, event: UsageEvent) {
  tally.inputTokens += event.inputTokens;
  tally.outputTokens += event.outputTokens;
  tally.cacheReadTokens += event.cacheReadTokens;
  tally.cacheWriteTokens += event.cacheWriteTokens;
  tally.tokens += event.inputTokens + event.outputTokens + event.cacheWriteTokens;
  tally.costUsd += event.costUsd;
  tally.runs += 1;
  if (event.unmetered) tally.unmetered += 1;
  return tally;
}

/** What the events that fall in [from, to) used. */
export function tally(events: UsageEvent[], from: Date, to: Date) {
  const total = emptyTally();
  for (const event of events) {
    const at = Date.parse(event.at);
    if (at >= from.getTime() && at < to.getTime()) addToTally(total, event);
  }
  return total;
}

export function levelFor(percent: number, thresholds: UsageThresholds): Level {
  if (percent >= 100) return "exhausted";
  if (percent >= thresholds.criticalAt) return "critical";
  if (percent >= thresholds.warnAt) return "warn";
  return "ok";
}

const order: Level[] = ["ok", "warn", "critical", "exhausted"];
export const worse = (a: Level, b: Level) => (order.indexOf(a) >= order.indexOf(b) ? a : b);

export type Metric = "tokens" | "costUsd" | "runs";

const metricOf = (event: UsageEvent, metric: Metric) => (metric === "tokens" ? event.inputTokens + event.outputTokens + event.cacheWriteTokens : metric === "costUsd" ? event.costUsd : 1);

/** How fast a metric has been used lately, per hour: over the last `hours`, or since the first call in that time if it began later (at least half an hour, so one burst is not a rate). */
export function pacePerHour(events: UsageEvent[], metric: Metric, now: Date, hours = 3) {
  const from = now.getTime() - hours * HOUR;
  const recent = events.filter((event) => Date.parse(event.at) >= from && Date.parse(event.at) <= now.getTime());
  if (recent.length === 0) return 0;
  const first = Math.min(...recent.map((event) => Date.parse(event.at)));
  const span = Math.max(0.5, Math.min(hours, (now.getTime() - first) / HOUR));
  return recent.reduce((sum, event) => sum + metricOf(event, metric), 0) / span;
}

export interface LimitStatus {
  metric: Metric;
  window: "day" | "month";
  used: number;
  limit: number;
  percent: number;
  level: Level;
  /** When it will be reached at the current pace, if before the window ends. */
  exhaustsAt?: string;
  /** What to say, in a sentence. */
  message: string;
}

const money = (value: number) => `$${value >= 100 ? Math.round(value).toLocaleString("en-US") : value.toFixed(2)}`;
/** A number the way a person says it: 4.5K tokens, 1.9M tokens, $380, 12 runs. */
export function formatMetric(metric: Metric, value: number) {
  if (metric === "costUsd") return money(value);
  if (metric === "runs") return `${Math.round(value).toLocaleString("en-US")}`;
  if (value >= 10_000_000) return `${Math.round(value / 1_000_000)}M`;
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${Math.round(value / 1000).toLocaleString("en-US")}K`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
  return `${Math.round(value)}`;
}
const metricName: Record<Metric, string> = { tokens: "tokens", costUsd: "spend", runs: "runs" };

const clock = (date: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, hour: "numeric", minute: "2-digit" }).format(date);
const calendar = (date: Date, timeZone: string) => new Intl.DateTimeFormat("en-US", { timeZone, month: "short", day: "numeric" }).format(date);

/** One limit against what has been used, with when it will run out at the current pace, and whether that is soon enough to warn about. */
export function evaluateLimit(input: { metric: Metric; window: "day" | "month"; used: number; limit: number; events: UsageEvent[]; start: Date; end: Date; now: Date; timeZone: string; thresholds: UsageThresholds }): LimitStatus {
  const { metric, window, used, limit, events, start, end, now, timeZone, thresholds } = input;
  const percent = limit > 0 ? (used / limit) * 100 : 0;
  let level = levelFor(percent, thresholds);
  let exhaustsAt: Date | undefined;
  let projection = "";
  if (limit > 0 && used < limit) {
    if (window === "day") {
      const pace = pacePerHour(events, metric, now);
      if (pace > 0) {
        const hoursLeft = (limit - used) / pace;
        const reaches = new Date(now.getTime() + hoursLeft * HOUR);
        if (reaches < end) {
          exhaustsAt = reaches;
          projection = ` At the pace of the last few hours you will reach it around ${clock(reaches, timeZone)}.`;
          if (hoursLeft <= thresholds.dayLeadHours) level = worse(level, "warn");
        }
      }
    } else {
      const elapsed = Math.max(1, (now.getTime() - start.getTime()) / DAY);
      const perDay = used / elapsed;
      if (perDay > 0) {
        const reaches = new Date(start.getTime() + (limit / perDay) * DAY);
        if (reaches < end) {
          exhaustsAt = reaches;
          const early = (end.getTime() - reaches.getTime()) / DAY;
          projection = ` On the pace so far you will use all of it around ${calendar(reaches, timeZone)}, ${Math.round(early)} ${Math.round(early) === 1 ? "day" : "days"} before it resets.`;
          if (early >= thresholds.monthLeadDays) level = worse(level, "warn");
        }
      }
    }
  }
  const lead = `${window === "day" ? "Today" : "This month"}, ${formatMetric(metric, used)} of ${formatMetric(metric, limit)} ${metricName[metric]} used (${Math.floor(percent)}%).`;
  const message = level === "exhausted" ? `${window === "day" ? "Today's" : "This month's"} ${metricName[metric]} limit is used up (${formatMetric(metric, used)} of ${formatMetric(metric, limit)}).` : `${lead}${projection}`;
  return { metric, window, used, limit, percent, level, ...(exhaustsAt ? { exhaustsAt: exhaustsAt.toISOString() } : {}), message };
}

export interface PlanWindowStatus extends PlanWindow {
  label: string;
  level: Level;
  /** The window has ended since this was read, so the number is no longer true. */
  stale: boolean;
}

const planLabels: Record<string, string> = { five_hour: "5-hour window", seven_day: "7-day window", seven_day_opus: "7-day window (Opus)", seven_day_sonnet: "7-day window (Sonnet)", seven_day_oauth_apps: "7-day window (apps)", seven_day_overage_included: "7-day window", overage: "Extra usage" };

/** A subscription plan's own windows, as the provider last reported them, with the same warning levels. A window that has ended since is marked stale, not shown as full. */
export function planWindowStatuses(snapshot: PlanSnapshot | undefined, now: Date, thresholds: UsageThresholds): PlanWindowStatus[] {
  if (!snapshot) return [];
  return snapshot.windows.map((window) => {
    const stale = Boolean(window.resetsAt && Date.parse(window.resetsAt) <= now.getTime());
    const percent = window.utilization ?? 0;
    const level: Level = stale ? "ok" : window.status === "rejected" ? "exhausted" : worse(levelFor(percent, thresholds), window.status === "allowed_warning" ? "warn" : "ok");
    return { ...window, label: planLabels[window.type] ?? window.type.replace(/_/g, " "), level, stale };
  });
}

export interface Alert {
  level: Exclude<Level, "ok">;
  accountId: string;
  title: string;
  detail: string;
}

export interface AccountStatus {
  accountId: string;
  /** How this account is paid for, so the page can say when use is billed on its own. */
  billing?: { mode: "api" | "subscription" | "none"; label: string; note: string; separateBilling: boolean };
  engine: string;
  plan: string;
  subscription?: string;
  /** False for an engine that reports no tokens (Cursor): only runs are counted. */
  metered: boolean;
  day: { start: string; end: string; tally: Tally };
  month: { start: string; end: string; tally: Tally };
  limits: LimitStatus[];
  planWindows: PlanWindowStatus[];
  planCheckedAt?: string;
  level: Level;
  alerts: Alert[];
}

const limitRows: Array<[keyof UsageLimits, Metric, "day" | "month"]> = [
  ["dailyTokens", "tokens", "day"], ["monthlyTokens", "tokens", "month"], ["dailyCostUsd", "costUsd", "day"], ["monthlyCostUsd", "costUsd", "month"], ["dailyRuns", "runs", "day"], ["monthlyRuns", "runs", "month"],
];

/** Everything about one account: today and this month against the declared limits, the plan's own windows, and what to warn about. */
export function buildAccountStatus(input: { accountId: string; engine: string; plan?: AccountPlan; events: UsageEvent[]; snapshot?: PlanSnapshot; now: Date; timeZone: string; thresholds: UsageThresholds }): AccountStatus {
  const { accountId, engine, events, snapshot, now, timeZone, thresholds } = input;
  const plan = input.plan ?? { plan: "", limits: {}, monthStartsOn: 1 };
  const mine = events.filter((event) => event.accountId === accountId);
  const day = dayWindow(now, timeZone);
  const month = monthWindow(now, timeZone, plan.monthStartsOn);
  const dayTally = tally(mine, day.start, day.end);
  const monthTally = tally(mine, month.start, month.end);
  const limits: LimitStatus[] = [];
  for (const [key, metric, window] of limitRows) {
    const limit = plan.limits[key];
    if (!limit || limit <= 0) continue;
    const span = window === "day" ? day : month;
    const used = (window === "day" ? dayTally : monthTally)[metric];
    limits.push(evaluateLimit({ metric, window, used, limit, events: mine.filter((event) => Date.parse(event.at) >= span.start.getTime()), start: span.start, end: span.end, now, timeZone, thresholds }));
  }
  const planWindows = planWindowStatuses(snapshot, now, thresholds);
  let level: Level = "ok";
  const alerts: Alert[] = [];
  for (const limit of limits) {
    level = worse(level, limit.level);
    if (limit.level !== "ok") alerts.push({ level: limit.level, accountId, title: `${accountId}: ${limit.window === "day" ? "daily" : "monthly"} ${metricName[limit.metric]} ${limit.level === "exhausted" ? "limit reached" : `${Math.floor(limit.percent)}% used`}`, detail: limit.message });
  }
  for (const window of planWindows) {
    level = worse(level, window.level);
    if (window.level !== "ok") alerts.push({ level: window.level as Alert["level"], accountId, title: `${accountId}: ${window.label} ${window.level === "exhausted" ? "limit reached" : `${Math.floor(window.utilization ?? 0)}% used`}`, detail: `The ${snapshot?.subscription ? `${snapshot.subscription} plan's ` : "plan's "}${window.label} is ${window.level === "exhausted" ? "full" : `${Math.floor(window.utilization ?? 0)}% used`}${window.resetsAt ? `; it resets around ${clock(new Date(window.resetsAt), timeZone)} on ${calendar(new Date(window.resetsAt), timeZone)}` : ""}.` });
  }
  alerts.sort((a, b) => order.indexOf(b.level) - order.indexOf(a.level));
  return { accountId, engine, plan: plan.plan, ...(snapshot?.subscription ? { subscription: snapshot.subscription } : {}), metered: engine !== "cursor", day: { start: day.start.toISOString(), end: day.end.toISOString(), tally: dayTally }, month: { start: month.start.toISOString(), end: month.end.toISOString(), tally: monthTally }, limits, planWindows, ...(snapshot ? { planCheckedAt: snapshot.at } : {}), level, alerts };
}

export interface Breakdown {
  key: string;
  tokens: number;
  costUsd: number;
  runs: number;
}

/** What was used, grouped by something about each call (its phase, its story, its model). Biggest first. */
export function breakdownBy(events: UsageEvent[], pick: (event: UsageEvent) => string | undefined, limit = 12): Breakdown[] {
  const groups = new Map<string, Breakdown>();
  for (const event of events) {
    const key = pick(event) || "other";
    const row = groups.get(key) ?? { key, tokens: 0, costUsd: 0, runs: 0 };
    row.tokens += event.inputTokens + event.outputTokens + event.cacheWriteTokens;
    row.costUsd += event.costUsd;
    row.runs += 1;
    groups.set(key, row);
  }
  return [...groups.values()].sort((a, b) => b.costUsd - a.costUsd || b.tokens - a.tokens).slice(0, limit);
}

/** Tokens and spend for each of the last `days` days, oldest first, for a small chart. */
export function dailySeries(events: UsageEvent[], now: Date, timeZone: string, days = 14) {
  const out: Array<{ day: string; tokens: number; costUsd: number; runs: number }> = [];
  const today = dayWindow(now, timeZone).start;
  for (let back = days - 1; back >= 0; back -= 1) {
    const local = parts(today, timeZone);
    const start = zonedToUtc(local.year, local.month, local.day - back, 0, 0, timeZone);
    const end = zonedToUtc(local.year, local.month, local.day - back + 1, 0, 0, timeZone);
    const total = tally(events, start, end);
    out.push({ day: start.toISOString(), tokens: total.tokens, costUsd: total.costUsd, runs: total.runs });
  }
  return out;
}
