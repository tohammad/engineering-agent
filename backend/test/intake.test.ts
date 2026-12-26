import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { branchAllowed, checkRelease, ReleaseBlockedError } from "../src/pipeline/delivery/release.js";
import { Intake, IntakeTracker, StartedRun } from "../src/pipeline/intake/intake.js";
import { outcomeOfError, outcomeOfRun, RunOutcome } from "../src/pipeline/intake/outcome.js";
import { argsWithDeploy, deployFromLabels } from "../src/pipeline/intake/labels.js";
import { argsWithBase, targetBranchFromDescription, targetBranchFromField, validBranch } from "../src/pipeline/intake/target-branch.js";
import { normalizeApplicationIntake, normalizeIntake } from "../src/pipeline/intake/settings.js";
import { accountFromArgs } from "../src/platform/config/run-account.js";
import { fileStore, IntakeEntry, memoryStore } from "../src/pipeline/intake/store.js";
import { emptyState, listStates, saveState } from "../src/pipeline/core/state.js";
import { listRunStates } from "../src/interfaces/server/console-api.js";
import { keysFromWebhook, webhookAuthorized } from "../src/pipeline/intake/webhook.js";
import { createTracker } from "../src/connectors/trackers/index.js";
import { customFieldText } from "../src/connectors/trackers/jira/client.js";
import type { CliOptions, DeployEnvironment, RunState } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, testConfig, workspaceConfig } from "./helpers.js";

const settings = normalizeIntake({
  enabled: true,
  poll_seconds: 0,
  max_parallel: 1,
  trigger_status: "AI Implementation",
  claim_status: "AI In Progress",
  waiting_status: "AI Waiting",
  done_status: "AI Review",
  failed_status: "AI Failed",
  needs_info_status: "Needs Info",
});

const config = testConfig();
const acme = config.applications.find((app) => app.projects.includes("ACME"))!;
const environment = (id: string) => ({ id, label: id, requireApproval: false, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] }, timeoutMinutes: 5, jobs: [] });
const app = {
  ...acme,
  intake: { args: ["--review=standard", "--deploy=uat", "--base=develop"], requireTargetBranch: false },
  delivery: { ...acme.delivery, deploy: { jenkins: undefined, environments: [environment("sandbox"), environment("uat")] } },
};

interface Calls {
  comments: Array<[string, string]>;
  moves: Array<[string, string]>;
  started: CliOptions[];
}

/** A tracker with a status per story, and a run starter whose outcomes the test settles by hand. */
function harness(inTrigger: string[], overrides: { status?: string; description?: string; labels?: string[]; fields?: Record<string, string>; missingFields?: string[]; requireTarget?: boolean; appPolicy?: Record<string, unknown>; settings?: Partial<typeof settings>; startRun?: (options: CliOptions) => Promise<StartedRun>; startFrom?: (key: string) => string | undefined; recoverAs?: <T>(key: string, entry: IntakeEntry, work: () => Promise<T>) => Promise<T> } = {}) {
  const calls: Calls = { comments: [], moves: [], started: [] };
  const trigger = new Set(inTrigger);
  const settle: Array<(outcome: RunOutcome) => void> = [];
  const logs: string[] = [];
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { description: overrides.description ?? "Do the thing.\nAcceptance: it works.", labels: overrides.labels, fields: overrides.fields, missingFields: overrides.missingFields }),
    getStatus: async (key) => overrides.status ?? (trigger.has(key) ? "AI Implementation" : "To Do"),
    findByStatus: async () => [...trigger].map((key) => ({ key, status: "AI Implementation" })),
    addComment: async (key, text) => void calls.comments.push([key, text]),
    transitionTo: async (key, status) => {
      calls.moves.push([key, status]);
      if (status === "AI In Progress") trigger.delete(key);
    },
  };
  const store = memoryStore();
  const intake = new Intake({
    settings: { ...settings, ...overrides.settings },
    applications: [{ ...app, ...(overrides.appPolicy ? { policy: { ...(app as { policy?: object }).policy, ...overrides.appPolicy } } : {}), intake: { ...app.intake, requireTargetBranch: overrides.requireTarget ?? false } } as typeof app],
    trackerFor: () => tracker,
    parseOptions: (args) => parseArgs(args),
    startRun: overrides.startRun ?? (async (options) => {
      calls.started.push(options);
      return { id: options.storyKey, outcome: new Promise<RunOutcome>((resolve) => settle.push(resolve)) };
    }),
    store,
    ...(overrides.startFrom ? { startFrom: overrides.startFrom } : {}),
    ...(overrides.recoverAs ? { recoverAs: overrides.recoverAs } : {}),
    log: (line) => logs.push(line),
    productName: "Engineering Agent",
  });
  return { intake, calls, trigger, settle, store, logs };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a story an epic run stacked starts from the story before it, and its pull request still goes to its Target branch", async () => {
  const stacked = harness(["ACME-2"], { startFrom: (key) => (key === "ACME-2" ? "ACME-1" : undefined) });
  await stacked.intake.poll();
  await tick();
  assert.equal(stacked.calls.started[0]?.startFrom, "ACME-1");
  assert.equal(stacked.calls.started[0]?.base, "develop", "the pull request still goes to the base");

  const first = harness(["ACME-1"], { startFrom: () => undefined });
  await first.intake.poll();
  await tick();
  assert.equal(first.calls.started[0]?.startFrom, undefined);
});

