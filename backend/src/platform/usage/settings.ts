import { AccountPlan, UsageLimits, UsageThresholds, defaultThresholds } from "./types.js";
import { validTimeZone } from "./windows.js";

export interface UsageSettings {
  /** The time zone a "day" and a "month" are counted in. */
  timeZone: string;
  thresholds: UsageThresholds;
  /** warn: say so and carry on. block: refuse to start a run on an account that has used up a limit it declared, unless the person confirms. */
  enforce: "warn" | "block";
  /** How many days of use are kept. */
  retainDays: number;
}

const systemTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

const number = (value: unknown, where: string, min: number, max: number, fallback: number) => {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`${where} is "${value}". Use a number from ${min} to ${max}.`);
  return n;
};

/** `usage:` in agent.yaml. Every mistake is an error, so a typo cannot quietly turn a warning off. */
export function normalizeUsageSettings(raw: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv = process.env): UsageSettings {
  const where = "agent.yaml usage";
  const zone = String(raw?.timezone ?? env.TZ ?? "").trim() || systemTimeZone();
  if (!validTimeZone(zone)) throw new Error(`${where}.timezone is "${zone}", which is not a time zone. Use a name such as Asia/Kolkata or America/New_York.`);
  const warnAt = number(raw?.warn_at, `${where}.warn_at`, 1, 99, defaultThresholds.warnAt);
  const criticalAt = number(raw?.critical_at, `${where}.critical_at`, 2, 100, defaultThresholds.criticalAt);
  if (criticalAt <= warnAt) throw new Error(`${where}.critical_at (${criticalAt}) must be higher than warn_at (${warnAt}).`);
  const enforce = String(raw?.enforce ?? "warn").trim().toLowerCase();
  if (enforce !== "warn" && enforce !== "block") throw new Error(`${where}.enforce is "${enforce}". Use warn or block.`);
  return {
    timeZone: zone,
    thresholds: { warnAt, criticalAt, dayLeadHours: number(raw?.day_lead_hours, `${where}.day_lead_hours`, 0, 24, defaultThresholds.dayLeadHours), monthLeadDays: number(raw?.month_lead_days, `${where}.month_lead_days`, 0, 31, defaultThresholds.monthLeadDays) },
    enforce,
    retainDays: number(raw?.retain_days, `${where}.retain_days`, 35, 1100, 400),
  };
}

const limitKeys: Array<[string, keyof UsageLimits]> = [
  ["daily_tokens", "dailyTokens"], ["monthly_tokens", "monthlyTokens"], ["daily_cost_usd", "dailyCostUsd"], ["monthly_cost_usd", "monthlyCostUsd"], ["daily_runs", "dailyRuns"], ["monthly_runs", "monthlyRuns"],
];

/** An account's `plan`, `limits` and `month_starts_on` in accounts.yaml. Returns nothing for an account that declares none of them. */
export function normalizeAccountPlan(raw: { plan?: unknown; limits?: unknown; month_starts_on?: unknown } | undefined, accountId: string): AccountPlan | undefined {
  if (!raw || (raw.plan === undefined && raw.limits === undefined && raw.month_starts_on === undefined)) return undefined;
  const where = `accounts.yaml account "${accountId}"`;
  const limits: UsageLimits = {};
  const given = (raw.limits ?? {}) as Record<string, unknown>;
  if (typeof raw.limits !== "undefined" && (typeof raw.limits !== "object" || raw.limits === null || Array.isArray(raw.limits))) throw new Error(`${where} limits must be a list of names and numbers, such as daily_tokens: 5000000.`);
  for (const name of Object.keys(given)) if (!limitKeys.some(([key]) => key === name)) throw new Error(`${where} limits has "${name}". Use ${limitKeys.map(([key]) => key).join(", ")}.`);
  for (const [key, field] of limitKeys) {
    if (given[key] === undefined || given[key] === null || given[key] === "") continue;
    const value = Number(String(given[key]).replace(/[,_\s]/g, ""));
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${where} limits.${key} is "${given[key]}". Use a number above zero.`);
    limits[field] = value;
  }
  const startsOn = raw.month_starts_on === undefined ? 1 : Number(raw.month_starts_on);
  if (!Number.isInteger(startsOn) || startsOn < 1 || startsOn > 28) throw new Error(`${where} month_starts_on is "${raw.month_starts_on}". Use a day of the month from 1 to 28, the day your plan's month starts.`);
  return { plan: String(raw.plan ?? "").trim(), limits, monthStartsOn: startsOn };
}
