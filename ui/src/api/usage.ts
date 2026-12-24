import { request } from "./client";

export type UsageLevel = "ok" | "warn" | "critical" | "exhausted";

export interface UsageAlert {
  level: Exclude<UsageLevel, "ok">;
  accountId: string;
  title: string;
  detail: string;
}

export interface UsageTally {
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  runs: number;
  unmetered: number;
}

export interface UsageLimitStatus {
  window: "day" | "month";
  metric: "tokens" | "costUsd" | "runs";
  used: number;
  limit: number;
  percent: number;
  level: UsageLevel;
  message: string;
}

export interface UsagePlanWindow {
  type: string;
  label: string;
  utilization?: number;
  resetsAt?: string;
  status?: string;
  level: UsageLevel;
  stale: boolean;
}

export interface UsageAccount {
  accountId: string;
  billing?: { mode: "api" | "subscription" | "none"; label: string; note: string; separateBilling: boolean };
  engine: string;
  plan?: string;
  subscription?: string;
  metered: boolean;
  day: { start: string; end: string; tally: UsageTally };
  month: { start: string; end: string; tally: UsageTally };
  limits: UsageLimitStatus[];
  planWindows: UsagePlanWindow[];
  planCheckedAt?: string;
  level: UsageLevel;
  alerts: UsageAlert[];
}

export interface UsageBreakdown {
  key: string;
  tokens: number;
  costUsd: number;
  runs: number;
}

export interface UsageReport {
  at: string;
  timeZone: string;
  thresholds: { warnAt: number; criticalAt: number };
  enforce: "warn" | "block";
  level: UsageLevel;
  alerts: UsageAlert[];
  accounts: UsageAccount[];
  breakdown: { phase: UsageBreakdown[]; story: UsageBreakdown[]; model: UsageBreakdown[]; application: UsageBreakdown[] };
  series: Array<{ day: string; tokens: number; costUsd: number; runs: number }>;
  total: { day: UsageTally; month: UsageTally };
  notes: string[];
}

export interface UsageSummary {
  at: string;
  level: UsageLevel;
  enforce: "warn" | "block";
  alerts: UsageAlert[];
  accounts: Array<{ id: string; level: UsageLevel; plan?: string; alerts: UsageAlert[] }>;
}

export function loadUsage(token: string, fresh = false) {
  return request<UsageReport>(`/api/usage${fresh ? "?fresh=1" : ""}`, token);
}

export function loadUsageStatus(token: string) {
  return request<UsageSummary>("/api/usage/status", token);
}