test("a story moved to the trigger status is claimed, run with the application's flags, and reported back", async () => {
  const { intake, calls, settle, store } = harness(["ACME-1"]);
  await intake.poll();
  await tick();
  assert.deepEqual(calls.moves, [["ACME-1", "AI In Progress"]]);
  assert.match(calls.comments[0][1], /picked up this story.*review \(standard\).*pull request into develop.*deploy to uat/);
  assert.equal(calls.started.length, 1);
  assert.equal(calls.started[0].storyKey, "ACME-1");
  assert.equal(calls.started[0].base, "develop");
  assert.equal(calls.started[0].delivery?.review, "standard");
  assert.equal(calls.started[0].delivery?.deployEnv, "uat");
  assert.equal(store.get("ACME-1")?.state, "running");

  settle[0]({ kind: "completed", lines: ["Pull requests: https://bitbucket.org/a/b/pull-requests/1", "Deployed to uat: success"] });
  await tick();
  assert.equal(store.get("ACME-1")?.state, "done");
  assert.deepEqual(calls.moves.at(-1), ["ACME-1", "AI Review"]);
  assert.match(calls.comments.at(-1)![1], /Finished\.\nPull requests: .*\nDeployed to uat: success/);
});

test("a story already handled is not started again, until it leaves the trigger status and returns", async () => {
  const { intake, calls, settle, trigger } = harness(["ACME-1"]);
  await intake.poll();
  await tick();
  settle[0]({ kind: "completed", lines: [] });
  await tick();
  trigger.add("ACME-1");
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 1, "still in the trigger status after finishing: not run twice");
  trigger.delete("ACME-1");
  await intake.poll();
  trigger.add("ACME-1");
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 2, "moved away and back: run again");
});

test("only max_parallel stories run at once and the rest follow", async () => {
  const { intake, calls, settle } = harness(["ACME-1", "ACME-2"]);
  await intake.poll();
  await tick();
  assert.deepEqual(calls.started.map((options) => options.storyKey), ["ACME-1"]);
  assert.deepEqual(intake.snapshot().queued, ["ACME-2"]);
  settle[0]({ kind: "completed", lines: [] });
  await tick();
  assert.deepEqual(calls.started.map((options) => options.storyKey), ["ACME-1", "ACME-2"]);
});

test("a story with no description is sent back without running", async () => {
  const { intake, calls, store } = harness(["ACME-1"], { description: "   " });
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 0);
  assert.deepEqual(calls.moves, [["ACME-1", "Needs Info"]]);
  assert.match(calls.comments[0][1], /no description/);
  assert.equal(store.get("ACME-1")?.state, "needs-info");
});

test("a failed run is reported, and is not retried by the next poll", async () => {
  const { intake, calls, settle, store, trigger } = harness(["ACME-1"]);
  await intake.poll();
  await tick();
  settle[0]({ kind: "failed", error: "Jenkins build #12 finished FAILURE" });
  await tick();
  assert.equal(store.get("ACME-1")?.state, "failed");
  assert.deepEqual(calls.moves.at(-1), ["ACME-1", "AI Failed"]);
  assert.match(calls.comments.at(-1)![1], /run failed[\s\S]*FAILURE[\s\S]*Move the story back to AI Implementation/);
  trigger.add("ACME-1");
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 1);
});

test("a run that stops for an approval or a release policy is waiting, not failed", async () => {
  const { intake, calls, settle, store } = harness(["ACME-1"]);
  await intake.poll();
  await tick();
  settle[0]({ kind: "waiting", reason: "waiting for approval to merge" });
  await tick();
  assert.equal(store.get("ACME-1")?.state, "waiting");
  assert.deepEqual(calls.moves.at(-1), ["ACME-1", "AI Waiting"]);
});

test("a webhook is checked against the tracker, never trusted", async () => {
  const { intake, calls, trigger } = harness([]);
  assert.deepEqual(await intake.receive("ACME-9"), { accepted: false, reason: "status is To Do, not AI Implementation" });
  assert.deepEqual(await intake.receive("ZZZ-1"), { accepted: false, reason: "no application owns this project" });
  trigger.add("ACME-9");
  assert.deepEqual(await intake.receive("ACME-9"), { accepted: true });
  await tick();
  assert.equal(calls.started.length, 1);
  assert.deepEqual(await intake.receive("ACME-9"), { accepted: false, reason: "status is To Do, not AI Implementation" }, "claimed, so it left the trigger status");
});

