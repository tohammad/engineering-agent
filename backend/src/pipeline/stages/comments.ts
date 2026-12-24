import { RunContext } from "../core/deps.js";
import { Phase, Workflow } from "../../types.js";

export function commentsEnabled(workflow: Workflow) {
  return workflow.tracker_updates && workflow.tracker.add_comments;
}

export function phaseComment(productName: string, phase: Phase, result: string) {
  const body = (result || "(no result text)").slice(0, 10000);
  return `${productName} finished ${phase}.\n\n${body}`;
}

export function closeoutComment(run: RunContext, storyKey: string) {
  const { app, scm, state, config } = run;
  const links = state.pullRequests.map((pr) => pr.url || `${pr.repository} ${pr.branch ?? ""}`.trim()).filter(Boolean);
  return [
    `${config.product.name} finished ${storyKey}.`,
    `Application: ${app.name}. Source control: ${scm.label}. Execution: ${run.scope.localWorkspace ? "local" : "cloud"}.`,
    state.agentId?.startsWith("claude-") ? `Claude session: ${state.agentId.slice("claude-".length)}` : state.agentId ? `Cursor agent: https://cursor.com/agents/${state.agentId}` : "",
    run.workflow.bug_investigation && !run.workflow.development ? (state.rootCause ? `Root cause (${state.rootCause.confidence} confidence): ${state.rootCause.summary}` : "") : links.length ? `Pull requests:\n${links.join("\n")}` : "No pull request URL was returned.",
    state.review ? `Review (${state.review.level}): ${state.review.passed ? "passed" : "blocked"} after ${state.review.rounds.length} round${state.review.rounds.length === 1 ? "" : "s"}.` : "",
    state.merges?.length ? `Merged: ${state.merges.map((merge) => merge.url).join(", ")}` : "",
    state.deployments?.length ? `Deployed to ${state.deployments.map((item) => `${item.environment} (${item.result}${item.url ? `, ${item.url}` : ""})`).join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
