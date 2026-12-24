import { request } from "./client";

export interface RunWorktree {
  run: string;
  repositories: string[];
  sizeBytes: number;
  modifiedAt: string;
  active: boolean;
  removable: boolean;
  why?: string;
}

export interface WorkspaceApplication {
  id: string;
  name: string;
  root: string;
  totalBytes: number;
  runs: RunWorktree[];
}

export interface PurgeResult {
  results: Array<{ run: string; action: "removed" | "would remove" | "kept"; why?: string }>;
  freedBytes: number;
}

export const loadWorkspaces = (token: string) => request<{ applications: WorkspaceApplication[] }>("/api/workspaces", token);

export const purgeWorkspaces = (token: string, application: string, runs: string[]) =>
  request<PurgeResult>("/api/workspaces/purge", token, { method: "POST", body: JSON.stringify({ application, runs }) });