test("a story an operator already started is left to that run", async () => {
  const { intake, calls, store } = harness(["ACME-1"], {
    startRun: async () => {
      throw Object.assign(new Error("ACME-1 is already running"), { status: 409 });
    },
  });
  await intake.poll();
  await tick();
  assert.equal(store.get("ACME-1"), undefined);
  assert.equal(calls.comments.some(([, text]) => /could not start/.test(text)), false);
});

test("a run that could not start is reported on the story", async () => {
  const { intake, calls, store } = harness(["ACME-1"], {
    startRun: async () => {
      throw new Error("No Claude credential");
    },
  });
  await intake.poll();
  await tick();
  assert.equal(store.get("ACME-1")?.state, "failed");
  assert.match(calls.comments.at(-1)![1], /could not start this story: No Claude credential/);
});

test("runs that were going when the server stopped continue without a second pick-up comment", async () => {
  const { intake, calls, store } = harness([]);
  const entry: IntakeEntry = { state: "running", runId: "ACME-1", applicationId: acme.id, updatedAt: new Date().toISOString() };
  store.set("ACME-1", entry);
  intake.start();
  await tick();
  assert.equal(calls.started.length, 1);
  assert.equal(calls.comments.length, 0);
  assert.equal(calls.moves.length, 0);
  intake.stop();
});

test("a run that was going when the server stopped continues as its owner", async () => {
  const recovered: string[] = [];
  const { intake, calls, store } = harness([], { recoverAs: async (key, entry, work) => { recovered.push(`${key}:${entry.runId}`); return work(); } });
  store.set("ACME-1", { state: "running", runId: "ACME-1", applicationId: acme.id, updatedAt: new Date().toISOString() });
  intake.start();
  await tick();
  assert.deepEqual(recovered, ["ACME-1:ACME-1"]);
  assert.equal(calls.started.length, 1);
  intake.stop();
});

test("webhook bodies from Jira and from Automation name their issue keys", () => {
  const pattern = /^[A-Z][A-Z0-9]+-\d+$/;
  assert.deepEqual(keysFromWebhook({ issue: { key: "PROJ-1" } }, pattern), ["PROJ-1"]);
  assert.deepEqual(keysFromWebhook({ key: "PROJ-2" }, pattern), ["PROJ-2"]);
  assert.deepEqual(keysFromWebhook({ issues: ["PROJ-3", { key: "PROJ-4" }, "PROJ-3", "not a key", 5] }, pattern), ["PROJ-3", "PROJ-4"]);
  assert.deepEqual(keysFromWebhook("nonsense", pattern), []);
});

test("the webhook secret is required and compared exactly", () => {
  assert.equal(webhookAuthorized("", "x", null), false);
  assert.equal(webhookAuthorized("s3cret", "s3cret", null), true);
  assert.equal(webhookAuthorized("s3cret", undefined, "s3cret"), true);
  assert.equal(webhookAuthorized("s3cret", "s3cre", null), false);
  assert.equal(webhookAuthorized("s3cret", undefined, null), false);
});

test("intake settings have safe defaults and name their mistakes", () => {
  const defaults = normalizeIntake(undefined);
  assert.equal(defaults.enabled, false);
  assert.equal(defaults.maxParallel, 1);
  assert.equal(defaults.triggerStatus, "AI Implementation");
  assert.equal(defaults.webhookSecret, "");
  assert.equal(normalizeIntake({ enabled: "true" }).enabled, true);
  assert.throws(() => normalizeIntake({ max_parallel: 0 }), /max_parallel/);
  assert.deepEqual(normalizeApplicationIntake({ args: "--review=mild --deploy=uat" })?.args, ["--review=mild", "--deploy=uat"]);
  assert.throws(() => normalizeApplicationIntake({ args: ["review=mild"] }), /is a flag/);
  assert.equal(normalizeApplicationIntake(undefined), undefined);
  assert.equal(accountFromArgs(["--review=standard", "--account=personal"]), "personal");
  assert.equal(accountFromArgs(["--account=claude", "--account=personal"]), "personal");
  assert.equal(accountFromArgs(["--review=standard"]), "");
});

test("run outcomes distinguish finished, waiting, and failed", () => {
  const base: RunState = { storyKey: "K-1", applicationId: "acme", completedPhases: [], subtasks: {}, pullRequests: [{ repository: "api", url: "https://bitbucket.org/a/api/pull-requests/2" }], updatedAt: "" };
  assert.deepEqual(outcomeOfRun(null), { kind: "completed", lines: [] });
  assert.deepEqual(outcomeOfRun({ ...base, pendingGate: "gate_merge" }), { kind: "waiting", reason: "waiting for approval to merge" });
  const done = outcomeOfRun({ ...base, review: { level: "standard", passed: true, rounds: [{ round: 1, level: "standard", reviewers: ["claude"], summary: "Fine.", findings: [], blocking: 0, passed: true, at: "" }] }, deployments: [{ environment: "uat", job: "j", branch: "b", result: "SUCCESS", url: "https://j/1", startedAt: "" }] });
  assert.equal(done.kind, "completed");
  assert.match(done.kind === "completed" ? done.lines.join("\n") : "", /Pull requests: .*pull-requests\/2\nReview \(standard\): passed after 1 round\. Fine\.\nDeployed to uat: success/);
  assert.equal(outcomeOfError(new ReleaseBlockedError(["x"], "UAT")).kind, "waiting");
  assert.deepEqual(outcomeOfError(new Error("boom")), { kind: "failed", error: "boom" });
});

