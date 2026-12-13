import { request } from "./client";

export interface FormatScore {
  passed: number;
  total: number;
  missing: string[];
  failedIds: string[];
  /** How many failed checks stop the story. 0 means it passes the format check. */
  requiredFailed: number;
  /** Every check with its result. Absent on a refine recorded by an older version. */
  checks?: Array<{ id: string; label: string; passed: boolean; required: boolean }>;
}

/** rewritten: the rewrite is what the story should become. already_ok: nothing to fix, the agent was not asked. held: the rewrite fails a check the story passes today. */
export type RefineOutcome = "rewritten" | "already_ok" | "held";

export interface Refinement {
  key: string;
  summary: string;
  description: string;
  changes: string[];
  toConfirm: string[];
  suggestions: string[];
  decisions: Array<{ question: string; decision: string; reason: string; default?: boolean }>;
  before: { summary: string; description: string; score: FormatScore };
  after: FormatScore;
  outcome: RefineOutcome;
  /** How the story stands at the end: the rewrite once applied, otherwise the story as it is. */
  final: FormatScore;
}

export interface RefineJob {
  id: string;
  key: string;
  status: "running" | "ready" | "applied" | "failed";
  startedAt: string;
  result?: Refinement;
  error?: string;
}

export const startRefine = (token: string, key: string) => request<RefineJob>("/api/refine", token, { method: "POST", body: JSON.stringify({ key }) });

export const loadRefine = (token: string, id: string) => request<RefineJob>(`/api/refine/${id}`, token);

/** The title and description may be the person's own edits of the rewrite. */
export const applyRefine = (token: string, id: string, text: { summary: string; description: string }) => request<RefineJob>(`/api/refine/${id}/apply`, token, { method: "POST", body: JSON.stringify(text) });

export type RefineStanding = "needs-answers" | "passed" | "not-yet" | "held" | "failed";

/** One refine that was done, from the tracker's label or from this console. */
export interface RefineRecord {
  id: string;
  key: string;
  applicationId: string;
  summary: string;
  at: string;
  source: "label" | "console";
  standing: RefineStanding;
  outcome?: RefineOutcome;
  before?: FormatScore;
  after?: FormatScore;
  toConfirm: string[];
  /** What the evidence supports for each question, in the same order. Empty where there is no basis. */
  suggestions?: string[];
  /** Questions handed over with "you decide": what the agent decided and why. Written into the story under Assumptions. */
  decisions?: Array<{ question: string; decision: string; reason: string; default?: boolean }>;
  changes: string[];
  movedTo?: string;
  /** Set when the story went back to its earlier status because every question was settled and it passes. */
  returnedTo?: string;
  error?: string;
}

export const loadRefineHistory = (token: string) => request<{ items: RefineRecord[] }>("/api/refine/history", token);

/** The answers are posted on the story, each beside its question, and the story is refined again and the rewrite applied. */
export const answerRefine = (token: string, key: string, answers: Array<{ question: string; answer: string }>) =>
  request<RefineJob>("/api/refine/answers", token, { method: "POST", body: JSON.stringify({ key, answers }) });
