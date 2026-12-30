import { request } from "./client";

export interface SequenceStep {
  key: string;
  status: "waiting" | "running" | "stuck" | "done" | "skipped";
  /** Why it is stuck. */
  reason?: string;
  /** The branch it was started from. Empty is the base. */
  startedFrom?: string;
  pullRequests: string[];
}

export interface Sequence {
  id: string;
  createdAt: string;
  startAt?: string;
  /** Each story starts from the branch of the story before it. */
  stack: boolean;
  state: "active" | "paused" | "finished" | "stopped";
  /** The workflow mode each story runs with. */
  only: string;
  base: string;
  steps: SequenceStep[];
}

export const loadSequences = (token: string) => request<{ sequences: Sequence[] }>("/api/sequences", token);

/** Builds the stories one after another. The body is a run request, as startRun takes it. */
export const createSequence = (token: string, body: Record<string, unknown> & { stack: boolean; at?: string }) =>
  request<Sequence>("/api/sequences", token, { method: "POST", body: JSON.stringify(body) });

export const actOnSequence = (token: string, id: string, action: "pause" | "resume" | "stop" | "skip", key = "") =>
  request<Sequence>(`/api/sequences/${id}/${action}`, token, { method: "POST", body: JSON.stringify({ key }) });
