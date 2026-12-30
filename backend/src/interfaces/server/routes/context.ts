import type http from "node:http";

import type { Principal } from "../../../platform/auth/index.js";
import type { AgentConfig } from "../../../platform/config/index.js";
import type { PrReviewStore } from "../../../features/pr-report/store.js";
import type { UsageReport } from "../../../platform/usage/service.js";
import type { QaRuns } from "../../../pipeline/testing/qa-run.js";
import type { RefineJobs } from "../../../pipeline/grooming/refine-jobs.js";
import type { RefineHistory } from "../../../pipeline/grooming/refine-history.js";
import type { UserAlerts } from "../../../platform/usersettings/delivery.js";
import type { UserSettingsStore } from "../../../platform/usersettings/store.js";
import type { UserCredentialStore } from "../../../platform/usercredentials/store.js";
import type { Runtime } from "../../../runtime.js";

/** What every route module is given: the loaded config, the shared stores, and the server's small helpers. */
export interface ServerContext {
  config: AgentConfig;
  runtime: Runtime;
  reviews: PrReviewStore;
  postingReviews: Set<string>;
  scenarios: Awaited<ReturnType<typeof import("../../../runtime.js").openScenarios>>;
  usageReport: (fresh?: boolean) => Promise<UsageReport>;
  /** The recorded agent calls since a time, for the model advice. */
  /** The record of what agents used, for a per-person report. */
  usageStore?: import("../../../platform/usage/store.js").UsageStore;
  usageEvents?: (from: Date) => Promise<import("../../../platform/usage/types.js").UsageEvent[]>;
  principalOf: (request: http.IncomingMessage) => Principal;
  send: (response: http.ServerResponse, status: number, payload: unknown) => void;
  readBody: (request: http.IncomingMessage) => Promise<Record<string, unknown>>;
  failureStatus: (error: unknown) => number;
  userSettings: UserSettingsStore;
  /** Each person's own keys for Jira, Bitbucket, Jenkins, Claude and Cursor, sealed in the shared records. */
  userCredentials: UserCredentialStore;
  /** Builds who the agent acts as for a person; told to forget when their keys change. */
  actors: import("../../../platform/usercredentials/resolve.js").ActorResolver;
  qaRuns: QaRuns;
  /** Refine story from the console. Absent when no tracker can rewrite a story. */
  refineJobs?: RefineJobs;
  /** What was refined, newest first, including what the tracker's label started. */
  refineHistory?: RefineHistory;
  /** The roadmap of an epic: progress, timeline, and the comment that keeps it on the epic. */
  roadmaps?: import("../../../features/roadmap/index.js").Roadmaps;
  /** An epic's stories delivered one after another as a stack of pull requests. Absent when the intake is off. */
  epicRuns?: import("../../../features/epic-runs/index.js").EpicRuns;
  /** Stories built one after another, without an epic. */
  sequences: import("../../../features/sequences/index.js").Sequences;
  /** Reads a run request and refuses one that could not be started. */
  checkRun: (body: Record<string, unknown>) => import("../../../types.js").CliOptions;
  /** UI design audits against the design system. */
  uiAudit?: import("../../../features/ui-audit/index.js").UiAuditRuns;
  /** Live UI tests that fix what they find in a loop and open a pull request. */
  uiVerify?: import("../../../features/ui-verify/index.js").UiVerifyRuns;
  /** Links that open the design system's pages in frames. */
  designLinks?: import("../../../features/design-system/index.js").DesignLinks;
  /** Questions about the application's data. */
  dataGuide?: import("../../../features/data-guide/index.js").DataGuide;
  /** Ad hoc requests: a change to one branch, pushed after a person approves it. */
  adhoc?: import("../../../features/adhoc/index.js").AdhocRuns;
  /** Talking a run through with the agent, and sending what was agreed to the stage that does the work. */
  runChat?: {
    store: import("../../../features/run-chat/store.js").RunChatStore;
    stateFor: (id: string) => import("../../../types.js").RunState | null;
    isActive: (id: string) => boolean;
    /** Stops the stage that is going, if any, and continues the run with the notes and from the stage in the body. */
    restart: (id: string, body: Record<string, unknown>) => Promise<{ id: string; command: string }>;
  };
  userAlerts?: UserAlerts;
  /** The key that seals saved links; null when the server has none. */
  settingsKey: Buffer | null;
  /** Where shared records are kept: "mongodb", "postgres" or "file". */
  historyDriver: string;
}
