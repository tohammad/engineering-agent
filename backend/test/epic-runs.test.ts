import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import type { IssueTracker, RoadmapIssue } from "../src/connectors/trackers/types.js";
import { EpicRuns } from "../src/features/epic-runs/index.js";
import { classify, nextActions, orderChain, type ChainStory } from "../src/features/epic-runs/model.js";
import type { Application } from "../src/types.js";

const issue = (key: string, fields: Partial<RoadmapIssue> = {}): RoadmapIssue => ({
  key,
  summary: `Story ${key}`,
  type: "Story",
  status: "To Do",
  statusCategory: "new",
  parentKey: "E-1",
  labels: [],
  created: "",
  blockedBy: [],
  ...fields,
});

const story = (key: string, fields: Partial<ChainStory> = {}): ChainStory => ({
  key,
  summary: key,
  jiraStatus: "To Do",
  category: "new",
  pullRequests: [],
  merged: false,
  retargeted: false,
  status: "pending",
  ...fields,
});

test("the chain follows the blocking links, then key order, and leaves out what is not built", () => {
  const issues = [
    issue("S-5", { blockedBy: ["S-3"] }),
    issue("S-4", { blockedBy: ["S-3", "T-9"] }),
    issue("S-3"),
    issue("T-9", { type: "Task" }),
    issue("S-6"),
    issue("S-7", { type: "Sub-task", parentKey: "S-3" }),
  ];
  assert.deepEqual(orderChain(issues, "E-1", ["s-6"]), { keys: ["S-3", "S-4", "S-5"], leftOut: [{ key: "T-9", reason: "Task is not built" }, { key: "S-6", reason: "excluded" }] });
  assert.throws(() => orderChain([issue("S-1", { blockedBy: ["S-2"] }), issue("S-2", { blockedBy: ["S-1"] })], "E-1"), /block each other/);
});

test("a story's status comes from the tracker, the intake and its run", () => {
  const names = { active: ["AI Implementation", "AI In Progress"], stuck: ["AI Failed", "Needs Info"] };
  const facts = story("S-1");
  assert.equal(classify(facts, names).status, "pending");
  assert.equal(classify({ ...facts, category: "done" }, names).status, "done");
  assert.equal(classify({ ...facts, intake: "running" }, names).status, "running");
  assert.equal(classify({ ...facts, released: "master", jiraStatus: "AI In Progress" }, names).status, "running");
  assert.equal(classify({ ...facts, jiraStatus: "AI Failed" }, names).status, "stuck");
  assert.equal(classify({ ...facts, jiraStatus: "AI Review", intake: "done", pullRequests: ["pr"] }, names).status, "delivered");
  assert.deepEqual(classify({ ...facts, released: "master", jiraStatus: "To Do" }, names), { status: "stuck", reason: "handed over but not picked up (To Do)" });
  // A person moved a story whose run failed to the done status: the tracker wins, so the chain goes on.
  const withDone = { ...names, delivered: ["AI Review"] };
  assert.equal(classify({ ...facts, released: "master", jiraStatus: "AI Review", intake: "failed", pullRequests: ["pr"] }, withDone).status, "delivered");
  assert.equal(classify({ ...facts, released: "master", jiraStatus: "AI Review", intake: "failed", pullRequests: [] }, withDone).status, "stuck");
  assert.equal(classify({ ...facts, released: "master", jiraStatus: "AI Failed", intake: "failed", pullRequests: ["pr"] }, withDone).status, "stuck");
  assert.equal(classify({ ...facts, released: "master", jiraStatus: "AI Review", intake: "running", pullRequests: ["pr"] }, withDone).status, "running");
});

