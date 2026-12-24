import { request } from "./client";

export type AdhocStatus = "running" | "ready" | "pushed" | "nothing" | "failed" | "discarded";

export interface AdhocRecord {
  id: string;
  applicationId: string;
  repository: string;
  branch: string;
  request: string;
  status: AdhocStatus;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  summary?: string;
  diffStat?: string;
  diff?: string;
  diffCut?: boolean;
  commit?: string;
  pushedBy?: string;
  error?: string;
  issueKey?: string;
  deployment?: { environment: string; state: "running" | "done" | "failed"; lines: string[]; error?: string };
  log: string[];
}

export const loadAdhocList = (token: string) => request<{ items: AdhocRecord[] }>("/api/adhoc", token);
export const loadAdhoc = (token: string, id: string) => request<AdhocRecord>(`/api/adhoc/${id}`, token);
export const loadAdhocBranches = (token: string, application: string, repository: string) =>
  request<{ branches: Array<{ name: string; pushAllowed: boolean }>; pushBranches: string[] }>(`/api/adhoc/branches?app=${encodeURIComponent(application)}&repository=${encodeURIComponent(repository)}`, token);
export const startAdhoc = (token: string, body: { application: string; repository: string; branch: string; request: string }) => request<AdhocRecord>("/api/adhoc", token, { method: "POST", body: JSON.stringify(body) });
export const approveAdhoc = (token: string, id: string) => request<AdhocRecord>(`/api/adhoc/${id}/approve`, token, { method: "POST", body: "{}" });
export const discardAdhoc = (token: string, id: string) => request<AdhocRecord>(`/api/adhoc/${id}/discard`, token, { method: "POST", body: "{}" });
