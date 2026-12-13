import type { IntegrationState, PullRequestRef, RunBrief, StageSubtasks } from "../../types.js";

export type HistoryDriver = "postgres" | "mongodb" | "memory";

export type RunHistoryStatus = "running" | "waiting" | "completed" | "failed";

/** The agent account that did the work, and how it signed in. */
export interface RunHistoryAccount {
  /** Id from accounts.yaml, such as official or claude. */
  id: string;
  email: string;
  engine: "cursor" | "claude" | "";
  /** Sign-in profile: "API key" or "Claude subscription". */
  profile: string;
}

export interface RunHistoryStory {
  key: string;
  summary: string;
  description: string;
  projectKey: string;
  local: boolean;
  storyId?: string;
  publishedKey?: string;
  requirement?: string;
  acceptanceCriteria?: string[];
}

export interface RunHistoryContext {
  key: string;
  summary: string;
  description: string;
}

/**
 * One attempt of a run, stored so it can be read later without the workspace files.
 * `runKey` is the state id (a Jira key, a draft id, or several keys joined for one pull request).
 * A resume after a gate is a new attempt.
 */
export interface RunHistoryRecord {
  runKey: string;
  attempt: number;
  status: RunHistoryStatus;
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  account: RunHistoryAccount;
  execution: "local" | "cloud";
  applicationId: string;
  applicationName: string;
  mode: string;
  /** Tools selected for the run. tracker and database are "off" when that tool was not used. */
  tools?: { tracker: string; scm: string; database: string };
  branch: string;
  base: string;
  stories: RunHistoryStory[];
  context: RunHistoryContext[];
  brief?: RunBrief;
  filesChanged: string[];
  implementationSummary: string;
  testsAdded: string[];
  testsExecuted: string[];
  testResults: string;
  remainingRisks: string[];
  completedPhases: string[];
  pendingGate?: string;
  subtasks: StageSubtasks;
  storySubtasks?: Record<string, StageSubtasks>;
  pullRequests: PullRequestRef[];
  integration?: IntegrationState;
  error?: string;
  /** Who started the run (their email, lower case). Records made before owners were kept have none, and are for administrators only. */
  owner?: string;
}

export interface RunHistoryQuery {
  runKey?: string;
  limit?: number;
  /** Only this person's runs. Applied before the limit, so one person's page is not crowded out by everyone else's newer runs. */
  owner?: string;
}

export interface RunHistoryStore {
  readonly driver: HistoryDriver;
  upsert(record: RunHistoryRecord): Promise<void>;
  get(runKey: string, attempt: number): Promise<RunHistoryRecord | null>;
  list(query?: RunHistoryQuery): Promise<RunHistoryRecord[]>;
  close(): Promise<void>;
}
