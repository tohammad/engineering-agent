import { request } from "./client";

export interface VerifyFinding {
  rule: string;
  severity: "error" | "warning";
  selector: string;
  message: string;
  text: string;
  viewport: string;
  theme: string;
}

export interface VerifyFacts {
  environment: string;
  page: string;
  rounds: Array<{ number: number; errors: number; warnings: number; fixed: number; introduced: number; files: number; said?: string }>;
  before: VerifyFinding[];
  after: VerifyFinding[];
  files: Array<{ repository: string; path: string; status: string }>;
  reverted: string[];
  checks: Array<{ label: string; before: string; after: string }>;
  pictures: Array<{ name: string; before?: string; after?: string }>;
  stoppedBecause: string;
  fatal?: string;
}

export interface VerifyStep {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  detail?: string;
  startedAt?: string;
  endedAt?: string;
}

export type VerifyStatus = "running" | "ready" | "report" | "nothing" | "left" | "committed" | "pushed" | "failed" | "discarded";
export type VerifyDelivery = "ask" | "pull-request" | "push" | "commit" | "leave";
export type VerifyWorkspace = "worktree" | "checkout";

export interface UiVerifyRecord {
  id: string;
  applicationId: string;
  environment: string;
  targets: string[];
  base: string;
  branch: string;
  page: string;
  issueKey?: string;
  workspace: VerifyWorkspace;
  delivery: VerifyDelivery;
  branches?: Record<string, string>;
  reportOnly: boolean;
  awaitingOtp?: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  status: VerifyStatus;
  stage?: string;
  steps: VerifyStep[];
  progress: number;
  live?: string[];
  log: string[];
  facts?: VerifyFacts;
  pullRequests?: Array<{ repository: string; url: string; manual?: boolean }>;
  error?: string;
}

export interface UiVerifyInfo {
  applications: Array<{ id: string; name: string; baseBranches: string[]; restrictBase: boolean; environments: Array<{ id: string; label: string; url: string; served: boolean }>; checkouts: Array<{ repository: string; branch: string; dirty: number }>; targets: Array<{ id: string; name: string; served: boolean }>; viewports: Array<{ name: string; width: number }>; themes: string[]; fixRounds: number }>;
  items: UiVerifyRecord[];
}

export interface StartUiVerify {
  application: string;
  environment: string;
  targets: string[];
  base: string;
  page: string;
  story: string;
  issueKey: string;
  email: string;
  password: string;
  totpSecret: string;
  workspace: VerifyWorkspace;
  delivery: VerifyDelivery;
  reportOnly: boolean;
}

export const loadUiVerifies = (token: string) => request<UiVerifyInfo>("/api/ui-verify", token);
export const loadUiVerify = (token: string, id: string) => request<UiVerifyRecord>(`/api/ui-verify/${id}`, token);
export const loadUiVerifyReport = (token: string, id: string) => request<{ markdown: string }>(`/api/ui-verify/${id}/report`, token);
export const loadUiVerifyDiff = (token: string, id: string) => request<{ diff: string }>(`/api/ui-verify/${id}/diff`, token);
export const startUiVerify = (token: string, body: StartUiVerify) => request<UiVerifyRecord>("/api/ui-verify", token, { method: "POST", body: JSON.stringify(body) });
export const approveUiVerify = (token: string, id: string) => request<UiVerifyRecord>(`/api/ui-verify/${id}/approve`, token, { method: "POST", body: "{}" });
export const discardUiVerify = (token: string, id: string) => request<UiVerifyRecord>(`/api/ui-verify/${id}/discard`, token, { method: "POST", body: "{}" });
export async function loadUiVerifyPicture(token: string, id: string, path: string): Promise<string | null> {
  const response = await fetch(`/api/ui-verify/${id}/picture/${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return response.ok ? URL.createObjectURL(await response.blob()) : null;
}
export const sendUiVerifyOtp = (token: string, id: string, code: string) => request<UiVerifyRecord>(`/api/ui-verify/${id}/otp`, token, { method: "POST", body: JSON.stringify({ code }) });

/** What the agent and the run have done since a sequence number: log lines, the agent's words, and the files it reads, edits and runs. */
export interface VerifyEvent {
  seq: number;
  at: string;
  type: string;
  text?: string;
  level?: string;
  id?: string;
  tool?: string;
  kind?: string;
  title?: string;
  target?: string;
  command?: string;
  added?: number;
  removed?: number;
  ok?: boolean;
  durationMs?: number;
  output?: string;
  items?: Array<{ text: string; status: string }>;
}
export const loadUiVerifyEvents = (token: string, id: string, after: number) => request<{ events: VerifyEvent[]; last: number }>(`/api/ui-verify/${id}/events?after=${after}`, token);
