import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { resolveWorkflow } from "../src/platform/config/index.js";
import { planPhases } from "../src/platform/run/phases.js";
import { loadState } from "../src/pipeline/core/state.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { claudeOptions } from "../src/connectors/engines/claude.js";
import { Intake, IntakeTracker } from "../src/pipeline/intake/intake.js";
import { argsWithLabels } from "../src/pipeline/intake/labels.js";
import type { RunOutcome } from "../src/pipeline/intake/outcome.js";
import { normalizeIntake } from "../src/pipeline/intake/settings.js";
import { memoryStore } from "../src/pipeline/intake/store.js";
import { normalizeIntegration, suitesForRun } from "../src/pipeline/integration/settings.js";
import { optionsForResume, profileArgs } from "../src/interfaces/server/console-api.js";
import type { CliOptions } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, testConfig, workspaceConfig } from "./helpers.js";

test("a run's profile comes from flags: effort, stages to switch on, gates to add, and suites to use or leave out", () => {
  const options = parseArgs(["ACME-1", "--effort=LOW", "--with=test-design,developer-testing", "--gate=pr", "--gate=deploy", "--with-suite=ui-e2e", "--skip-suite=unit", "--skip=integration-testing", "--skip=unit-tests"]);
  assert.equal(options.effort, "low");
  assert.deepEqual(options.enable, ["test-design", "developer-testing"]);
  assert.deepEqual(options.gates, ["pr", "deploy"]);
  assert.deepEqual(options.withSuites, ["ui-e2e"]);
  assert.deepEqual(options.skipSuites, ["unit"]);
  assert.deepEqual(options.skip, ["integration-testing", "unit-tests"], "every --skip counts, not only the first");
  assert.equal(parseArgs(["ACME-1"]).effort, undefined);
  assert.throws(() => parseArgs(["ACME-1", "--effort=turbo"]), /Unknown --effort=turbo/);
  assert.throws(() => parseArgs(["ACME-1", "--gate=everything"]), /Unknown --gate=everything/);
});

test("a run can switch a stage on and add gates, and can leave a stage out; a gate can only be added", () => {
  const config = testConfig();
  const base = config.workflowConfig;
  const off = { ...base, defaults: { ...base.defaults, test_design: false, developer_testing: false }, gates: { ...base.gates, approve_before_pr: false } };
  const plain = planPhases(resolveWorkflow(off, "full"));
  assert.equal(plain.includes("test_design"), false);
  assert.equal(resolveWorkflow(off, "full").developer_testing, false, "the stage's work is off (its subtask may still be planned)");
  assert.equal(plain.includes("gate_pr"), false);

  const controlled = resolveWorkflow(off, "full", [], { enables: ["test-design", "developer-testing"], gates: ["pr", "deploy"] });
  const phases = planPhases(controlled);
  assert.ok(phases.includes("test_design") && phases.includes("gate_pr"));
  assert.equal(controlled.developer_testing, true);
  assert.equal(controlled.gates.approve_before_deploy, true);

  // --skip wins over --with, and a gate the defaults already require stays.
  const both = resolveWorkflow({ ...off, gates: { ...off.gates, approve_before_pr: true } }, "full", ["test-design"], { enables: ["test-design"], gates: [] });
  assert.equal(planPhases(both).includes("test_design"), false);
  assert.equal(both.gates.approve_before_pr, true, "a run cannot remove a gate");
});

test("optional suites run only when asked for, and a run can leave any suite out", () => {
  const settings = normalizeIntegration({ suites: [{ name: "unit", command: "a" }, { name: "api", command: "b" }, { name: "ui-e2e", command: "c", optional: true }] }, "acme", []);
  assert.deepEqual(suitesForRun(settings.suites, undefined).suites.map((suite) => suite.name), ["unit", "api"]);
  assert.deepEqual(suitesForRun(settings.suites, { withSuites: ["ui-e2e"] }).suites.map((suite) => suite.name), ["unit", "api", "ui-e2e"]);
  assert.deepEqual(suitesForRun(settings.suites, { skipSuites: ["unit"] }).suites.map((suite) => suite.name), ["api"]);
  assert.deepEqual(suitesForRun(settings.suites, { withSuites: ["nope"], skipSuites: ["ghost"] }).unknown, ["nope", "ghost"]);
});

