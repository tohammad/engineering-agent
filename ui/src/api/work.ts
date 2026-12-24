import { request } from "./client";

export type WorkKind = "run" | "review" | "refine" | "epic" | "adhoc" | "data" | "audit" | "timesheet";

export interface WorkSlot {
  id: string;
  kind: WorkKind;
  title: string;
  owner?: string;
  queuedAt: string;
  startedAt?: string;
}

export interface WorkItem {
  id: string;
  kind: WorkKind;
  title: string;
  status: "queued" | "running" | "waiting" | "done" | "failed";
  stage?: string;
  startedAt?: string;
  finishedAt?: string;
  queuePosition?: number;
  owner?: string;
  view: string;
  ref?: string;
}

export interface WorkSnapshot {
  queue: { limit: number; running: WorkSlot[]; queued: Array<WorkSlot & { position: number }>; typical: Partial<Record<WorkKind, number>> };
  items: WorkItem[];
}

export const loadWork = (token: string) => request<WorkSnapshot>("/api/work", token);
export const cancelWork = (token: string, id: string) => request<{ cancelled: boolean }>("/api/work/cancel", token, { method: "POST", body: JSON.stringify({ id }) });
