import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { loadState } from "../src/pipeline/core/state.js";
import { Intake, IntakeTracker } from "../src/pipeline/intake/intake.js";
import type { RunOutcome } from "../src/pipeline/intake/outcome.js";
import { normalizeIntake } from "../src/pipeline/intake/settings.js";
import { memoryStore } from "../src/pipeline/intake/store.js";
import { assessReadiness } from "../src/pipeline/grooming/groom.js";
import { progressDoc } from "../src/connectors/trackers/jira/live.js";
import type { LiveView } from "../src/connectors/trackers/types.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, testConfig, workspaceConfig } from "./helpers.js";

const view: LiveView = {
  state: "running",
  title: "Engineering Agent: ACME-1",
  stages: [{ label: "Impact analysis", status: "done" }, { label: "Development", status: "running", detail: "2 of 5 plan steps" }, { label: "Deploy", status: "pending" }],
  activity: "Running npm test",
  facts: [{ label: "Pull request", text: "core-api", url: "https://bitbucket.org/a/b/pull-requests/1" }, { label: "Branch", text: "ACME-1" }],
  updatedAt: "2026-01-01T10:00:00.123Z",
};

test("the live comment is a coloured panel with the stages, the activity, and links", () => {
  const doc = progressDoc(view) as { content: Array<{ type: string; attrs?: { panelType: string }; content: unknown[] }> };
  assert.equal(doc.content[0].type, "panel");
  assert.equal(doc.content[0].attrs?.panelType, "info");
  const json = JSON.stringify(doc);
  assert.match(json, /✅ Impact analysis/);
  assert.match(json, /⏳ Development/);
  assert.match(json, /\(2 of 5 plan steps\)/);
  assert.match(json, /⬜ Deploy/);
  assert.match(json, /Now: /);
  assert.match(json, /"href":"https:\/\/bitbucket.org\/a\/b\/pull-requests\/1"/);
  assert.match(json, /Last update 2026-01-01 10:00:00 UTC/);
  assert.equal((progressDoc({ ...view, state: "failed", note: "Build broke" }) as typeof doc).content[0].attrs?.panelType, "error");
  assert.equal((progressDoc({ ...view, state: "completed" }) as typeof doc).content[0].attrs?.panelType, "success");
  assert.equal((progressDoc({ ...view, state: "waiting" }) as typeof doc).content[0].attrs?.panelType, "note");
  assert.doesNotMatch(JSON.stringify(progressDoc({ ...view, state: "completed" })), /Now: /);
});

const prReport = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "x", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-7" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nx" }] }
\`\`\``;
const scm = (): ScmProvider => ({
  id: "bitbucket", label: "Bitbucket", location: "w", requestNoun: "pull request", credentialHint: "",
  canOpenPullRequests: () => true, newPullRequestUrl: () => "",
  openPullRequest: async (input) => ({ url: `https://bitbucket.org/acme-team/${input.repository}/pull-requests/7`, existing: false }),
}) as ScmProvider;

function liveConfig() {
  const { config, cleanup } = workspaceConfig();
  const workflowConfig = { ...config.workflowConfig, tracker: { ...config.workflowConfig.tracker, live_progress: true, live_interval_seconds: 2 } };
  return { config: { ...config, workflowConfig }, cleanup, stateDir: config.paths.stateDir };
}

function trackerWithLive(views: Array<{ key: string; view: LiveView; id?: string }>, failFirst = false) {
  let counter = 0;
  return fakeTracker(story("ACME-7", { subtasks: stageSubtasks() }), {
    upsertProgress: async (key, next, id) => {
      if (failFirst && counter === 0) {
        counter += 1;
        throw new Error("Jira 503");
      }
      views.push({ key, view: JSON.parse(JSON.stringify(next)), id });
      return id ?? `c${++counter}`;
    },
  });
}

const agent = () => fakeAgent({
  launch: async () => ({ agentId: "local-1", runId: "r" }),
  followUp: async (agentId) => ({ agentId, runId: "r" }),
  waitForRun: async () => ({ id: "r", status: "FINISHED", result: prReport }),
});

test("a run edits one comment on its story: the same comment id at every stage, ending finished", async () => {
  const { config, cleanup, stateDir } = liveConfig();
  const views: Array<{ key: string; view: LiveView; id?: string }> = [];
  try {
    await runOrchestrator(parseArgs(["ACME-7", "--skip=impact-analysis,developer-testing", "--approve-all"]), deps(config, { tracker: trackerWithLive(views), agent: agent(), scmFor: () => scm() }));
    assert.ok(views.length >= 4);
    assert.equal(views[0].id, undefined, "the first call creates the comment");
    assert.ok(views.slice(1).every((item) => item.id === "c1"), "every later call edits that comment");
    assert.equal(views.at(-1)!.view.state, "completed");
    assert.ok(views.at(-1)!.view.stages.every((stage) => stage.status === "done"));
    assert.ok(views.some((item) => item.view.stages.some((stage) => stage.status === "running")));
    assert.match(JSON.stringify(views.at(-1)!.view.facts), /pull-requests\/7/);
    assert.equal(loadState(stateDir, "ACME-7")?.liveComments?.["ACME-7"], "c1");
  } finally {
    cleanup();
  }
});

