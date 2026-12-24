import assert from "node:assert/strict";
import test from "node:test";
import { stageSubtaskParent } from "../src/platform/run/phases.js";
import { finishSubtask, startSubtask } from "../src/pipeline/stages/subtasks.js";

function fakeRun(enabled: boolean) {
  const moves: string[] = [];
  const run = {
    stories: [{ key: "K-1" }],
    state: { storyKey: "K-1", subtasks: { impactAnalysis: "K-2" }, storySubtasks: {} },
    workflow: { tracker_updates: true, tracker: { update_subtask_status: enabled, subtask_start_status: "In Progress", subtask_done_path: ["In Progress", "Done"] } },
    tracker: { transitionTo: async (key: string, status: string) => void moves.push(`${key}:${status}`) },
    log: () => {},
  };
  return { run: run as never, moves };
}

test("investigating a sub-task does not create another sub-task", () => {
  assert.equal(stageSubtaskParent({ key: "APP-3893", parentKey: "APP-3643" }), undefined);
  assert.equal(stageSubtaskParent({ key: "APP-3643" }), "APP-3643");
});

test("a stage's sub-task moves to In Progress and then along the path to Done", async () => {
  const { run, moves } = fakeRun(true);
  await startSubtask(run, "impact_analysis");
  await finishSubtask(run, "impact_analysis");
  assert.deepEqual(moves, ["K-2:In Progress", "K-2:In Progress", "K-2:Done"]);
});

test("sub-tasks are left alone when the setting is off or the phase has none", async () => {
  const off = fakeRun(false);
  await finishSubtask(off.run, "impact_analysis");
  const none = fakeRun(true);
  await finishSubtask(none.run, "pr_review");
  assert.deepEqual([...off.moves, ...none.moves], []);
});

test("a Done that needs Time Spent gets a worklog and is tried again", async () => {
  const { run, moves } = fakeRun(true);
  const tracker = (run as never as { tracker: Record<string, unknown> }).tracker;
  let refused = true;
  tracker.transitionTo = async (key: string, status: string) => {
    if (status === "Done" && refused) throw new Error('Jira 400: {"errorMessages":["Please add Time Spent on this issue"]}');
    moves.push(`${key}:${status}`);
  };
  tracker.addWorklog = async (key: string, seconds: number) => {
    refused = false;
    moves.push(`${key}:worklog ${seconds}`);
  };
  (run as never as { config: unknown }).config = { product: { name: "Agent" } };
  await finishSubtask(run, "impact_analysis", 125000);
  assert.deepEqual(moves, ["K-2:In Progress", "K-2:worklog 125", "K-2:Done"]);
});

test("the work sub-tasks written from the impact analysis follow the development stage, and only those of this run", async () => {
  const { run, moves } = fakeRun(true);
  const state = (run as never as { state: Record<string, unknown> }).state;
  state.subtasks = { impactAnalysis: "K-2", developerTesting: "K-9" };
  state.workItemSubtasks = { "K-1": ["K-5", "K-6", "K-9"] };
  await startSubtask(run, "development");
  await finishSubtask(run, "development");
  assert.deepEqual(moves, ["K-5:In Progress", "K-6:In Progress", "K-5:In Progress", "K-5:Done", "K-6:In Progress", "K-6:Done"]);
});

test("without work sub-tasks, development moves nothing", async () => {
  const { run, moves } = fakeRun(true);
  await finishSubtask(run, "development");
  assert.deepEqual(moves, []);
});
