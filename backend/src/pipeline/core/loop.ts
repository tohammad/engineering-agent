import { notifier } from "../../platform/notify/notifier.js";
import { describeBases } from "../../platform/workspace/bases.js";
import { runEndedMessage } from "../../platform/notify/cards.js";
import { commentsEnabled } from "../stages/comments.js";
import { issueReceipt } from "../receipts/index.js";
import { approvalOf } from "./approvals.js";
import { finishSubtask } from "../stages/subtasks.js";
import { executeStage } from "../stages/index.js";
import { Application, CliOptions, Gate, Phase, RunState, Story, Workflow } from "../../types.js";

import { cancelRequested, clearCancel, clearPause, pauseRequested } from "./control.js";
import { LiveProgress } from "../live/progress.js";
import { RunContext } from "./deps.js";
import { remember } from "./record.js";
import { eventsFile, RunEventLog, withRunEvents } from "../../platform/run/events.js";
import { saveState } from "./state.js";

export interface RunResult {
  story: Story;
  stories: Story[];
  app: Application;
  workflow: Workflow;
  phases: Phase[];
  /** Null when the run only asked for its plan. */
  state: RunState | null;
  /** Approvals this call used, so a sequential batch does not spend one approval on every story. */
  approvalsConsumed: number;
}

/** Runs the planned stages in order, stopping at a gate, a pause, or a failure. Saves progress after every stage. */
export async function executeRun(run: RunContext, phases: Phase[], options: CliOptions): Promise<RunResult> {
  const { config, app, workflow, stories, state, tracker, deps, log } = run;
  const { paths } = config;
  const productName = config.product.name;
  const keys = stories.map((story) => story.key).join(", ");
  const branch = run.scope.branch;
  const base = describeBases(app);
  const engine = deps.agent.engine;
  let approvalsLeft = options.approveAll ? Number.POSITIVE_INFINITY : options.approve ? 1 : 0;
  const approvalsAtStart = approvalsLeft;
  let progressed = false;

  const events = new RunEventLog(eventsFile(paths.stateDir, state.storyKey), paths.workspaceRoot);
  return withRunEvents(events, async () => {
    events.emit({
      type: "run_start",
      attempt: events.attempts() + 1,
      mode: options.only,
      engine,
      auth: deps.agent.auth,
      storyKeys: stories.map((story) => story.key),
      branch,
      base,
    });
    await remember(run, events, "running");
    const live = LiveProgress.for(run, phases, events);
    // The people who are not watching hear when a run needs them, finishes, or fails.
    events.subscribe((event) => {
      if (event.type !== "run_end") return;
      const lastDeployment = state.deployments?.at(-1);
      const message = runEndedMessage({
        runId: state.storyKey,
        owner: state.launch?.startedBy ?? options.startedBy,
        storyKeys: stories.map((story) => story.key),
        status: event.status,
        message: event.message ?? state.error,
        pendingGate: state.pendingGate,
        paused: Boolean(state.hold),
        application: app.name,
        summary: state.summary ?? stories[0]?.summary,
        mode: state.mode,
        pullRequests: (state.pullRequests ?? []).map((item) => item.url).filter((url): url is string => Boolean(url)),
        ...(state.rootCause ? { rootCause: { summary: state.rootCause.summary, confidence: state.rootCause.confidence, suspectFiles: state.rootCause.suspectFiles, proposedFix: state.rootCause.proposedFix } } : {}),
        ...(state.review ? { review: { passed: state.review.passed, rounds: state.review.rounds.length } } : {}),
        ...(state.integration ? { tests: { passed: state.integration.suites.reduce((total, suite) => total + (suite.passed ?? 0), 0), failed: state.integration.suites.reduce((total, suite) => total + (suite.failed ?? 0), 0) } } : {}),
        ...(lastDeployment ? { deployment: { environment: lastDeployment.environment, result: lastDeployment.result } } : {}),
        failedPhase: event.status === "failed" ? state.activePhase : undefined,
      });
      if (message) void notifier.send(message, `run:${state.storyKey}:${event.status}:${state.pendingGate ?? ""}:${events.attempts()}`);
    });
    try {
      await live?.flush("running");
      for (const phase of phases) {
        const alreadyDone = state.completedPhases.includes(phase);
        if (phase === "tracker_closeout") {
          if (alreadyDone && !progressed) continue;
        } else if (alreadyDone) {
          continue;
        }

        const batchId = options.batchKeys.length > 1 ? options.batchKeys.join("+") : "";
        if (cancelRequested(paths.stateDir, state.storyKey)) {
          clearCancel(paths.stateDir, state.storyKey);
          state.hold = "cancelled";
          state.error = undefined;
          state.activePhase = undefined;
          saveState(paths.stateDir, state);
          const message = `Cancelled before ${phase}. Nothing more will run. Resume the same run to start it again from this stage.`;
          log(message);
          events.phase = phase;
          events.emit({ type: "gate", message });
          events.phase = undefined;
          events.emit({ type: "run_end", status: "waiting", message });
          await remember(run, events, "waiting", message);
          await live?.flush("paused", message);
          return { story: stories[0], stories, app, workflow, phases, state, approvalsConsumed: consumed(approvalsAtStart, approvalsLeft) };
        }
        if (pauseRequested(paths.stateDir, state.storyKey) || (batchId && pauseRequested(paths.stateDir, batchId))) {
          clearPause(paths.stateDir, state.storyKey);
          if (batchId) clearPause(paths.stateDir, batchId);
          state.hold = "paused";
          state.error = undefined;
          state.activePhase = undefined;
          saveState(paths.stateDir, state);
          const message = `Paused before ${phase}. Resume the same run to continue from this stage.`;
          log(message);
          events.phase = phase;
          events.emit({ type: "gate", message });
          events.phase = undefined;
          events.emit({ type: "run_end", status: "waiting", message });
          await remember(run, events, "waiting", message);
          await live?.flush("paused", message);
          return { story: stories[0], stories, app, workflow, phases, state, approvalsConsumed: consumed(approvalsAtStart, approvalsLeft) };
        }

        if (phase.startsWith("gate_")) {
          if (approvalsLeft <= 0) {
            state.pendingGate = phase as Gate;
            saveState(paths.stateDir, state);
            const message = gateMessage(productName, phase, keys);
            log(message);
            events.phase = phase;
            events.emit({ type: "gate", message });
            events.phase = undefined;
            events.emit({ type: "run_end", status: "waiting", message });
            await remember(run, events, "waiting");
            await live?.flush("waiting", message);
            if (commentsEnabled(workflow)) {
              for (const story of stories) await tracker.addComment(story.key, message);
            }
            return { story: stories[0], stories, app, workflow, phases, state, approvalsConsumed: consumed(approvalsAtStart, approvalsLeft) };
          }
          approvalsLeft -= 1;
          state.pendingGate = undefined;
          state.approvals = [...(state.approvals ?? []), approvalOf(phase as Gate, options, paths, stories)];
          state.completedPhases.push(phase);
          saveState(paths.stateDir, state);
          log(`Approval accepted for ${gateName(phase)}.`);
          continue;
        }

        events.phase = phase;
        events.emit({ type: "phase_start" });
        const startedAt = Date.now();
        try {
          state.activePhase = phase;
          state.error = undefined;
          saveState(paths.stateDir, state);
          await live?.flush("running");
          await executeStage(phase, run);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          state.activePhase = phase;
          state.hold = undefined;
          state.error = message;
          saveState(paths.stateDir, state);
          events.emit({ type: "phase_end", status: "failed", durationMs: Date.now() - startedAt, message });
          events.phase = undefined;
          await live?.flush("failed", message);
          throw error;
        }
        await finishSubtask(run, phase, Date.now() - startedAt);
        events.emit({ type: "phase_end", status: "done", durationMs: Date.now() - startedAt });
        events.phase = undefined;
        if (!state.completedPhases.includes(phase)) state.completedPhases.push(phase);
        state.pendingGate = undefined;
        state.error = undefined;
        state.activePhase = undefined;
        progressed = true;
        saveState(paths.stateDir, state);
        await live?.flush("running");
      }

      if (progressed) await issueReceipt(run);
      log(`Completed ${keys}.`);
      events.emit({ type: "run_end", status: "completed" });
      await remember(run, events, "completed");
      await live?.flush("completed");
      return { story: stories[0], stories, app, workflow, phases, state, approvalsConsumed: consumed(approvalsAtStart, approvalsLeft) };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      events.emit({ type: "run_end", status: "failed", message });
      await remember(run, events, "failed", message);
      throw error;
    }
  });
}

function consumed(start: number, left: number) {
  if (!Number.isFinite(start)) return 0;
  return Math.max(0, start - left);
}

function gateName(phase: Phase) {
  return phase === "gate_implementation" ? "implementation" : phase === "gate_merge" ? "merge" : phase === "gate_deploy" ? "deploy" : "pull request";
}

function gateMessage(productName: string, phase: Phase, storyKey: string) {
  return `${productName} is waiting for ${gateName(phase)} approval on ${storyKey}. Re-run with --approve to continue.`;
}