const uat: DeployEnvironment = {
  id: "uat",
  label: "UAT",
  requireApproval: false,
  policy: { requireReview: true, minPrApprovals: 1, allowedBaseBranches: ["develop", "master"] },
  timeoutMinutes: 5,
  jobs: [{ job: "https://jenkins.example.com/job/uat", branchParam: "BRANCH_NAME", branchValue: "{branch}", params: { TARGET_ENV: "UAT" } }],
};
const scmWith = (approvals: number) => ({ label: "Bitbucket", pullRequestStatus: async () => ({ id: "1", state: "OPEN" as const, source: "K-1", destination: "develop", approvals, checks: { state: "none" as const, failed: [] } }) });
const prs = [{ repository: "api", url: "https://bitbucket.org/a/api/pull-requests/1" }];
const passed = { level: "standard" as const, passed: true, rounds: [] };

test("the release controller names every unmet condition before Jenkins is called", async () => {
  await checkRelease({ environment: uat, base: "develop", review: passed, pullRequests: prs, scm: scmWith(1) });
  await assert.rejects(
    () => checkRelease({ environment: uat, base: "feature/x", pullRequests: prs, scm: scmWith(0) }),
    (error: Error) =>
      error instanceof ReleaseBlockedError &&
      /base branch feature\/x is not one of develop, master/.test(error.message) &&
      /no automated review ran/.test(error.message) &&
      /has 0 of 1 required approvals/.test(error.message)
  );
  await assert.rejects(() => checkRelease({ environment: uat, base: "develop", review: { ...passed, passed: false }, pullRequests: [], scm: scmWith(1) }), /review has not passed.*no pull request to check approvals/s);
  await checkRelease({ environment: { ...uat, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] } }, base: "anything", pullRequests: [], scm: { label: "Bitbucket" } });
});

const prReport = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "x", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-41763" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nx" }] }
\`\`\``;

test("a deploy whose environment policy is not met stops as a wait, and goes ahead once it is", async () => {
  const { config: base, cleanup } = workspaceConfig();
  const withEnv = {
    ...base,
    applications: base.applications.map((item) =>
      item.projects.includes("ACME") ? { ...item, delivery: { ...item.delivery, deploy: { jenkins: { baseUrl: "https://jenkins.example.com", userEnv: "JU", tokenEnv: "JT" }, environments: [uat] } } } : item
    ),
  };
  let approvals = 0;
  const triggered: Array<Record<string, string>> = [];
  const jenkinsFake = {
    whoAmI: async () => "bot",
    describeJob: async () => ({ url: "", name: "uat", buildable: true, parameters: [{ name: "BRANCH_NAME", type: "String" }, { name: "TARGET_ENV", type: "String" }] }),
    trigger: async (_job: string, params: Record<string, string>) => {
      triggered.push(params);
      return "https://jenkins.example.com/queue/item/1";
    },
    waitForStart: async () => ({ number: 3, url: "https://jenkins.example.com/job/uat/3" }),
    getBuild: async (_job: string, number: number) => ({ number, url: "https://jenkins.example.com/job/uat/3", building: false, result: "SUCCESS", durationMs: 1 }),
    consoleTail: async () => "",
  };
  const scm = {
    id: "bitbucket" as const,
    label: "Bitbucket",
    location: "x",
    requestNoun: "pull request",
    credentialHint: "",
    canOpenPullRequests: () => true,
    newPullRequestUrl: () => "",
    openPullRequest: async () => ({ url: "https://bitbucket.org/acme-team/core-api/pull-requests/1", existing: false }),
    pullRequestStatus: async () => ({ id: "1", state: "OPEN" as const, source: "ACME-41763", destination: "master", approvals, checks: { state: "none" as const, failed: [] } }),
    mergePullRequest: async () => ({ commit: "abc" }),
  };
  const agent = fakeAgent({
    launch: async () => ({ agentId: "local-1", runId: "r" }),
    followUp: async (agentId) => ({ agentId, runId: "r" }),
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: prReport }),
  });
  const args = ["ACME-41763", "--skip=impact-analysis,development,developer-testing", "--approve-all", "--base=master", "--deploy=uat"];
  const common = { tracker: fakeTracker(story("ACME-41763", { subtasks: stageSubtasks() })), agent, scmFor: () => scm, jenkinsFor: () => jenkinsFake };
  try {
    // No review ran and nobody approved, so the policy blocks the release.
    await assert.rejects(() => runOrchestrator(parseArgs(args), deps(withEnv, common)), (error: Error) => error instanceof ReleaseBlockedError && /UAT is blocked/.test(error.message));
    assert.equal(triggered.length, 0);
    approvals = 1;
    const result = await runOrchestrator(parseArgs([...args, "--review=mild"]), deps(withEnv, { ...common, agent: fakeAgent({ launch: async () => ({ agentId: "local-1", runId: "r" }), followUp: async (agentId) => ({ agentId, runId: "r" }), waitForRun: async (_a, runId) => ({ id: runId, status: "FINISHED", result: prReport + '\n```json\n{"summary":"ok","findings":[]}\n```' }) }) }));
    assert.equal(result.state?.deployments?.[0].result, "SUCCESS");
    assert.deepEqual(triggered, [{ TARGET_ENV: "UAT", BRANCH_NAME: "ACME-41763" }]);
  } finally {
    cleanup();
  }
});

