import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { runFailure, connectionStalled } from "../../connectors/engines/cursor-cloud.js";
import { AgentRunners } from "../../connectors/engines/index.js";
import { currentRunStop, RunCancelled } from "../../platform/run/output.js";
import { AgentRunSnapshot, Phase } from "../../types.js";

import { commentsEnabled } from "./comments.js";

/** Starts the stage's agent run, or resumes the one in progress, and waits for it. Throws when it does not finish. */
export async function runAgent(run: RunContext, phase: Phase, prompt: string) {
  const { app, config, workflow, stories, state, deps, log } = run;
  const { agent, tracker } = deps;
  // Only a run that belongs to this stage is continued. The session may hold the run of an earlier stage, whose
  // reply must never be taken for this one's.
  const resume = state.activePhase === phase && state.latestRunPhase === phase && state.agentId && state.latestRunId
    ? { agentId: state.agentId, runId: state.latestRunId }
    : undefined;
  log(resume ? `Resuming ${phase} (${resume.runId}).` : `Starting ${phase}.`);
  let launched = resume ?? (state.agentId
    ? await agent.followUp(state.agentId, prompt, phase)
    : await agent.launch(app, prompt, phase));
  rememberRun(run, phase, launched);

  if (!resume && commentsEnabled(workflow) && "url" in launched && launched.url) {
    const message = `${config.product.name} started ${phase}. ${launched.url}`;
    for (const story of stories) await tracker.addComment(story.key, message);
  }

  let snapshot = await waitForResumed(run, launched, Boolean(resume));
  if (resume && snapshot.status !== "FINISHED") {
    log(`${runFailure(snapshot, state.agentId)} Starting a new ${phase} run.`);
    if (!state.agentId) throw new Error(runFailure(snapshot));
    launched = await agent.followUp(state.agentId, prompt, phase);
    rememberRun(run, phase, launched);
    snapshot = await agent.waitForRun(launched.agentId, launched.runId);
  }
  return finished(run, await retryStalledRun(snapshot, run, phase, prompt));
}

/**
 * Waits for the stage's agent run. A run restarted in the same server (with new notes, from the console or the run chat) reattaches to the agent
 * run that the restart stopped, and that run reports its own cancellation. That cancellation was for the earlier run, not this one, so it counts
 * as a run that did not finish, and the caller starts a new one. A cancellation of this run is still thrown.
 */
async function waitForResumed(run: RunContext, launched: { agentId: string; runId: string }, resumed: boolean): Promise<AgentRunSnapshot> {
  try {
    return await run.deps.agent.waitForRun(launched.agentId, launched.runId);
  } catch (error) {
    if (!resumed || !(error instanceof RunCancelled) || currentRunStop()?.stopped) throw error;
    return { id: launched.runId, status: "CANCELLED", message: "The earlier run was stopped by a restart." };
  }
}

/** Sends another prompt in the same agent session and waits for it. */
export async function followUpAgent(run: RunContext, phase: Phase, prompt: string) {
  const { state, deps } = run;
  if (!state.agentId) return runAgent(run, phase, prompt);
  const launched = await deps.agent.followUp(state.agentId, prompt, phase);
  rememberRun(run, phase, launched);
  const snapshot = await deps.agent.waitForRun(launched.agentId, launched.runId);
  return finished(run, await retryStalledRun(snapshot, run, phase, prompt));
}

function rememberRun(run: RunContext, phase: Phase, launched: { agentId: string; runId: string }) {
  run.state.agentId = launched.agentId;
  run.state.latestRunId = launched.runId;
  run.state.latestRunPhase = phase;
  run.state.activePhase = phase;
  saveState(run.config.paths.stateDir, run.state);
}

export function finished(run: RunContext, snapshot: AgentRunSnapshot) {
  if (snapshot.status === "FINISHED") return snapshot;
  throw new Error(runFailure(snapshot, run.state.agentId));
}

async function retryStalledRun(snapshot: AgentRunSnapshot, run: RunContext, phase: Phase, prompt: string) {
  const { state, deps, log, config } = run;
  if (snapshot.status === "FINISHED" || !connectionStalled(snapshot) || !state.agentId) return snapshot;
  log(`Agent connection stalled during ${phase}. Retrying once.`);
  const launched = await deps.agent.followUp(state.agentId, prompt, phase);
  state.agentId = launched.agentId;
  state.latestRunId = launched.runId;
  state.latestRunPhase = phase;
  state.activePhase = phase;
  saveState(config.paths.stateDir, state);
  return deps.agent.waitForRun(launched.agentId, launched.runId);
}

/** Runs one prompt in a new session of an engine and returns the reply. A reviewer starts fresh, so it does not share the author's assumptions. */
export async function askOnce(run: RunContext, runners: AgentRunners, phase: Phase, prompt: string) {
  const launched = await runners.launch(run.app, prompt, phase);
  const snapshot = await runners.waitForRun(launched.agentId, launched.runId);
  if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
  return snapshot.result ?? "";
}
