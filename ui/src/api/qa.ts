import { request } from "./client";

export interface QaAccountInfo {
  email: string;
  passwordSaved: boolean;
  totpSaved?: boolean;
}

export interface QaBlock {
  role: string;
  reason: string;
  at: string;
}

export interface QaRoleInfo {
  id: string;
  label: string;
  url: string;
  account: QaAccountInfo | null;
  blocked: QaBlock | null;
}

export interface QaEnvironmentInfo {
  id: string;
  name: string;
  description: string;
  shared: boolean;
  apiHosts: string[];
  ready: boolean;
  roles: QaRoleInfo[];
}

export interface QaTest {
  title: string;
  status: "passed" | "failed";
  message?: string;
  triage?: Triage;
}

export type FailureKind = "environment" | "account" | "data" | "test" | "product" | "unknown";

/** A first guess at why a test failed. A hint to start from, not a verdict. */
export interface Triage {
  kind: FailureKind;
  confidence: "likely" | "possible";
  why: string;
  next: string;
}

export interface QaRun {
  id: string;
  applicationId: string;
  environmentId: string;
  environmentName: string;
  storyKey?: string;
  scope: "story" | "all";
  roles: string[];
  status: "running" | "passed" | "failed" | "error" | "blocked" | "no_tests";
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  totals?: { passed: number; failed: number; skipped: number };
  causes?: Array<{ kind: FailureKind; count: number }>;
  tests: QaTest[];
  message?: string;
  blocked?: QaBlock[];
  output: string[];
  recordId?: string;
  /** Whether the result was posted on the Jira story, when asked. */
  jira?: { posted: boolean; message?: string };
}

export interface QaOverview {
  user: { id: string; name: string; shared: boolean };
  canSaveAccounts: boolean;
  applications: Array<{ id: string; name: string; projects: string[]; environments: QaEnvironmentInfo[] }>;
  runs: QaRun[];
}

export interface FoundStory {
  key: string;
  summary: string;
  status: string;
  issueType: string;
}

export type CaseResult = "passed" | "failed" | "not_run" | "manual";

export interface CasePlace {
  where: string;
  result: CaseResult;
  at: string;
  recordId: string;
}

export interface StoryCase {
  id: string;
  criterion: string;
  title: string;
  kind: string;
  priority: "high" | "medium" | "low";
  automation: string;
  manualReason?: string;
  scenario?: string;
  testKey?: string;
  steps: Array<{ action: string; expected: string }>;
  /** The latest result in each place the case was run, newest place first. */
  results: CasePlace[];
}

export interface StoryCases {
  key: string;
  summary: string;
  designedAt: string;
  gaps: string[];
  cases: StoryCase[];
  runs: number;
}

export const loadQaCases = (token: string, app: string, story: string) => request<{ cases: StoryCases | null }>(`/api/qa/cases?app=${encodeURIComponent(app)}&story=${encodeURIComponent(story)}`, token);

export const loadQaOverview = (token: string) => request<QaOverview>("/api/qa/overview", token);

export const searchQaStories = (token: string, app: string, text: string) => request<{ stories: FoundStory[] }>(`/api/qa/stories?app=${encodeURIComponent(app)}&q=${encodeURIComponent(text)}`, token);

/** The password is sent once and never comes back. Leave it out to change only the email. */
export const saveQaAccount = (token: string, body: { app: string; environment: string; role: string; email: string; password?: string; totpSecret?: string; clearTotpSecret?: boolean }) => request<{ accounts: Record<string, QaAccountInfo> }>("/api/qa/accounts", token, { method: "PUT", body: JSON.stringify(body) });

export const removeQaAccount = (token: string, app: string, environment: string, role: string) => request<{ accounts: Record<string, QaAccountInfo> }>(`/api/qa/accounts?app=${encodeURIComponent(app)}&environment=${encodeURIComponent(environment)}&role=${encodeURIComponent(role)}`, token, { method: "DELETE" });

export const clearQaBlock = (token: string, app: string, environment: string, role: string) => request<{ cleared: boolean }>(`/api/qa/blocks?app=${encodeURIComponent(app)}&environment=${encodeURIComponent(environment)}&role=${encodeURIComponent(role)}`, token, { method: "DELETE" });

export const startQaRun = (token: string, body: { app: string; environment: string; story?: string; storySummary?: string; roles: string[]; postToJira?: boolean }) => request<{ run: QaRun }>("/api/qa/runs", token, { method: "POST", body: JSON.stringify(body) });

export const loadQaRun = (token: string, id: string) => request<{ run: QaRun }>(`/api/qa/runs?id=${encodeURIComponent(id)}`, token);
