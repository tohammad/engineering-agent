import type { IntegrationSummary, ReviewSummary, SubtaskKind } from "./catalog";
import { clearToken, request } from "./client";

export interface TaggedFile {
  repository: string;
  path: string;
  /** False when the file is not in the local checkout, such as a file the story adds. */
  exists?: boolean;
}

export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  type: string;
  /** What looks like a secret in the file, found when it was uploaded. */
  findings?: SecretFinding[];
}

export interface RunBrief {
  notes: string;
  attachments: Array<{ name: string; size: number; type: string }>;
  files: TaggedFile[];
}

export interface WrittenStorySummary {
  id: string;
  summary: string;
  applicationId: string;
  projectKey: string;
  publishedKey: string;
  updatedAt: string;
}

export interface SavedRun {
  /** Test data scenarios the run created, waiting for QA to add them to the catalogue. */
  newScenarios?: Array<{ id: string; title: string; description: string; contains: string[]; how: string; files: string[] }>;
  /** What a bug investigation found. The full report is loaded on request. */
  rootCause?: { summary: string; confidence: "high" | "medium" | "low"; suspectFiles: string[]; proposedFix: string } | null;
  storyKey: string;
  applicationId: string;
  storyKeys: string[];
  summary: string;
  mode: string;
  /** The tracker's issue type of the first story, such as Story or Bug. Empty for a run saved before it was kept. */
  issueType?: string;
  /** The steps this run switched on and left out against its mode. */
  steps?: { with: string[]; skip: string[]; skipSubtasks: boolean };
  branch: string;
  base: string;
  plannedPhases: string[];
  completedPhases: string[];
  activePhase: string;
  pendingGate: string;
  /** "paused" when the operator stopped the run before the next stage. */
  hold?: string;
  /** Present when the latest stage failed and can be tried again. */
  error?: string;
  updatedAt: string;
  subtasks: Array<{ kind: SubtaskKind; key: string }>;
  integration: IntegrationSummary | null;
  /** The review, merge, and deploy choices the run started with. */
  delivery?: { review: string; reviewAccount?: string; merge: string; mergeStrategy?: string; deployEnv?: string; deployOrder: "after_merge" | "before_merge"; deployRef: "branch" | "base" } | null;
  review?: ReviewSummary | null;
  merges?: Array<{ repository: string; url: string; merged: boolean; commit?: string }>;
  deployments?: Array<{ environment: string; job: string; build?: number; url?: string; result: string; branch: string; verification?: { passed: boolean; checks: number; failed: string[] } }>;
  /** What the run has proven about each acceptance criterion. Written by the orchestrator at closeout. */
  evidence?: EvidenceSummary | null;
  /** The delivery receipt, when the installation issues them. */
  receipt?: { file: string; published?: { network: string; topicId: string; sequenceNumber: number }; error?: string } | null;
  buildFailures?: Array<{ environment: string; build?: number; category: string; summary: string; action: string }>;
  pullRequests: Array<{ repository: string; url: string; branch: string }>;
  brief?: RunBrief | null;
}

export type EvidenceLevel = "evidenced" | "claimed" | "failed" | "missing";

export interface EvidenceSummary {
  summary: { total: number; verified: number; failing: number; partial: number; unproven: number };
  risk: { level: "low" | "medium" | "high"; reasons: string[] };
  criteria: Array<{ id: string; text: string; status: string; checks: Record<string, { level: EvidenceLevel; sources: string[]; detail?: string }> }>;
  report: string;
  generatedAt: string;
}

export function loadRuns(token: string) {
  return request<{ runs: SavedRun[]; active: string[] }>("/api/runs", token);
}

export function loadStories(token: string) {
  return request<{ stories: WrittenStorySummary[] }>("/api/stories", token);
}

export function loadLog(token: string, id: string) {
  return request<{ log: string }>(`/api/runs/log?id=${encodeURIComponent(id)}`, token);
}

