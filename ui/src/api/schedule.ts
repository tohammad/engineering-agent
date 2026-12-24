import { request } from "./client";

export type ScheduleKind = "story" | "investigate" | "resolve" | "review";

export interface ScheduledRun {
  id: string;
  /** What it is for. A schedule from before this existed is a story. */
  kind: ScheduleKind;
  createdAt: string;
  runAt: string;
  keys: string[];
  status: "scheduled" | "started" | "failed" | "cancelled";
  startedAt?: string;
  runIds?: string[];
  error?: string;
  notes: string;
  deploy: string;
}

export function loadSchedules(token: string) {
  return request<{ schedules: ScheduledRun[]; now: string }>("/api/schedules", token);
}

/** Starts a run later. The body is a run request, as startRun takes it, and "at" is an ISO time. */
export function createSchedule(token: string, body: Record<string, unknown> & { at: string }) {
  return request<ScheduledRun>("/api/schedules", token, { method: "POST", body: JSON.stringify(body) });
}

export function cancelSchedule(token: string, id: string) {
  return request<ScheduledRun>(`/api/schedules?id=${encodeURIComponent(id)}`, token, { method: "DELETE" });
}