test("a profile is kept with the run and rebuilt on resume, and the coding agent gets the run's effort", async () => {
  const profile = { effort: "low" as const, enable: ["test-design"], gates: ["pr"], withSuites: ["ui-e2e"], skipSuites: ["unit"], skip: ["integration-testing"] };
  assert.deepEqual(profileArgs(profile), ["--effort=low", "--with=test-design", "--gate=pr", "--with-suite=ui-e2e", "--skip-suite=unit", "--skip=integration-testing"]);
  assert.deepEqual(profileArgs(undefined), []);

  const { config, cleanup } = workspaceConfig();
  const agent = fakeAgent({ launch: async () => ({ agentId: "a", runId: "r" }), followUp: async (id) => ({ agentId: id, runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: "done" }) });
  try {
    await runOrchestrator(parseArgs(["ACME-1", "--only=analysis", "--skip=impact-analysis-subtask", "--effort=low", "--gate=pr", "--with-suite=ui-e2e"]), deps(config, { tracker: fakeTracker(story("ACME-1", { subtasks: stageSubtasks() })), agent }));
    const state = loadState(config.paths.stateDir, "ACME-1")!;
    assert.deepEqual(state.launch?.profile, { effort: "low", gates: ["pr"], withSuites: ["ui-e2e"], skip: ["impact-analysis-subtask"] });
    const resumed = optionsForResume(state, { keyPattern: /^[A-Z]+-\d+$/ });
    assert.equal(resumed.effort, "low");
    assert.deepEqual([resumed.gates, resumed.withSuites, resumed.skip], [["pr"], ["ui-e2e"], ["impact-analysis-subtask"]]);
  } finally {
    cleanup();
  }

  const session = { id: "s", resume: false };
  const credential = { variable: "X", value: "y", label: "" };
  assert.equal(claudeOptions("development", credential, "/w", session, [], "low").effort, "low");
  assert.equal(claudeOptions("development", credential, "/w", session, []).effort, process.env.CLAUDE_EFFORT === "medium" || process.env.CLAUDE_EFFORT === "low" || process.env.CLAUDE_EFFORT === "xhigh" || process.env.CLAUDE_EFFORT === "max" ? process.env.CLAUDE_EFFORT : "high");
});

const profiles = {
  urgent: ["--effort=low", "--review=mild", "!--review-account", "--skip=impact-analysis"],
  "super-urgent": ["--effort=low", "--review=off", "!--review-account", "--skip=impact-analysis", "--skip=integration-testing", "--skip-subtasks"],
  controlled: ["--effort=high", "--with=test-design,developer-testing", "--review=strict", "--gate=pr", "--gate=deploy"],
  "ui-e2e": ["--with-suite=ui-e2e-branch"],
};

test("profile labels reshape a run: labels remove defaults, replace the same flag, and add up where they should", () => {
  const defaults = ["--review=standard", "--account=claude", "--review-account=official", "--deploy=sandbox", "--deploy-order=before-merge"];
  const urgent = argsWithLabels(defaults, ["urgent"], profiles);
  assert.deepEqual(urgent.args, ["--account=claude", "--deploy=sandbox", "--deploy-order=before-merge", "--effort=low", "--review=mild", "--skip=impact-analysis"], "one reviewer: the second opinion is taken out");
  const rush = argsWithLabels(defaults, ["super-urgent", "ui-e2e"], profiles);
  assert.ok(rush.args.includes("--review=off") && !rush.args.some((arg) => arg.startsWith("--review-account")) && rush.args.includes("--skip=integration-testing") && rush.args.includes("--skip-subtasks") && rush.args.includes("--with-suite=ui-e2e-branch"));
  const controlled = argsWithLabels(defaults, ["Controlled"], profiles);
  assert.ok(controlled.args.includes("--review=strict") && controlled.args.includes("--gate=pr") && controlled.args.includes("--gate=deploy") && controlled.args.includes("--effort=high"));
  assert.deepEqual(argsWithLabels(defaults, ["urgent", "urgent"], profiles).args.filter((arg) => arg === "--skip=impact-analysis").length, 1, "a flag is not added twice");

  assert.deepEqual(normalizeIntake({ label_args: { u: ["!--review-account", "--effort=low"] } }).labelArgs.u, ["!--review-account", "--effort=low"]);
  assert.throws(() => normalizeIntake({ label_args: { x: ["!--gate=pr"] } }), /removes --gate=pr, which a label may not do/);
  assert.throws(() => normalizeIntake({ label_args: { x: ["!--deploy-approval"] } }), /which a label may not do/);
  assert.throws(() => normalizeIntake({ label_args: { x: ["--approve-all"] } }), /which a label may not do/);
});

test("a story's profile label reaches its run, through the intake, as the profile the run keeps", async () => {
  const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const started: CliOptions[] = [];
  const comments: string[] = [];
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { description: "Do the thing.\nAcceptance: it works.", labels: ["super-urgent", "ui-e2e"] }),
    getStatus: async () => "AI Implementation",
    findByStatus: async () => [{ key: "ACME-1", status: "AI Implementation" }],
    addComment: async (_key, text) => void comments.push(text),
    transitionTo: async () => {},
  };
  const intake = new Intake({
    settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", label_args: profiles }),
    applications: [{ ...acme, intake: { args: ["--review=standard", "--review-account=official", "--account=claude"], requireTargetBranch: false } }],
    trackerFor: () => tracker, parseOptions: (args) => parseArgs(args),
    startRun: async (options) => { started.push(options); return { id: options.storyKey, outcome: new Promise<RunOutcome>(() => {}) }; },
    store: memoryStore(), log: () => {}, productName: "EA",
  });
  await intake.poll();
  await new Promise((resolve) => setTimeout(resolve, 5));
  const options = started[0];
  assert.equal(options.effort, "low");
  assert.equal(options.delivery?.review, "off");
  assert.equal(options.delivery?.reviewAccount, undefined);
  assert.deepEqual(options.skip, ["impact-analysis", "integration-testing"]);
  assert.deepEqual(options.withSuites, ["ui-e2e-branch"]);
  assert.equal(options.skipSubtasks, true);
  assert.match(comments[0], /Labels applied: super-urgent, ui-e2e\./);
});
