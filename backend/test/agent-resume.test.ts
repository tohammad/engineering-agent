import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { emptyState } from "../src/pipeline/core/state.js";
import { runAgent } from "../src/pipeline/stages/agent.js";
import { RunCancelled, withRunOutput } from "../src/platform/run/output.js";

/** A stage that was going when a restart stopped it: the saved run points at that agent run. */
function stoppedStage(stateDir: string, waitForStopped: () => Promise<never>) {
  const state = emptyState("ACME-1", "acme");
  Object.assign(state, { activePhase: "development", latestRunPhase: "development", agentId: "claude-agent-1", latestRunId: "claude-run-old" });
  const calls: string[] = [];
  const agent = {
    launch: async () => ({ agentId: "claude-agent-1", runId: "claude-run-new" }),
    followUp: async (agentId: string) => (calls.push(`followUp ${agentId}`), { agentId, runId: "claude-run-new" }),
    waitForRun: async (_agentId: string, runId: string) => (calls.push(`wait ${runId}`), runId === "claude-run-old" ? waitForStopped() : { id: runId, status: "FINISHED", result: "done" }),
  };
  const run = { app: {}, config: { paths: { stateDir } }, workflow: {}, stories: [], state, deps: { agent, tracker: {} }, log: () => {} } as unknown as Parameters<typeof runAgent>[0];
  return { run, calls };
}

test("a stage restarted in the same server starts a new agent run when the one it reattaches to was cancelled by the restart", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-resume-"));
  try {
    const { run, calls } = stoppedStage(stateDir, async () => {
      throw new RunCancelled();
    });
    const snapshot = await runAgent(run, "development", "carry on");
    assert.equal(snapshot.status, "FINISHED");
    assert.deepEqual(calls, ["wait claude-run-old", "followUp claude-agent-1", "wait claude-run-new"]);

    // A cancellation of the run that is going now is still a cancellation.
    const stopped = stoppedStage(stateDir, async () => {
      throw new RunCancelled();
    });
    const stop = { stopped: true, onStop: () => () => {}, trigger: () => {} };
    await assert.rejects(() => withRunOutput(() => {}, () => runAgent(stopped.run, "development", "carry on"), stop as never), RunCancelled);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
