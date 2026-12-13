import { request } from "./client";

export type FindingSeverity = "blocker" | "major" | "minor" | "nit";

export type Verdict = "approve" | "approve_with_comments" | "request_changes";

export interface PrIssue {
  severity: FindingSeverity;
  category: string;
  file?: string;
  line?: number;
  title: string;
  detail: string;
  suggestion?: string;
  /** Who reported it, when a second reviewer was asked: one name, or both. */
  by?: string[];
  /** When both reported it and rated it differently, the other's severity. */
  otherSeverity?: FindingSeverity;
}

export interface PrReport {
  summary: string;
  functionality: string[];
  impact: { areas: Array<{ name: string; detail: string; risk: "low" | "medium" | "high" }>; breakingChanges: string[]; migrationsOrConfig: string[] };
  issues: PrIssue[];
  tests: { assessment: string; gaps: string[] };
  risks: string[];
  questions: string[];
  reviewFocus: string[];
}

export type ReviewLevel = "skip" | "relaxed" | "normal" | "strict";

export interface PrRating {
  score: number;
  label: "Excellent" | "Good" | "Fair" | "Weak" | "Poor";
  /** weight is what the dimension counted for in this review. A skipped one has weight 0 and no score. */
  dimensions: Array<{ id: string; label: string; score: number; weight: number; note: string; level?: ReviewLevel; skipped?: boolean }>;
  cap?: string;
  verdict: Verdict;
  /** What it was reviewed as, so the score is read for that kind of change. Absent on older reviews. */
  profile?: { id: string; label: string; context: string; source: "requested" | "rule" | "default"; rule?: string[]; customised: string[] };
  bar?: number;
  meetsBar?: boolean;
  notCounted?: Array<{ title: string; dimension: string; reason: string }>;
  /** The second reviewer's own rating. The headline rating is the first reviewer's. */
  secondOpinion?: { by: string; score: number; label: PrRating["label"]; verdict: Verdict; stricter: boolean };
}

export interface ReviewProfile {
  id: string;
  label: string;
  context: string;
  levels: Record<string, ReviewLevel>;
  bar: number;
}

export interface ReviewProfiles {
  default: string;
  profiles: ReviewProfile[];
  rules: Array<{ paths: string[]; profile: string }>;
  dimensions: Array<{ id: string; label: string; meaning: string }>;
  levels: Array<{ id: ReviewLevel; label: string }>;
  /** Who can give a second opinion, and what this application does by default: off, auto, or an account. */
  secondOpinion?: { default: string; accounts: Array<{ id: string; engine: string; email: string }>; defaultAccount: string };
}

export function loadReviewProfiles(token: string, app: string) {
  return request<ReviewProfiles>(`/api/pr-reviews/profiles?app=${encodeURIComponent(app)}`, token);
}

export interface PrReview {
  id: string;
  status: "running" | "done" | "failed";
  stage: string;
  createdAt: string;
  finishedAt?: string;
  input: string;
  target: { provider: string; providerLabel: string; namespace: string; repository: string; id: string; url: string; application?: string };
  account?: string;
  engine?: string;
  profile?: { id: string; label: string; source: "requested" | "rule" | "default" };
  pr?: { title: string; author: string; state: string; source: string; destination: string; files: number; additions: number; deletions: number; comments: number; omitted: Array<{ path: string; reason: string }> };
  report?: PrReport;
  rating?: PrRating;
  error?: string;
  posted?: { ok: boolean; message: string };
  /** A second reviewer's opinion, when one was asked for. */
  second?: { account: string; engine: string; by: string; status: "running" | "done" | "failed"; error?: string };
  /** What the two found in common and apart. */
  opinion?: { labels: { first: string; second: string }; summary: string; comparison: { agreed: unknown[]; onlyFirst: number[]; onlySecond: number[]; verdicts: { first: Verdict; second: Verdict; same: boolean; stricter: Verdict } } };
  /** Comments a person chose to post afterwards. */
  posts?: PrPost[];
  /** The words of each finding as they would be posted, keyed issue:<n> and question:<n>. Only on a single review. */
  commentDefaults?: Record<string, string>;
  /** Items already posted, such as issue:2. Only on a single review. */
  postedItems?: string[];
  /** The report as Markdown, for copying. Only on a single review. */
  markdown?: string;
  /** Questions asked about this review afterwards, with their answers. Only on a single review. */
  thread?: ReviewMessage[];
}

/** One question about a finished review, with the files attached to it. */
export interface ReviewMessage {
  id: string;
  at: string;
  finishedAt?: string;
  by: string;
  question: string;
  files: Array<{ name: string; type: string; size: number }>;
  status: "running" | "done" | "failed";
  answer?: string;
  error?: string;
}

export interface PrPost {
  at: string;
  by: string;
  items: string[];
  comments: number;
  inline: number;
  failed: number;
  ok: boolean;
  message: string;
}

/** What a person chose to post. Positions start at 0, in the report's own order. */
export interface PrPostSelection {
  id: string;
  issues: number[];
  questions: number[];
  summary: boolean;
  note: string;
  mode: "single" | "separate";
  edits: Record<string, string>;
  repost?: boolean;
  acknowledgeSecrets?: boolean;
}

export interface PlannedComment {
  items: string[];
  markdown: string;
  anchor?: { path: string; line: number };
}

export function previewPrPost(token: string, body: PrPostSelection) {
  return request<{ comments: PlannedComment[] }>("/api/pr-reviews/post-preview", token, { method: "POST", body: JSON.stringify(body) });
}

export function postPrComments(token: string, body: PrPostSelection) {
  return request<{ post: PrPost; postedItems: string[]; posts: PrPost[] }>("/api/pr-reviews/post", token, { method: "POST", body: JSON.stringify(body) });
}

export type PrReviewSummary = Omit<PrReview, "report" | "rating" | "markdown"> & {
  rating?: { score: number; label: PrRating["label"]; verdict: Verdict; bar?: number; meetsBar?: boolean };
  issues?: { total: number; blocker: number; major: number };
};

export function startPrReview(token: string, body: { ref: string; applicationId?: string; account?: string; post?: boolean; profile?: string; levels?: Record<string, ReviewLevel>; context?: string; secondOpinion?: string }) {
  return request<{ id: string }>("/api/pr-reviews", token, { method: "POST", body: JSON.stringify(body) });
}

export function loadPrReviews(token: string) {
  return request<{ reviews: PrReviewSummary[] }>("/api/pr-reviews", token);
}

export function loadPrReview(token: string, id: string) {
  return request<PrReview>(`/api/pr-reviews/item?id=${encodeURIComponent(id)}`, token);
}

/** Asks a different agent to read a finished review's pull request too. It uses tokens, so it is only done when asked. */
export function askSecondOpinion(token: string, body: { id: string; account?: string }) {
  return request<{ started: boolean; by?: string; note?: string }>("/api/pr-reviews/second-opinion", token, { method: "POST", body: JSON.stringify(body) });
}

/** Asks the reviewing agent about a finished review. Files are uploaded first (uploadAttachment) and sent by id. */
export function askAboutReview(token: string, body: { id: string; question: string; attachments: string[]; acknowledgeSecrets?: boolean }) {
  return request<{ id: string }>("/api/pr-reviews/ask", token, { method: "POST", body: JSON.stringify(body) });
}
