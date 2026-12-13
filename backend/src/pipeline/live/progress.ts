import path from "node:path";

import { RunContext } from "../core/deps.js";
import { phaseLabels } from "../../platform/run/phases.js";
import type { RunEvent, RunEventLog } from "../../platform/run/events.js";
import { saveState } from "../core/state.js";
import type { LiveView } from "../../connectors/trackers/types.js";
import { Phase } from "../../types.js";

const clip = (text: string, max = 140) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The run as it should look on its story. Pure, so it can be tested without a tracker. */
export function liveView(run: Pick<RunContext, "state" | "stories" | "config" | "app" | "scope" | "deps"> & { workflow?: Pick<RunContext["workflow"], "bug_investigation" | "development"> }, phases: Phase[], mood: LiveView["state"], extra: { activity?: string; note?: string; tests?: string; plan?: string } = {}): LiveView {
  const { state, config } = run;
  const labels = phaseLabels(run.deps.tracker.label);
  const stages: LiveView["stages"] = phases.map((phase) => {
    const label = labels[phase] ?? phase;
    if (state.completedPhases.includes(phase)) return { label, status: "done" };
    if (state.pendingGate === phase) return { label, status: "waiting" };
    if (state.activePhase === phase) return { label, status: state.error ? "failed" : mood === "waiting" || mood === "paused" ? "waiting" : "running", detail: phase === "development" ? extra.plan : undefined };
    return { label, status: "pending" };
  });
  // A run that only investigates a bug has no branch, tests, or acceptance criteria to show: its result is the root cause.
  const investigateOnly = Boolean(run.workflow?.bug_investigation) && !run.workflow?.development;
  const facts: LiveView["facts"] = [];
  if (state.rootCause) {
    facts.push({ label: `Root cause (${state.rootCause.confidence} confidence)`, text: clip(state.rootCause.summary, 400) });
    if (state.rootCause.proposedFix) facts.push({ label: "Proposed fix", text: clip(state.rootCause.proposedFix, 300) });
    if (state.rootCause.suspectFiles.length) facts.push({ label: "Look at", text: state.rootCause.suspectFiles.slice(0, 4).join(", ") });
    facts.push({ label: "Full report", text: `ROOT_CAUSE_${run.stories[0]?.key ?? ""}.md, attached to this bug and posted as a comment` });
  }
  if (!investigateOnly) facts.push({ label: "Branch", text: run.scope.branch });
  for (const pr of state.pullRequests.filter((item) => item.url)) facts.push({ label: "Pull request", text: pr.repository || "open", url: pr.url });
  if (extra.tests && !investigateOnly) facts.push({ label: "Tests", text: extra.tests });
  if (state.integration) facts.push({ label: "Integration", text: `${state.integration.passed ? "passed" : "failing"} (${state.integration.suites.length} suite${state.integration.suites.length === 1 ? "" : "s"})` });
  if (state.review) facts.push({ label: "Review", text: `${state.review.level} ${state.review.passed ? "passed" : "blocked"}, round ${state.review.rounds.length}` });
  for (const merge of state.merges ?? []) facts.push({ label: "Merged", text: `${merge.repository}${merge.commit ? ` ${merge.commit.slice(0, 8)}` : ""}`, url: merge.url });
  for (const deployment of state.deployments ?? []) {
    facts.push({ label: "Deploy", text: `${deployment.environment} ${deployment.result.toLowerCase()}${deployment.verification ? (deployment.verification.passed ? ", healthy" : ", health check failed") : ""}`, url: deployment.url });
  }
  const failure = state.buildFailures?.at(-1);
  if (failure) facts.push({ label: "Build failure", text: `${failure.category}, ${failure.action.replace(/_/g, " ")}` });
  if (state.evidence && !investigateOnly) facts.push({ label: "Evidence", text: `${state.evidence.summary.verified} of ${state.evidence.summary.total} criteria verified, risk ${state.evidence.risk.level}` });
  if (state.evidence?.report && !investigateOnly) facts.push({ label: "Report", text: path.basename(state.evidence.report) });
  return {
    state: mood,
    title: `${config.product.name}: ${run.stories.map((story) => story.key).join(", ")}`,
    stages,
    activity: mood === "running" ? extra.activity : undefined,
    facts,
    note: extra.note,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Keeps one comment on each story current while a run goes: the stages, what the agent is doing, and the links. It is
 * edited in place, so it does not notify anyone each time. Edits are spaced out, a stage change goes out at once, and
 * a tracker problem is logged and never stops the run.
 */
export class LiveProgress {
  private mood: LiveView["state"] = "running";
  private extra: { activity?: string; note?: string; tests?: string; plan?: string } = {};
  private last = 0;
  private timer: NodeJS.Timeout | undefined;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private readonly run: RunContext,
    private readonly phases: Phase[],
    private readonly minIntervalMs: number,
    events: RunEventLog
  ) {
    events.subscribe((event) => this.onEvent(event));
  }

  static for(run: RunContext, phases: Phase[], events: RunEventLog) {
    const { workflow, deps, stories } = run;
    if (!workflow.tracker_updates || !workflow.tracker.live_progress || !deps.tracker.upsertProgress) return undefined;
    if (stories.every((story) => story.local)) return undefined;
    return new LiveProgress(run, phases, (workflow.tracker.live_interval_seconds ?? 8) * 1000, events);
  }

  /** Sends the current view now. Call at every stage change. */
  async flush(mood: LiveView["state"] = this.mood, note?: string) {
    this.mood = mood;
    if (note !== undefined) this.extra.note = note;
    if (mood !== "running") this.extra.activity = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.last = Date.now();
    this.chain = this.chain.then(() => this.send()).catch(() => {});
    await this.chain;
  }

  private onEvent(event: RunEvent) {
    if (event.type === "tool_start" && event.kind !== "plan") this.extra.activity = clip(event.title);
    else if (event.type === "plan") {
      const done = event.items.filter((item) => item.status === "completed").length;
      this.extra.plan = `${done} of ${event.items.length} plan steps`;
    } else if (event.type === "tool_end" && event.test) this.extra.tests = `${event.test.passed} passed, ${event.test.failed} failed (${event.test.scope})`;
    else return;
    this.schedule();
  }

  private schedule() {
    if (this.timer || this.mood !== "running") return;
    const wait = Math.max(0, this.last + this.minIntervalMs - Date.now());
    this.timer = setTimeout(() => void this.flush(), wait);
    this.timer.unref();
  }

  private async send() {
    const { run } = this;
    const tracker = run.deps.tracker;
    const view = liveView(run, this.phases, this.mood, this.extra);
    for (const story of run.stories.filter((item) => !item.local)) {
      try {
        const id = await tracker.upsertProgress!(story.key, view, run.state.liveComments?.[story.key]);
        if (id && run.state.liveComments?.[story.key] !== id) {
          run.state.liveComments = { ...(run.state.liveComments ?? {}), [story.key]: id };
          saveState(run.config.paths.stateDir, run.state);
        }
      } catch (error) {
        run.log(`Live progress on ${story.key}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
