import { request } from "./client";

export type ApplyKind = "guidance" | "plan" | "development";

/** One thing the person said about a run, and the agent's reply. */
export interface RunChatMessage {
  id: string;
  at: string;
  finishedAt?: string;
  by: string;
  text: string;
  files: Array<{ name: string; type: string; size: number }>;
  status: "running" | "done" | "failed";
  answer?: string;
  error?: string;
  applied?: Array<{ at: string; by: string; kind: ApplyKind }>;
}

export interface RunChat {
  messages: RunChatMessage[];
  /** Where the run is, in words. */
  status: string;
  waitingForApproval: boolean;
  gate: string | null;
  active: boolean;
  canRevisePlan: boolean;
  canChangeCode: boolean;
  /** Going back re-does the tests and the pull request after the code. */
  laterStagesRerun: boolean;
}

export function loadRunChat(token: string, id: string) {
  return request<RunChat>(`/api/run-chat?id=${encodeURIComponent(id)}`, token);
}

export function sendRunChat(token: string, body: { id: string; text: string; attachments: string[]; acknowledgeSecrets?: boolean }) {
  return request<{ id: string }>("/api/run-chat/send", token, { method: "POST", body: JSON.stringify(body) });
}

/** Keeps a message as guidance for the next stages, or sends the run back to its plan or its development with it. */
export function applyRunChat(token: string, body: { id: string; messageId: string; kind: ApplyKind; includeAnswer: boolean; acknowledgeSecrets?: boolean }) {
  return request<{ applied: ApplyKind; resumed: boolean }>("/api/run-chat/apply", token, { method: "POST", body: JSON.stringify(body) });
}