test("stories are released one at a time, each from the branch of the one before it", () => {
  assert.deepEqual(nextActions([story("S-1"), story("S-2")], "master").release, { key: "S-1", from: "master" });
  const delivered = story("S-1", { status: "delivered", branch: "S-1", pullRequests: ["pr1"], released: "master" });
  assert.deepEqual(nextActions([delivered, story("S-2")], "master").release, { key: "S-2", from: "S-1" });
  assert.deepEqual(nextActions([{ ...delivered, merged: true }, story("S-2")], "master").release, { key: "S-2", from: "master" }, "a merged story's work is already in the base");
  assert.deepEqual(nextActions([story("S-1", { status: "running", reason: "AI In Progress" }), story("S-2")], "master"), { retarget: [], waitingOn: { key: "S-1", reason: "AI In Progress" }, finished: false });
  const stuck = nextActions([delivered, story("S-2", { status: "stuck", reason: "AI Failed" }), story("S-3")], "master");
  assert.equal(stuck.release, undefined, "nothing after a stuck story is started");
  assert.deepEqual(stuck.waitingOn, { key: "S-2", reason: "AI Failed" });
});

test("a stacked pull request moves to the base once the story below it is merged, and then the run is finished", () => {
  const first = story("S-1", { status: "delivered", branch: "S-1", pullRequests: ["pr1"], released: "master" });
  const second = story("S-2", { status: "delivered", branch: "S-2", pullRequests: ["pr2"], released: "S-1" });
  assert.deepEqual(nextActions([first, second], "master"), { retarget: [], waitingOn: { key: "S-1", reason: "its pull request is waiting to be merged" }, finished: false });
  assert.deepEqual(nextActions([{ ...first, merged: true }, second], "master"), { retarget: [{ key: "S-2", urls: ["pr2"], to: "master" }], finished: false });
  assert.deepEqual(nextActions([{ ...first, merged: true }, { ...second, retargeted: true }], "master"), { retarget: [], finished: true });
  assert.deepEqual(nextActions([first, second], "master", true), { retarget: [], finished: true }, "with every pull request into the base, nothing waits for a merge");
});

/** An epic with three stories in a chain, a tracker, Bitbucket and an intake that only record what they are asked. */
function harness(stateDir: string) {
  const jira = new Map<string, RoadmapIssue>([
    ["S-1", issue("S-1")],
    ["S-2", issue("S-2", { blockedBy: ["S-1"] })],
    ["S-3", issue("S-3", { blockedBy: ["S-2"] })],
  ]);
  const runs = new Map<string, { branch?: string; pullRequests: Array<{ url?: string }> }>();
  const intake = new Map<string, string>();
  const merged = new Set<string>();
  const calls: string[] = [];
  const tracker = {
    label: "Jira",
    listRoadmap: async () => [...jira.values()],
    setFields: async (key: string, values: Record<string, string>) => (calls.push(`set ${key} ${JSON.stringify(values)}`), { skipped: [] }),
    addLabel: async (key: string, label: string) => void calls.push(`label ${key} ${label}`),
    transitionTo: async (key: string, status: string) => {
      calls.push(`move ${key} ${status}`);
      jira.set(key, { ...jira.get(key)!, status });
    },
  } as unknown as IssueTracker;
  const scm = {
    label: "Bitbucket",
    pullRequestStatus: async (url: string) => ({ state: merged.has(url) ? "MERGED" : "OPEN" }),
    updatePullRequestDestination: async (url: string, to: string) => void calls.push(`retarget ${url} ${to}`),
  } as unknown as ScmProvider;
  const app = { id: "acme", enabled: true } as Application;
  const make = () =>
    new EpicRuns({
      stateDir,
      applications: () => [app],
      trackerFor: () => tracker,
      scmFor: () => scm,
      intake: {
        receive: async (key) => (calls.push(`receive ${key}`), intake.set(key, "running"), { accepted: true }),
        stateOf: (key) => intake.get(key),
      },
      settings: { triggerStatus: "AI Implementation", claimStatus: "AI In Progress", waitingStatus: "AI Waiting", failedStatus: "AI Failed", needsInfoStatus: "Needs Info", targetBranchField: "Target branch", noDeployLabel: "no-deploy" },
      runAsOwner: (_owner, work) => work(),
      runState: (key) => runs.get(key) ?? null,
      log: () => {},
    });
  /** The intake finished a story: its branch is pushed, its pull request open, and it waits for review. */
  const deliver = (key: string) => {
    intake.set(key, "done");
    runs.set(key, { branch: key, pullRequests: [{ url: `pr-${key}` }] });
    jira.set(key, { ...jira.get(key)!, status: "AI Review", statusCategory: "indeterminate" });
  };
  return { make, deliver, merged, calls };
}