test("a run stopped at a gate shows as waiting, and a failure shows the reason on the stage", async () => {
  const { config, cleanup } = liveConfig();
  const views: Array<{ key: string; view: LiveView; id?: string }> = [];
  try {
    await runOrchestrator(parseArgs(["ACME-7", "--skip=impact-analysis,developer-testing"]), deps(config, { tracker: trackerWithLive(views), agent: agent(), scmFor: () => scm() }));
    const last = views.at(-1)!.view;
    assert.equal(last.state, "waiting");
    assert.equal(last.stages.find((stage) => stage.status === "waiting")?.label, "Wait for pull request approval");
    assert.match(last.note ?? "", /waiting for pull request approval/);
  } finally {
    cleanup();
  }
  const failing = liveConfig();
  const failedViews: Array<{ key: string; view: LiveView; id?: string }> = [];
  try {
    const broken = fakeAgent({ launch: async () => { throw new Error("agent exploded"); } });
    await assert.rejects(() => runOrchestrator(parseArgs(["ACME-7", "--skip=impact-analysis,developer-testing", "--approve-all"]), deps(failing.config, { tracker: trackerWithLive(failedViews), agent: broken })), /agent exploded/);
    const last = failedViews.at(-1)!.view;
    assert.equal(last.state, "failed");
    assert.match(last.note ?? "", /agent exploded/);
    assert.equal(last.stages.find((stage) => stage.status === "failed")?.label, "Development and unit tests");
  } finally {
    failing.cleanup();
  }
});

test("a tracker that refuses the update never stops the run, and the run still finishes", async () => {
  const { config, cleanup } = liveConfig();
  const views: Array<{ key: string; view: LiveView; id?: string }> = [];
  const logs: string[] = [];
  try {
    const result = await runOrchestrator(parseArgs(["ACME-7", "--skip=impact-analysis,developer-testing", "--approve-all"]), deps(config, { tracker: trackerWithLive(views, true), agent: agent(), scmFor: () => scm(), log: (line) => logs.push(line) }));
    assert.equal(result.state?.completedPhases.at(-1), "tracker_closeout");
    assert.match(logs.join("\n"), /Live progress on ACME-7: Jira 503/);
    assert.equal(views.at(-1)!.view.state, "completed");
  } finally {
    cleanup();
  }
});

test("live progress is off unless the workflow turns it on, and a local story has no comment to edit", async () => {
  const { config, cleanup } = workspaceConfig();
  const views: Array<{ key: string; view: LiveView; id?: string }> = [];
  try {
    await runOrchestrator(parseArgs(["ACME-7", "--skip=impact-analysis,developer-testing", "--approve-all"]), deps(config, { tracker: trackerWithLive(views), agent: agent(), scmFor: () => scm() }));
    assert.equal(views.length, 0);
  } finally {
    cleanup();
  }
});

test("a story being groomed moves to the grooming status first, then to needs-info or on to the claim", async () => {
  const settings = normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", grooming_status: "Grooming", claim_status: "AI In Progress", needs_info_status: "Needs Info", grooming: { enabled: true } });
  const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const moves: string[] = [];
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { summary: "Show admin role on the profile page", description: "As an admin I want to see my role on the profile page.\n\nAcceptance criteria\n- The profile shows the role name" }),
    getStatus: async () => "AI Implementation",
    findByStatus: async () => [{ key: "ACME-1", status: "AI Implementation" }],
    addComment: async () => {},
    transitionTo: async (_key, status) => void moves.push(status),
  };
  const make = (ready: boolean) => new Intake({
    settings, applications: [acme], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args),
    startRun: async (options) => ({ id: options.storyKey, outcome: new Promise<RunOutcome>(() => {}) }),
    store: memoryStore(), log: () => {}, productName: "Engineering Agent",
    groom: async (_app, item) => assessReadiness(ready ? item : { ...item, description: "Broken." }, undefined, []),
  });
  await make(true).poll();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(moves, ["Grooming", "AI In Progress"]);
  moves.length = 0;
  await make(false).poll();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(moves, ["Grooming", "Needs Info"]);
});
