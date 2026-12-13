import { RunContext } from "../core/deps.js";
import { findSubtask, stageSubtaskParent } from "../../platform/run/phases.js";
import { emitRunEvent } from "../../platform/run/events.js";
import { hasDetailedDevelopmentSubtasks } from "../core/subtask-docs.js";
import { Phase, RunState, Story, SubtaskKind, Workflow } from "../../types.js";

export async function ensureSubtasks(run: RunContext, kind: SubtaskKind, enabled: boolean, description: string) {
  for (const story of run.stories) {
    const key = await ensureSubtask(run, story, savedSubtask(run.state, story.key, kind), kind, enabled, description);
    rememberSubtask(run.state, story.key, kind, key);
  }
  const phases: Record<SubtaskKind, Phase> = { impact: "impact_analysis", development: "development", testing: "developer_testing", integration: "integration_testing" };
  await startSubtask(run, phases[kind]);
}

async function ensureSubtask(run: RunContext, story: Story, saved: string | undefined, kind: SubtaskKind, enabled: boolean, description: string) {
  const { workflow, log } = run;
  const titles = workflow.tracker.subtask_titles;
  const existing = findSubtask(story.subtasks, kind, titles);
  if (existing) return existing.key;
  if (kind === "development" && hasDetailedDevelopmentSubtasks(story, titles)) {
    log(`${story.key} already has detailed development subtasks. Leaving the generic ${titles.development} issue uncreated.`);
    return undefined;
  }
  if (saved) return saved;
  if (!enabled || !workflow.tracker.create_subtasks) return undefined;
  const parentKey = stageSubtaskParent(story);
  if (!parentKey) {
    log(`${story.key} is already a sub-task, so no ${titles[kind]} issue is created.`);
    return undefined;
  }
  const created = await run.tracker.createSubtask(parentKey, titles[kind], description, subtaskIssueTypes(workflow, kind));
  emitRunEvent({ type: "subtask", key: created.key, title: titles[kind] });
  story.subtasks.push({ key: created.key, summary: titles[kind], status: "To Do" });
  return created.key;
}

function savedSubtask(state: RunState, storyKey: string, kind: SubtaskKind) {
  const field = subtaskField(kind);
  return state.storySubtasks?.[storyKey]?.[field] ?? (storyKey === state.storyKey ? state.subtasks[field] : undefined);
}

function rememberSubtask(state: RunState, storyKey: string, kind: SubtaskKind, key?: string) {
  if (!key) return;
  const field = subtaskField(kind);
  state.storySubtasks = state.storySubtasks ?? {};
  state.storySubtasks[storyKey] = state.storySubtasks[storyKey] ?? {};
  state.storySubtasks[storyKey][field] = key;
  if (storyKey === state.storyKey || !state.subtasks[field]) state.subtasks[field] = key;
}

function subtaskIssueTypes(workflow: Workflow, kind: SubtaskKind) {
  return [...new Set([workflow.tracker.subtask_issue_types[kind], workflow.tracker.subtask_issue_type].filter(Boolean))];
}

function subtaskField(kind: SubtaskKind) {
  if (kind === "impact") return "impactAnalysis" as const;
  if (kind === "development") return "development" as const;
  if (kind === "integration") return "integrationTesting" as const;
  return "developerTesting" as const;
}

export function subtaskFor(state: RunState, storyKey: string, phase: Phase) {
  const kinds: Partial<Record<Phase, SubtaskKind>> = {
    impact_analysis: "impact",
    development: "development",
    developer_testing: "testing",
    integration_testing: "integration",
  };
  const kind = kinds[phase];
  if (!kind) return undefined;
  return savedSubtask(state, storyKey, kind);
}

/** Moves an issue through the statuses in order. A step with no transition is skipped, and a failure never stops the run. */
export async function moveThrough(run: RunContext, key: string, path: string[], spentSeconds = 60) {
  const text = (error: unknown) => (error instanceof Error ? error.message : String(error));
  for (const status of path) {
    try {
      await run.tracker.transitionTo(key, status);
    } catch (error) {
      // A workflow that requires "Time Spent" to close an issue: record the time the stage took, then try once more.
      if (!/time spent|worklog/i.test(text(error)) || !run.tracker.addWorklog) {
        run.log(`Could not move ${key} to ${status}: ${text(error)}`);
        continue;
      }
      try {
        await run.tracker.addWorklog(key, spentSeconds, `Time taken by ${run.config.product.name} for this stage.`);
        await run.tracker.transitionTo(key, status);
      } catch (retry) {
        run.log(`Could not move ${key} to ${status}: ${text(retry)}`);
      }
    }
  }
}

function subtaskStatusOn(run: RunContext) {
  return run.workflow.tracker_updates && run.workflow.tracker.update_subtask_status === true;
}

/**
 * The sub-tasks that follow a stage: its own stage sub-task and, for development, the per-repository work items this run wrote from the
 * impact analysis (the generic Development issue is not created when those exist). Sub-tasks from earlier runs are left alone, and a
 * work item that is also a stage sub-task (a "Developer testing" item matched as the testing one) is moved once, by its own stage.
 */
export function subtasksFollowing(state: RunState, storyKey: string, phase: Phase): string[] {
  const keys = new Set<string>();
  const own = subtaskFor(state, storyKey, phase);
  if (own) keys.add(own);
  if (phase === "development") {
    const staged = new Set((["impact", "testing", "integration"] as const).map((kind) => savedSubtask(state, storyKey, kind)));
    for (const key of state.workItemSubtasks?.[storyKey] ?? []) if (!staged.has(key)) keys.add(key);
  }
  return [...keys];
}

/** A stage began: its sub-tasks are now In Progress. */
export async function startSubtask(run: RunContext, phase: Phase) {
  if (!subtaskStatusOn(run)) return;
  for (const story of run.stories) {
    for (const key of subtasksFollowing(run.state, story.key, phase)) await moveThrough(run, key, [run.workflow.tracker.subtask_start_status ?? "In Progress"]);
  }
}

/** A stage finished: its sub-tasks go along the path to done. */
export async function finishSubtask(run: RunContext, phase: Phase, durationMs = 60000) {
  if (!subtaskStatusOn(run)) return;
  for (const story of run.stories) {
    for (const key of subtasksFollowing(run.state, story.key, phase)) await moveThrough(run, key, run.workflow.tracker.subtask_done_path ?? ["In Progress", "Done"], durationMs / 1000);
  }
}
