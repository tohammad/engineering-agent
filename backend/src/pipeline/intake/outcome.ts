import { ReleaseBlockedError } from "../delivery/release.js";
import { RunState } from "../../types.js";

/** How a run ended, in the terms a story's reader cares about. */
export type RunOutcome =
  | { kind: "completed"; lines: string[] }
  | { kind: "waiting"; reason: string }
  | { kind: "failed"; error: string };

const gateNames: Record<string, string> = {
  gate_implementation: "approval to implement",
  gate_pr: "approval to open the pull request",
  gate_merge: "approval to merge",
  gate_deploy: "approval to deploy",
};

/** The run state of a finished call to the orchestrator. A plan-only call has none. */
export function outcomeOfRun(state: RunState | null | undefined): RunOutcome {
  if (!state) return { kind: "completed", lines: [] };
  if (state.pendingGate) return { kind: "waiting", reason: `waiting for ${gateNames[state.pendingGate] ?? state.pendingGate}` };
  if (state.hold === "paused") return { kind: "waiting", reason: "paused by an operator" };
  if (state.hold === "cancelled") return { kind: "waiting", reason: "cancelled by an operator" };
  return { kind: "completed", lines: summaryLines(state) };
}

export function outcomeOfError(error: unknown): RunOutcome {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ReleaseBlockedError) return { kind: "waiting", reason: message };
  return { kind: "failed", error: message };
}

/** What the run produced: pull requests, review, merges, deployments. */
export function summaryLines(state: RunState): string[] {
  const lines: string[] = [];
  const pullRequests = state.pullRequests.filter((pr) => pr.url).map((pr) => pr.url!);
  if (pullRequests.length) lines.push(`Pull requests: ${pullRequests.join(", ")}`);
  if (state.review) {
    const last = state.review.rounds.at(-1);
    lines.push(`Review (${state.review.level}): ${state.review.passed ? "passed" : state.review.fixedAfterLastRound ? "findings of the last round fixed, not reviewed again," : "blocked"} after ${state.review.rounds.length} round${state.review.rounds.length === 1 ? "" : "s"}${last?.summary ? `. ${last.summary.split("\n")[0]}` : ""}`);
  }
  if (state.merges?.length) lines.push(`Merged: ${state.merges.map((merge) => merge.url).join(", ")}`);
  for (const deployment of state.deployments ?? []) {
    lines.push(`Deployed to ${deployment.environment}: ${deployment.result.toLowerCase()}${deployment.url ? ` (${deployment.url})` : ""}`);
  }
  return lines;
}