test("Jira is searched for stories in a status with a JQL string that cannot be broken out of", async () => {
  const requests: Array<{ url: string; body: string }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url: String(url), body: String(init?.body ?? "") });
    return new Response(JSON.stringify({ issues: [{ key: "PROJ-7", fields: { status: { name: "AI Implementation" } } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c1" });
    assert.deepEqual(await tracker.findByStatus(["PROJ", "ACME"], "AI Implementation", 10), [{ key: "PROJ-7", status: "AI Implementation" }]);
    assert.equal(requests[0].url, "https://api.atlassian.com/ex/jira/c1/rest/api/3/search/jql");
    assert.equal(JSON.parse(requests[0].body).jql, 'project in (PROJ, ACME) AND status = "AI Implementation" ORDER BY created ASC');
    assert.equal(JSON.parse(requests[0].body).maxResults, 10);
    await assert.rejects(() => tracker.findByStatus(["PROJ"], 'x" OR project = "Y'), /not allowed in a JQL/);
    await assert.rejects(() => tracker.findByStatus(["PROJ) OR (a"], "Ok"), /not valid in a JQL/);
    assert.deepEqual(await tracker.findByStatus([], "Ok"), []);
  } finally {
    globalThis.fetch = original;
  }
});

test("a story's deploy label picks its environment, and the application's own --deploy gives way to it", async () => {
  const { intake, calls } = harness(["ACME-1"], { labels: ["backend", "Deploy-Sandbox"] });
  await intake.poll();
  await tick();
  assert.equal(calls.started[0].delivery?.deployEnv, "sandbox", "the label wins over --deploy=uat in the application's flags");
  assert.match(calls.comments[0][1], /deploy to sandbox/);
});

test("a story without a deploy label keeps the application's flags, and a label that matches nothing deploys nowhere", async () => {
  const plain = harness(["ACME-1"], { labels: ["backend"] });
  await plain.intake.poll();
  await tick();
  assert.equal(plain.calls.started[0].delivery?.deployEnv, "uat", "the application's default applies");

  const typo = harness(["ACME-2"], { labels: ["deploy-uatt"] });
  await typo.intake.poll();
  await tick();
  assert.equal(typo.calls.started[0].delivery?.deployEnv, "uat");
  assert.match(typo.calls.comments[0][1], /deploy-uatt matches no environment \(known: sandbox, uat\), so it was ignored/);
});

test("a story that names two environments is sent back instead of deploying to either", async () => {
  const { intake, calls, store } = harness(["ACME-1"], { labels: ["deploy-sandbox", "deploy-uat"] });
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 0);
  assert.equal(store.get("ACME-1")?.state, "needs-info");
  assert.deepEqual(calls.moves, [["ACME-1", "Needs Info"]]);
  assert.match(calls.comments[0][1], /more than one deploy label \(deploy-sandbox, deploy-uat\)/);
});

test("a run that continues after a restart is planned from the same labels", async () => {
  const { intake, calls, store } = harness([], { labels: ["deploy-sandbox"] });
  store.set("ACME-1", { state: "running", runId: "ACME-1", applicationId: acme.id, updatedAt: new Date().toISOString() });
  intake.start();
  await tick();
  assert.equal(calls.started[0].delivery?.deployEnv, "sandbox");
  intake.stop();
});

test("deploy labels are matched to environments by id, ignoring case, with the prefix configurable", () => {
  const environments = [{ id: "sandbox" }, { id: "uat" }];
  assert.deepEqual(deployFromLabels(["deploy-UAT"], environments, "deploy-"), { environment: "uat", unknown: [] });
  assert.deepEqual(deployFromLabels(["ship-to-uat", "Ship-Sandbox"], environments, "ship-"), { environment: "sandbox", unknown: ["ship-to-uat"] }, "ship-to-uat is ship- plus to-uat, which is no environment");
  assert.deepEqual(deployFromLabels(["deploy-", "deployuat", "other"], environments, "deploy-"), { environment: undefined, unknown: [] });
  assert.deepEqual(deployFromLabels(["deploy-prod"], environments, "deploy-"), { environment: undefined, unknown: ["deploy-prod"] });
  assert.deepEqual(deployFromLabels(undefined, environments, "deploy-"), { environment: undefined, unknown: [] });
  assert.deepEqual(argsWithDeploy(["--base=master", "--deploy=uat", "--deploy-order=before-merge"], "sandbox"), ["--base=master", "--deploy-order=before-merge", "--deploy=sandbox"]);
  assert.deepEqual(argsWithDeploy(["--base=master"], undefined), ["--base=master"]);
  assert.equal(normalizeIntake({ deploy_label_prefix: "Ship-" }).deployLabelPrefix, "ship-");
});

test("the target branch is read from a line in the description", () => {
  assert.deepEqual(targetBranchFromDescription("Do it.\nTarget branch: feature/customer-collaboration\nAcceptance: x"), { branch: "feature/customer-collaboration" });
  assert.deepEqual(targetBranchFromDescription("Base branch = release/24.11"), { branch: "release/24.11" });
  assert.deepEqual(targetBranchFromDescription("- **Destination branch:** `feature/x`."), { branch: "feature/x" });
  assert.deepEqual(targetBranchFromDescription("  TARGET BRANCH:   develop  "), { branch: "develop" });
  assert.deepEqual(targetBranchFromDescription("We should target the main branch later."), {});
  assert.deepEqual(targetBranchFromDescription("Target branch: feature/a b"), { invalid: "feature/a b" });
  assert.deepEqual(targetBranchFromDescription("Target branch: --force"), { invalid: "--force" });
  assert.deepEqual(targetBranchFromDescription("Target branch: ../etc"), { invalid: "../etc" });
  assert.deepEqual(["main", "feature/a-b_c.1", "release/24.11", "a..b", "-x", "x/", ".hidden", "a/.b", "x.lock", "a b", "a;b", "a$(x)"].map(validBranch), [true, true, true, false, false, false, false, false, false, false, false, false]);
  assert.deepEqual(argsWithBase(["--base=master", "--review=mild"], "feature/x"), ["--review=mild", "--base=feature/x"]);
  assert.deepEqual(argsWithBase(["--base=master"], undefined), ["--base=master"]);
});

test("a story's target branch becomes the pull request's destination, over the application's default", async () => {
  const { intake, calls } = harness(["ACME-1"], { description: "Add the field.\nTarget branch: feature/customer-collaboration" });
  await intake.poll();
  await tick();
  assert.equal(calls.started[0].base, "feature/customer-collaboration");
  assert.match(calls.comments[0][1], /pull request into feature\/customer-collaboration/);
});

test("when the application requires a target branch, a story without a usable one is sent back", async () => {
  const missing = harness(["ACME-1"], { requireTarget: true });
  await missing.intake.poll();
  await tick();
  assert.equal(missing.calls.started.length, 0);
  assert.deepEqual(missing.calls.moves, [["ACME-1", "Needs Info"]]);
  assert.match(missing.calls.comments[0][1], /does not say which branch.*Fill in the "Target branch" field.*feature\/customer-collaboration/);
  assert.equal(missing.store.get("ACME-1")?.state, "needs-info");

  const bad = harness(["ACME-2"], { requireTarget: true, description: "Do it.\nTarget branch: feature/a b" });
  await bad.intake.poll();
  await tick();
  assert.equal(bad.calls.started.length, 0);
  assert.match(bad.calls.comments[0][1], /"feature\/a b" is not a branch name/);

  const given = harness(["ACME-3"], { requireTarget: true, description: "Do it.\nTarget branch: develop" });
  await given.intake.poll();
  await tick();
  assert.equal(given.calls.started[0].base, "develop");
});

test("a run that only reads needs no target branch: investigating a bug opens no pull request", async () => {
  const settingsWithLabel = { ...settings, labelArgs: { ...settings.labelArgs, "investigate-bug": ["--only=investigate-bug"] } };
  const reading = harness(["ACME-1"], { requireTarget: true, labels: ["investigate-bug"], settings: settingsWithLabel });
  await reading.intake.poll();
  await tick();
  assert.equal(reading.calls.started.length, 1, "started without a branch");
  assert.equal(reading.calls.moves.some(([, status]) => status === "Needs Info"), false);
  const building = harness(["ACME-2"], { requireTarget: true, settings: settingsWithLabel });
  await building.intake.poll();
  await tick();
  assert.equal(building.calls.started.length, 0, "a story that builds still needs one");
});

test("a secret in a story holds it back under confirm and block, but under mask the run goes on, because the secret is masked before the agent sees it", async () => {
  const secretStory = "Do the thing.\nAcceptance: it works.\nkey AKIAIOSFODNN7EXAMPLE and mongodb://admin:DemoOnly-NotARealPassword1@db.internal.demo:27017/shop";
  for (const mode of ["confirm", "block"] as const) {
    const held = harness(["ACME-1"], { description: secretStory, appPolicy: { security: { secrets: mode, extraPatterns: [], sensitiveEnvironments: [] } } });
    await held.intake.poll();
    await tick();
    assert.equal(held.calls.started.length, 0, mode);
    assert.match(held.calls.comments.at(-1)![1], /did not start this story/, mode);
  }
  const masked = harness(["ACME-2"], { description: secretStory, appPolicy: { security: { secrets: "mask", extraPatterns: [], sensitiveEnvironments: [] } } });
  await masked.intake.poll();
  await tick();
  assert.equal(masked.calls.started.length, 1, "started");
  assert.equal(masked.calls.comments.some(([, text]) => /did not start this story/.test(text)), false);
});

test("an unusable target branch is sent back even when the application has a default", async () => {
  const { intake, calls } = harness(["ACME-1"], { description: "Do it.\nTarget branch: ../x" });
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 0);
  assert.deepEqual(calls.moves, [["ACME-1", "Needs Info"]]);
});