test("an epic run that deploys each story does not label it to skip the deploy", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "epic-runs-"));
  try {
    const { make, calls } = harness(stateDir);
    await make().start({ applicationId: "acme", epicKey: "E-1", base: "master", exclude: [], deploy: true, owner: "me" });
    assert.deepEqual(calls, ['set S-1 {"Target branch":"master"}', "move S-1 AI Implementation", "receive S-1"]);
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("an epic run hands each story to the intake on the branch of the one before, survives a restart, and moves stacked pull requests after a merge", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "epic-runs-"));
  try {
    const { make, deliver, merged, calls } = harness(stateDir);
    const runs = make();
    const view = await runs.start({ applicationId: "acme", epicKey: "E-1", base: "master", exclude: [], prInto: "previous", owner: "me" });
    assert.deepEqual(calls, ['set S-1 {"Target branch":"master"}', "label S-1 no-deploy", "move S-1 AI Implementation", "receive S-1"]);
    assert.equal(view.run.message, "Handed over S-1, starting from master.");

    calls.length = 0;
    await runs.tick();
    assert.deepEqual(calls, [], "nothing new while S-1 is being built");

    deliver("S-1");
    // A new instance on the same files: everything is read again, nothing is held in memory.
    const restarted = make();
    await restarted.tick();
    assert.deepEqual(calls, ['set S-2 {"Target branch":"S-1"}', "label S-2 no-deploy", "move S-2 AI Implementation", "receive S-2"]);
    await restarted.tick();
    assert.equal(calls.filter((call) => call === "receive S-2").length, 1, "a story is handed over once");

    calls.length = 0;
    deliver("S-2");
    merged.add("pr-S-1");
    await restarted.tick();
    assert.deepEqual(calls, ["retarget pr-S-2 master", 'set S-3 {"Target branch":"S-2"}', "label S-3 no-deploy", "move S-3 AI Implementation", "receive S-3"]);

    calls.length = 0;
    restarted.pause("E-1");
    deliver("S-3");
    merged.add("pr-S-2");
    await restarted.tick();
    assert.deepEqual(calls, [], "a paused run does nothing");
    await restarted.resume("E-1");
    assert.deepEqual(calls, ["retarget pr-S-3 master"]);
    assert.equal(restarted.store.get("E-1")?.state, "finished");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("by default every pull request goes to the base, and each story starts from the branch of the one before", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "epic-runs-"));
  try {
    const { make, deliver, calls } = harness(stateDir);
    const runs = make();
    await runs.start({ applicationId: "acme", epicKey: "E-1", base: "feature/E-1", exclude: [], owner: "me" });
    assert.deepEqual(calls, ['set S-1 {"Target branch":"feature/E-1"}', "label S-1 no-deploy", "move S-1 AI Implementation", "receive S-1"]);
    assert.equal(runs.startFrom("S-1"), undefined, "the first story starts from the base itself");

    calls.length = 0;
    deliver("S-1");
    await runs.tick();
    assert.deepEqual(calls, ['set S-2 {"Target branch":"feature/E-1"}', "label S-2 no-deploy", "move S-2 AI Implementation", "receive S-2"]);
    assert.equal(runs.startFrom("S-2"), "S-1", "the intake starts S-2 from S-1's branch");

    calls.length = 0;
    deliver("S-2");
    await runs.tick();
    deliver("S-3");
    await runs.tick();
    assert.ok(!calls.some((call) => call.startsWith("retarget")), "nothing is moved: every pull request already goes to the base");
    assert.equal(runs.store.get("E-1")?.state, "finished", "finished once every story is delivered, without waiting for merges");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
