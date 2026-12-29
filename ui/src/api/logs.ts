import { request } from "./client";

export interface LogCatalogEntry {
  provider: "cloudwatch" | "datadog" | "none";
  ready: boolean;
  region: string;
  credentialHint: string;
  environments: Array<{ id: string; label: string; groups: string[]; prefix: string; query?: string; ready: boolean }>;
  services?: Array<{ id: string; label: string }>;
}

export type LogView = "all" | "error" | "warn" | "memory" | "gateway_timeout" | "security";

export interface LogHit {
  timestamp: string;
  group: string;
  stream: string;
  message: string;
  level: "error" | "warn" | "info";
  signals: Array<"memory" | "gateway_timeout" | "security">;
  service?: string;
  serviceId?: string;
  codes?: string[];
  signature?: string;
  pod?: string;
  fields?: Array<{ name: string; value: string }>;
}

export interface LogSearchResult {
  provider: "cloudwatch" | "datadog";
  environment: string;
  view: LogView;
  minutes: number;
  groups: string[];
  events: LogHit[];
  truncated: boolean;
  summary?: string;
}

export type LogBugMode = "investigate" | "debug" | "fix";

export interface LogBug {
  application: string;
  mode: LogBugMode;
  title: string;
  environment: string;
  provider: string;
  count: number;
  firstSeen: string;
  lastSeen: string;
  services: string[];
  codes: string[];
  lines: string[];
  note: string;
}

/** Saves a failure found in the logs as a bug, and says how to start the run that works on it. */
export function createLogBug(token: string, bug: LogBug) {
  return request<{ id: string; only: string; notes: string }>("/api/logs/bug", token, { method: "POST", body: JSON.stringify(bug) });
}

export function searchLogs(
  token: string,
  query: { app: string; env: string; view: string; minutes: number; q: string; groups: string[]; services: string[]; codes: string[] }
) {
  const params = new URLSearchParams({ app: query.app, env: query.env, view: query.view, minutes: String(query.minutes) });
  if (query.q) params.set("q", query.q);
  if (query.groups.length) params.set("groups", query.groups.join(","));
  if (query.services.length) params.set("services", query.services.join(","));
  if (query.codes.length) params.set("codes", query.codes.join(","));
  return request<LogSearchResult>(`/api/logs?${params}`, token);
}