test("the release policy allows branch names by pattern", () => {
  assert.equal(branchAllowed("master", ["master", "feature/*"]), true);
  assert.equal(branchAllowed("feature/customer-collaboration", ["master", "feature/*"]), true);
  assert.equal(branchAllowed("feature/a/b", ["feature/*"]), true);
  assert.equal(branchAllowed("hotfix/x", ["master", "feature/*"]), false);
  assert.equal(branchAllowed("masterx", ["master"]), false);
  assert.equal(branchAllowed("release/24.11", ["release/24.*"]), true);
  assert.equal(branchAllowed("releaseX24Y11", ["release/24.11"]), false, "a dot is a dot, not any character");
});

test("the target branch field is read first, and the description line is only a fallback", async () => {
  const field = harness(["ACME-1"], { fields: { "target branch": "origin/feature/from-field" }, description: "Do it.\nTarget branch: feature/from-description", requireTarget: true });
  await field.intake.poll();
  await tick();
  assert.equal(field.calls.started[0].base, "feature/from-field", "the field wins, and origin/ is not part of the name");

  const fallback = harness(["ACME-2"], { description: "Do it.\nTarget branch: feature/from-description", requireTarget: true });
  await fallback.intake.poll();
  await tick();
  assert.equal(fallback.calls.started[0].base, "feature/from-description");

  const off = harness(["ACME-3"], { description: "Do it.\nTarget branch: feature/from-description", requireTarget: true, settings: { targetBranchFromDescription: false } });
  await off.intake.poll();
  await tick();
  assert.equal(off.calls.started.length, 0, "with the fallback off, the description is not read");
  assert.match(off.calls.comments[0][1], /Fill in the "Target branch" field/);
});

