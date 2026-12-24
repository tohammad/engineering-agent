export interface AgentLaunchResult {
  agentId: string;
  runId: string;
  url?: string;
}

/** What a call to an agent used, when the engine says. */
export interface AgentUsage {
  /** The agent's session. A resumed session reports its running totals, so a later call is the difference from what was recorded. */
  sessionId?: string;
  /** True when `models` and `costUsd` are the session's totals so far, not this call's alone. */
  cumulative?: boolean;
  models: Record<string, import("../platform/usage/types.js").UsageModel>;
  /** The engine's own estimate of cost, in dollars. */
  costUsd?: number;
  durationMs?: number;
  /** The engine does not report tokens (Cursor): the call is counted as a run. */
  unmetered?: boolean;
  failed?: boolean;
  /** A subscription plan's own limits, as seen at the end of the call. */
  plan?: { subscription?: string; windows: import("../platform/usage/types.js").PlanWindow[] };
}

export interface AgentRunSnapshot {
  id: string;
  status: string;
  /** What the call used. Recorded against the account by the engine wrapper; it is not part of the answer. */
  usage?: AgentUsage;
  result?: string;
  message?: string;
  fields?: string[];
  git?: {
    branches?: Array<{ repoUrl?: string; branch?: string; prUrl?: string }>;
  };
}
