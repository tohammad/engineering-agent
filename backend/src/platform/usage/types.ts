/** What a person declared an account may use. Providers do not tell the agent what is left, so these are the limits it warns against. */
export interface UsageLimits {
  dailyTokens?: number;
  monthlyTokens?: number;
  dailyCostUsd?: number;
  monthlyCostUsd?: number;
  dailyRuns?: number;
  monthlyRuns?: number;
}

/** An account's plan, as declared in accounts.yaml. */
export interface AccountPlan {
  /** Free text shown to people, such as "Claude Max 5x" or "Cursor Pro". */
  plan: string;
  limits: UsageLimits;
  /** The day of the month the plan's billing month starts on (1 to 28). The calendar month when 1. */
  monthStartsOn: number;
}

export interface UsageModel {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  webSearches: number;
}

/** One call to an agent: what it used. One per run call, whatever models it touched. */
export interface UsageEvent {
  /** The run's id. Recording the same run twice is one event. */
  id: string;
  at: string;
  accountId: string;
  engine: string;
  sessionId?: string;
  phase?: string;
  /** What the call was for: a story key, "pr:repo#12", "epic:ab12cd", and so on. */
  runKey?: string;
  applicationId?: string;
  models: Record<string, UsageModel>;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The agent's own estimate. Not a billing statement. */
  costUsd: number;
  durationMs?: number;
  /** True when the engine does not report tokens (Cursor): the call is counted as a run and nothing else. */
  unmetered?: boolean;
  failed?: boolean;
  /** Whose work it was (their email), taken from who the agent was acting as. Absent for work nobody signed in to start. */
  owner?: string;
}

/** One window of a subscription plan's own limit (the five-hour window, the weekly window), as the provider reports it. */
export interface PlanWindow {
  type: string;
  /** 0 to 100. */
  utilization?: number;
  resetsAt?: string;
  status?: "allowed" | "allowed_warning" | "rejected";
}

export interface PlanSnapshot {
  accountId: string;
  at: string;
  /** pro, max, team, enterprise, when the provider says. */
  subscription?: string;
  windows: PlanWindow[];
}

export type Level = "ok" | "warn" | "critical" | "exhausted";

export interface UsageThresholds {
  /** Percent of a limit at which people are warned. */
  warnAt: number;
  criticalAt: number;
  /** Warn when the day's limit will be reached within this many hours at the current pace. */
  dayLeadHours: number;
  /** Warn when the month's limit will be reached this many days or more before the month ends, at the current pace. */
  monthLeadDays: number;
}

export const defaultThresholds: UsageThresholds = { warnAt: 80, criticalAt: 95, dayLeadHours: 3, monthLeadDays: 3 };