test("an unusable value in the field is sent back and says how to fix it", async () => {
  const { intake, calls } = harness(["ACME-1"], { fields: { "target branch": "feature/a b" }, requireTarget: true });
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 0);
  assert.match(calls.comments[0][1], /"feature\/a b" is not a branch name I can use\. Fill in the "Target branch" field/);
});

test("a story that does not have the field is told where to add it", async () => {
  const { intake, calls } = harness(["ACME-1"], { missingFields: ["Target branch"], requireTarget: true, settings: { targetBranchFromDescription: false } });
  await intake.poll();
  await tick();
  assert.equal(calls.started.length, 0);
  assert.match(calls.comments[0][1], /The Jira field "Target branch" is not on this story\. Add it to the screens of this issue type/);
});

test("a field value is cleaned, and a value that is not a branch is returned as invalid", () => {
  assert.deepEqual(targetBranchFromField("  refs/heads/feature/x "), { branch: "feature/x" });
  assert.deepEqual(targetBranchFromField("origin/release/24.11"), { branch: "release/24.11" });
  assert.deepEqual(targetBranchFromField("   "), {});
  assert.deepEqual(targetBranchFromField("feature/x; rm -rf"), { invalid: "feature/x; rm -rf" });
  assert.equal(normalizeIntake(undefined).targetBranchField, "Target branch");
  assert.equal(normalizeIntake({ target_branch_field: "" }).targetBranchField, "", "an empty name turns the field off");
  assert.equal(normalizeIntake({ target_branch_from_description: false }).targetBranchFromDescription, false);
});

