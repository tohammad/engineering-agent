import { request } from "./client";

export interface EpicRunRecord {
  epicKey: string;
  applicationId: string;
  owner?: string;
  base: string;
  exclude: string[];
  deploy?: boolean;
  /** base: every pull request goes into the run's base. previous: into the branch of the story before, moved to the base once that one is merged. */
  prInto?: "base" | "previous";
  state: "active" | "paused" | "finished";
  released: Record<string, string>;
  message?: string;
  startedAt: string;
  updatedAt: string;
}

export interface EpicRunStory {
  key: string;
  summary: string;
  jiraStatus: string;
  status: "pending" | "running" | "stuck" | "delivered" | "done";
  reason?: string;
  /** The story's own branch, which its pull request comes from. */
  branch?: string;
  released?: string;
  pullRequests: string[];
  merged: boolean;
  retargeted: boolean;
}

export interface EpicRunView {
  run: EpicRunRecord;
  chain: EpicRunStory[];
  leftOut: Array<{ key: string; reason: string }>;
}

export const loadEpicRun = (token: string, epic: string) => request<EpicRunView>(`/api/epic-runs/${encodeURIComponent(epic)}`, token);
export const startEpicRun = (token: string, application: string, epic: string, base: string, exclude: string, deploy: boolean, prInto: "base" | "previous") =>
  request<EpicRunView>("/api/epic-runs", token, { method: "POST", body: JSON.stringify({ application, epic, base, exclude, deploy, prInto }) });
export const setEpicRunState = (token: string, epic: string, action: "pause" | "resume") => request<{ run: EpicRunRecord }>(`/api/epic-runs/${encodeURIComponent(epic)}/${action}`, token, { method: "POST" });