export function previewRun(token: string, body: unknown) {
  return request<{ command: string; storyKeys: string[]; contextKeys: string[] }>("/api/preview", token, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function pauseRun(token: string, id: string) {
  return request<{ paused: boolean; id: string; external?: boolean }>("/api/runs/pause", token, { method: "POST", body: JSON.stringify({ id }) });
}

export function cancelRun(token: string, id: string) {
  return request<{ cancelled: boolean; id: string; queued?: boolean; external?: boolean }>("/api/runs/cancel", token, { method: "POST", body: JSON.stringify({ id }) });
}

/** Removes a run that is not going, with what it saved. The tracker is not touched. */
export function deleteRun(token: string, id: string) {
  return request<{ deleted: boolean; id: string }>(`/api/runs?id=${encodeURIComponent(id)}`, token, { method: "DELETE" });
}

/** Context the person adds to a run that already started: added to the run's notes, or replacing them. */
export interface AddedContext {
  notes: string;
  notesMode: "append" | "replace";
  /** The steps the run should have from now on: names to switch on and to leave out, against its mode. */
  steps?: { with: string[]; skip: string[] };
  /** Confirms sending text that looks like it holds a secret, after the person has seen the warning. */
  acknowledgeSecrets?: boolean;
}

export function resumeRun(token: string, id: string, context?: AddedContext) {
  return request<{ id: string; command: string; notesChanged?: boolean; stepsChanged?: boolean }>("/api/runs/resume", token, { method: "POST", body: JSON.stringify({ id, ...context }) });
}

/** Stops the stage that is going now and continues the same run from it with the context added. Finished stages stay done. */
export function restartRun(token: string, id: string, context: AddedContext) {
  return request<{ id: string; command: string; notesChanged?: boolean; stepsChanged?: boolean }>("/api/runs/restart", token, { method: "POST", body: JSON.stringify({ id, ...context }) });
}

/** Checks typed text for secrets while it is being written. */
export function scanForSecrets(token: string, text: string, application?: string) {
  return request<{ mode: "confirm" | "block" | "mask" | "off"; findings: SecretFinding[] }>("/api/security/scan", token, { method: "POST", body: JSON.stringify({ text, application }) });
}

export function startRun(token: string, body: unknown) {
  return request<{ id: string; ids?: string[]; command: string }>("/api/runs", token, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export interface SecretFinding {
  kind: string;
  label: string;
  severity: "secret" | "personal";
  line: number;
  sample: string;
  /** Where it was found: the notes, the requirement, or a file name. */
  where?: string;
}

export interface RootCauseReport {
  key: string;
  summary: string;
  confidence: "high" | "medium" | "low";
  suspectFiles: string[];
  proposedFix: string;
  markdown: string;
}

export function loadRootCause(token: string, key: string) {
  return request<RootCauseReport>(`/api/root-cause?key=${encodeURIComponent(key)}`, token);
}

export function searchFiles(token: string, application: string, query: string, signal?: AbortSignal) {
  const params = new URLSearchParams({ app: application, q: query, limit: "25" });
  return request<{ files: TaggedFile[]; missing: string[] }>(`/api/files?${params}`, token, { signal });
}

/** Uploads one file and reports progress from 0 to 1. XMLHttpRequest, because fetch has no upload progress. */
export function uploadAttachment(token: string, file: File, onProgress: (fraction: number) => void) {
  const xhr = new XMLHttpRequest();
  const done = new Promise<UploadedFile>((resolve, reject) => {
    xhr.open("POST", "/api/attachments");
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name));
    xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      let payload: UploadedFile & { error?: string } = {} as UploadedFile;
      try {
        payload = JSON.parse(xhr.responseText);
      } catch {
        // Not JSON; fall through to the status check.
      }
      if (xhr.status === 401) {
        clearToken();
        reject(new Error("The trigger token was not accepted."));
      } else if (xhr.status >= 200 && xhr.status < 300) resolve(payload);
      else reject(new Error(payload.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed. Check the connection to the agent server."));
    xhr.onabort = () => reject(new Error("Upload cancelled."));
    xhr.send(file);
  });
  return { done, cancel: () => xhr.abort() };
}

export function deleteAttachment(token: string, id: string) {
  return request<{ deleted: boolean }>(`/api/attachments?id=${encodeURIComponent(id)}`, token, { method: "DELETE" });
}

export type ToolKind = "read" | "edit" | "write" | "command" | "test" | "search" | "plan" | "web" | "task" | "other";

export interface TestSummary {
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  framework: string;
  scope: "unit" | "integration";
  command: string;
}

export interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "completed";
}

/** One entry of a run's timeline, as written by the backend's run-events module. */
export type RunEvent = { seq: number; at: string; phase?: string } & (
  | { type: "run_start"; attempt: number; mode: string; engine: string; auth?: string; storyKeys: string[]; branch: string; base: string }
  | { type: "run_end"; status: "completed" | "waiting" | "failed"; message?: string }
  | { type: "phase_start" }
  | { type: "phase_end"; status: "done" | "failed"; durationMs: number; message?: string }
  | { type: "gate"; message: string }
  | { type: "log"; text: string; level: "info" | "warn" | "error" }
  | { type: "message"; text: string }
  | { type: "tool_start"; id: string; tool: string; kind: ToolKind; title: string; target?: string; command?: string; added?: number; removed?: number }
  | { type: "tool_end"; id: string; ok: boolean; durationMs: number; test?: TestSummary; output?: string }
  | { type: "plan"; items: PlanItem[] }
  | { type: "subtask"; key: string; title: string }
  | {
      type: "report";
      summary: string;
      filesChanged: string[];
      testsExecuted: string[];
      testsAdded: string[];
      testResults: string;
      risks: string[];
      integrationResults: Array<{ suite: string; command: string; passed: number; failed: number; status: string }>;
    }
  | {
      type: "integration";
      attempt: number;
      passed: boolean;
      verifiedBy: "orchestrator" | "agent";
      suites: Array<{ name: string; status: string; passed: number; failed: number; skipped: number; flaky: number }>;
    }
);

export function loadRunEvents(token: string, key: string, after: number) {
  return request<{ events: RunEvent[]; last: number }>(`/api/runs/events?key=${encodeURIComponent(key)}&after=${after}`, token);
}

export interface SavedTestRun {
  id: string;
  storyKeys: string[];
  summary: string;
  branch: string;
  base: string;
  commits: Record<string, string>;
  stage: "integration" | "deploy";
  environment?: string;
  target?: string;
  testDatabase?: string;
  /** The data this run created in the test database, and what became of it. */
  data?: { executionId: string; total: number; collections: number; outcome: "cleaned" | "kept" | "not_counted" };
  attempt: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  verdict: "passed" | "failed" | "error";
  totals: { suites: number; passed: number; failed: number; errored: number; skippedSuites: number; cases: number; casesPassed: number; casesFailed: number; casesNotRun: number; casesManual: number };
  skippedSuites: string[];
  report?: string;
  audit: { source: string; runKey: string; account?: string; engine?: string; host: string; osUser: string; product: string };
  suites: Array<{ name: string; type: string; command: string; status: string; passed: number; failed: number; flaky: number; skipped: number; durationMs: number; tests: Array<{ title: string; status: "passed" | "failed" }>; failures: Array<{ title: string; message: string }> }>;
  cases: Array<{ id: string; criterion: string; title: string; kind: string; level: string; result: "passed" | "failed" | "not_run" | "manual"; testKey?: string }>;
}

/** The list form leaves out the long parts: tests, failures and cases are counts. */
export type SavedTestRunSummary = Omit<SavedTestRun, "suites" | "cases"> & { suites: Array<Omit<SavedTestRun["suites"][number], "tests" | "failures"> & { tests: number; failures: number }>; cases: number };

export function loadTestRuns(token: string, key: string) {
  return request<{ key: string; runs: SavedTestRunSummary[] }>(`/api/test-results?key=${encodeURIComponent(key)}`, token);
}

export function loadTestRun(token: string, key: string, id: string) {
  return request<SavedTestRun>(`/api/test-results/item?key=${encodeURIComponent(key)}&id=${encodeURIComponent(id)}`, token);
}

export interface StoryDocument {
  id: string;
  kind: string;
  title: string;
  file: string;
  updatedAt: string;
  size: number;
}

export function listDocuments(token: string, key: string) {
  return request<{ key: string; documents: StoryDocument[] }>(`/api/documents?key=${encodeURIComponent(key)}`, token);
}

export function loadDocument(token: string, key: string, id: string) {
  return request<StoryDocument & { markdown: string; truncated: boolean }>(`/api/documents?key=${encodeURIComponent(key)}&id=${encodeURIComponent(id)}`, token);
}