test("Jira finds a custom field by its name and reads its text", async () => {
  assert.equal(customFieldText("  feature/x "), "feature/x");
  assert.equal(customFieldText({ value: "feature/y" }), "feature/y");
  assert.equal(customFieldText([{ name: "feature/z" }]), "feature/z");
  assert.equal(customFieldText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "feature/w" }] }] }), "feature/w");
  assert.equal(customFieldText(null), "");

  const requests: string[] = [];
  const original = globalThis.fetch;
  const issue = { fields: { summary: "S", description: null, project: { key: "PROJ" }, subtasks: [], labels: ["a"], customfield_10500: "feature/customer-collaboration", customfield_10501: null }, names: { customfield_10500: "Target Branch", customfield_10501: "Other" } };
  globalThis.fetch = (async (url: string) => {
    requests.push(String(url));
    return new Response(JSON.stringify(String(url).includes("/comment") ? { comments: [] } : issue), { status: 200 });
  }) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c1" });
    const found = await tracker.getStory("PROJ-1", { fieldNames: ["target branch", "Not There", "Other"] });
    assert.ok(requests[0].endsWith("/rest/api/3/issue/PROJ-1?expand=names"));
    assert.deepEqual(found.fields, { "target branch": "feature/customer-collaboration" });
    assert.deepEqual(found.missingFields, ["Not There"], "Other is on the story but empty, so it is not missing");
    const plain = await tracker.getStory("PROJ-1");
    assert.ok(requests.at(-2)!.endsWith("/rest/api/3/issue/PROJ-1"), "no expand when no field is asked for");
    assert.equal(plain.fields, undefined);
  } finally {
    globalThis.fetch = original;
  }
});

test("the run list ignores the intake's own file and anything else in the state folder that is not a run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-states-"));
  try {
    saveState(dir, emptyState("ACME-1", "acme"));
    const intake = fileStore(dir);
    intake.set("ACME-2", { state: "done", applicationId: "acme", updatedAt: "2026-01-01T00:00:00Z" });
    intake.delete("ACME-2");
    fs.writeFileSync(path.join(dir, "notes.json"), JSON.stringify({ hello: "world" }));
    fs.writeFileSync(path.join(dir, "broken.json"), "{ not json");
    fs.writeFileSync(path.join(dir, "list.json"), "[]");
    assert.equal(fs.readFileSync(path.join(dir, "intake.json"), "utf8").trim(), "{}", "the intake's file is an empty object, as in the failure");
    assert.deepEqual(listStates(dir).map((state) => state.storyKey), ["ACME-1"]);
    assert.deepEqual(listRunStates(dir).map((run) => run.storyKey), ["ACME-1"]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a run approved from the console is followed on its story: in progress, then done", async () => {
  const { intake, calls, store } = harness([], { status: "AI Waiting" });
  let finish!: (outcome: RunOutcome) => void;
  const outcome = new Promise<RunOutcome>((resolve) => (finish = resolve));
  const following = intake.follow(["ACME-1"], outcome);
  await tick();
  assert.deepEqual(calls.moves, [["ACME-1", "AI In Progress"]], "moved out of AI Waiting while it runs");
  assert.equal(calls.comments[0][1], "Continuing this story from the console.");
  assert.equal(store.get("ACME-1")?.state, "running");
  finish({ kind: "completed", lines: ["Pull requests: https://bitbucket.org/a/b/pull-requests/1", "Deployed to uat: success (https://j/1)"] });
  await following;
  assert.deepEqual(calls.moves.at(-1), ["ACME-1", "AI Review"]);
  assert.match(calls.comments.at(-1)![1], /Finished\.\nPull requests: .*\nDeployed to uat: success/);
  assert.equal(store.get("ACME-1")?.state, "done");
});

test("a console run that stops again or fails is reported the same way, and a story already in progress is not moved twice", async () => {
  const waiting = harness([], { status: "AI In Progress" });
  await waiting.intake.follow(["ACME-1"], Promise.resolve({ kind: "waiting", reason: "waiting for approval to deploy" }));
  assert.deepEqual(waiting.calls.moves, [["ACME-1", "AI Waiting"]], "already in progress, so only the outcome moves it");
  assert.match(waiting.calls.comments[0][1], /Stopped: waiting for approval to deploy/);

  const failed = harness([], { status: "AI Failed" });
  await failed.intake.follow(["ACME-1"], Promise.resolve({ kind: "failed", error: "Jenkins build #7 finished FAILURE" }));
  assert.deepEqual(failed.calls.moves, [["ACME-1", "AI In Progress"], ["ACME-1", "AI Failed"]]);
  assert.match(failed.calls.comments.at(-1)![1], /The run failed\.\nJenkins build #7 finished FAILURE/);
});

test("a console run for a story outside the AI flow is left alone", async () => {
  const { intake, calls, store } = harness([], { status: "Code Review" });
  await intake.follow(["ACME-1"], Promise.resolve({ kind: "completed", lines: ["x"] }));
  assert.deepEqual(calls.moves, []);
  assert.deepEqual(calls.comments, []);
  assert.equal(store.get("ACME-1"), undefined);
  const unknown = harness([], { status: "AI Waiting" });
  await unknown.intake.follow(["ZZZ-9"], Promise.resolve({ kind: "completed", lines: [] }));
  assert.deepEqual(unknown.calls.moves, [], "a project no application owns is ignored");
});
