import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { normalizeApplication, resolveWorkflow } from "../src/platform/config/index.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { planPhases } from "../src/platform/run/phases.js";
import { loadState } from "../src/pipeline/core/state.js";
import { checkJob, deploy, fill, jobParameters, jobsFor, resolveEnvironment } from "../src/pipeline/delivery/deploy.js";
import { mergePullRequests } from "../src/pipeline/delivery/merge.js";
import { applyDelivery, deliveryArgs, parseDelivery } from "../src/pipeline/delivery/options.js";
import { blocksAt, mergeFindings, parseReview, reviewPullRequests } from "../src/pipeline/delivery/review.js";
import { normalizeDelivery } from "../src/pipeline/delivery/settings.js";
import { createJenkins, jobUrl, type Jenkins } from "../src/connectors/jenkins/client.js";
import { bitbucketStrategy, parseBitbucketPullRequestUrl } from "../src/connectors/scm/bitbucket.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { optionsForResume } from "../src/interfaces/server/console-api.js";
import type { DeployEnvironment, DeploymentRecord, ReviewFinding } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const sandboxUrl = "https://jenkins.example.com/view/SANDBOX/job/apps-deploy";

const sandbox: DeployEnvironment = {
  id: "sandbox",
  label: "Sandbox",
  requireApproval: false,
  policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] },
  timeoutMinutes: 5,
  jobs: [{ job: sandboxUrl, branchParam: "BRANCH", branchValue: "origin/{branch}", params: { ENV: "{env}" } }],
};

function fakeJenkins(overrides: Partial<Jenkins> = {}, parameters = ["BRANCH", "ENV"]): Jenkins & { triggered: Array<Record<string, string>> } {
  const triggered: Array<Record<string, string>> = [];
  return {
    triggered,
    whoAmI: async () => "agent",
    describeJob: async () => ({ url: sandboxUrl, name: "apps-deploy", buildable: true, parameters: parameters.map((name) => ({ name, type: "String" })) }),
    trigger: async (_job, params) => {
      triggered.push(params);
      return "https://jenkins.example.com/queue/item/7";
    },
    waitForStart: async () => ({ number: 12, url: `${sandboxUrl}/12` }),
    getBuild: async (_job, number) => ({ number, url: `${sandboxUrl}/${number}`, building: false, result: "SUCCESS", durationMs: 1 }),
    consoleTail: async () => "",
    ...overrides,
  };
}

const finding = (severity: ReviewFinding["severity"], title = "Problem"): ReviewFinding => ({ severity, title, detail: "detail", file: "a.ts", line: 3 });

const verdict = (findings: ReviewFinding[], summary = "Looks fine.") => `${summary}\n\n\`\`\`json\n${JSON.stringify({ summary, findings })}\n\`\`\``;

test("a Jenkins view URL becomes the job URL and another host is refused", () => {
  assert.equal(jobUrl("https://jenkins.example.com", sandboxUrl + "/"), sandboxUrl);
  assert.equal(jobUrl("https://jenkins.example.com/", `${sandboxUrl}/buildWithParameters`), sandboxUrl);
  assert.equal(jobUrl("https://jenkins.example.com", "job/folder/job/deploy"), "https://jenkins.example.com/job/folder/job/deploy");
  assert.throws(() => jobUrl("https://jenkins.example.com", "https://evil.example.org/job/x"), /Credentials are only sent/);
  assert.throws(() => jobUrl("https://jenkins.example.com", "https://jenkins.example.com/view/x"), /\/job\/<name>/);
});

test("the Jenkins client sends credentials, retries a missing crumb, and returns the queue URL", async () => {
  const calls: Array<{ url: string; method: string; auth: string; crumb: string | null; body: string }> = [];
  let refused = false;
  const fetchImpl = async (url: string, init: RequestInit = {}) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ url, method: init.method ?? "GET", auth: headers.Authorization, crumb: headers["Jenkins-Crumb"] ?? null, body: String(init.body ?? "") });
    if (url.endsWith("/crumbIssuer/api/json")) return new Response(JSON.stringify({ crumbRequestField: "Jenkins-Crumb", crumb: "abc" }));
    if (url.endsWith("/buildWithParameters") && !headers["Jenkins-Crumb"] && !refused) {
      refused = true;
      return new Response("No valid crumb was included in the request", { status: 403 });
    }
    return new Response("", { status: 201, headers: { Location: "https://jenkins.example.com/queue/item/9/" } });
  };
  const jenkins = createJenkins({ baseUrl: "https://jenkins.example.com", userEnv: "U", tokenEnv: "T" }, { U: "bot", T: "secret" }, fetchImpl);
  assert.equal(await jenkins.trigger(sandboxUrl, { BRANCH: "origin/feature" }), "https://jenkins.example.com/queue/item/9");
  const post = calls.filter((call) => call.method === "POST").at(-1)!;
  assert.equal(post.auth, `Basic ${Buffer.from("bot:secret").toString("base64")}`);
  assert.equal(post.crumb, "abc");
  assert.equal(post.body, "BRANCH=origin%2Ffeature");
  const missing = createJenkins({ baseUrl: "https://jenkins.example.com", userEnv: "U", tokenEnv: "T" }, {}, fetchImpl);
  await assert.rejects(() => missing.whoAmI(), /credentials are missing/);
});

test("deploy parameters fill the branch, key, environment, and commit", () => {
  const context = { branch: "PROJ-1", key: "PROJ-1", environment: "sandbox", commit: "abc123" };
  assert.equal(fill("{key}/{branch}/{env}/{commit}", context), "PROJ-1/PROJ-1/sandbox/abc123");
  assert.deepEqual(jobParameters(sandbox.jobs[0], context), { ENV: "sandbox", BRANCH: "origin/PROJ-1" });
});

test("a job tied to a repository deploys only when that repository changed", () => {
  const environment: DeployEnvironment = {
    ...sandbox,
    jobs: [
      { job: "job/api", branchParam: "BRANCH", branchValue: "{branch}", repository: "api", params: {} },
      { job: "job/web", branchParam: "BRANCH", branchValue: "{branch}", repository: "web", params: {} },
      { job: "job/all", branchParam: "BRANCH", branchValue: "{branch}", params: {} },
    ],
  };
  assert.deepEqual(jobsFor(environment, ["web"]).map((job) => job.job), ["job/web", "job/all"]);
});

test("a deploy job that lacks the branch parameter fails before a build starts", async () => {
  const jenkins = fakeJenkins({}, ["GIT_BRANCH"]);
  await assert.rejects(() => checkJob(jenkins, sandbox.jobs[0], { BRANCH: "x" }), /no parameter BRANCH.*parameters are: GIT_BRANCH/s);
  assert.equal(jenkins.triggered.length, 0);
});

test("a successful deploy records the build, and a repeat run does not build again", async () => {
  const jenkins = fakeJenkins();
  const records: DeploymentRecord[] = [];
  const run = (previous: DeploymentRecord[]) =>
    deploy({
      environment: sandbox,
      context: { branch: "PROJ-1", key: "PROJ-1", environment: "sandbox" },
      changedRepositories: ["api"],
      jenkins,
      previous,
      record: (record) => records.push(record),
      log: () => {},
      pollMs: 1,
    });
  const first = await run([]);
  assert.equal(first[0].result, "SUCCESS");
  assert.deepEqual(jenkins.triggered, [{ ENV: "sandbox", BRANCH: "origin/PROJ-1" }]);
  assert.equal(records[0].result, "RUNNING");
  await run(first);
  assert.equal(jenkins.triggered.length, 1);
});

test("a failed build stops the run with the end of the console", async () => {
  const jenkins = fakeJenkins({
    getBuild: async (_job, number) => ({ number, url: `${sandboxUrl}/${number}`, building: false, result: "FAILURE", durationMs: 1 }),
    consoleTail: async () => "step 1\nERROR: image pull failed",
  });
  await assert.rejects(
    () => deploy({ environment: sandbox, context: { branch: "b", key: "K-1", environment: "sandbox" }, changedRepositories: [], jenkins, previous: [], record: () => {}, log: () => {}, pollMs: 1 }),
    /finished FAILURE[\s\S]*image pull failed/
  );
});

test("a build still running from an earlier attempt is followed, not started again", async () => {
  let polls = 0;
  const jenkins = fakeJenkins({
    getBuild: async (_job, number) => ({ number, url: `${sandboxUrl}/${number}`, building: ++polls < 2, result: polls < 2 ? "" : "SUCCESS", durationMs: 1 }),
  });
  const running: DeploymentRecord = { environment: "sandbox", job: sandboxUrl, branch: "b", build: 5, url: `${sandboxUrl}/5`, result: "RUNNING", startedAt: new Date().toISOString() };
  const done = await deploy({
    environment: sandbox,
    context: { branch: "b", key: "K-1", environment: "sandbox" },
    changedRepositories: [],
    jenkins,
    previous: [running],
    record: () => {},
    log: () => {},
    pollMs: 1,
  });
  assert.equal(done[0].build, 5);
  assert.equal(jenkins.triggered.length, 0);
});

test("review levels block at the documented severities", () => {
  assert.deepEqual((["blocker", "major", "minor", "nit"] as const).map((severity) => blocksAt("mild", severity)), [true, false, false, false]);
  assert.deepEqual((["blocker", "major", "minor", "nit"] as const).map((severity) => blocksAt("standard", severity)), [true, true, false, false]);
  assert.deepEqual((["blocker", "major", "minor", "nit"] as const).map((severity) => blocksAt("strict", severity)), [true, true, true, false]);
  assert.equal(blocksAt("off", "blocker"), false);
});

test("a reviewer's json block is read, and an unreadable reply is not", () => {
  const parsed = parseReview(verdict([finding("major")], "One problem."));
  assert.equal(parsed?.summary, "One problem.");
  assert.equal(parsed?.findings[0].severity, "major");
  assert.equal(parseReview("I think it is fine.")?.findings, undefined);
  assert.equal(parseReview('```json\n{"summary":"x","findings":[{"severity":"bogus","title":"t"}]}\n```')?.findings.length, 0);
});

test("two reviewers' findings are listed once, with the higher severity", () => {
  const merged = mergeFindings([[{ ...finding("minor"), reviewer: "claude" }], [{ ...finding("blocker"), reviewer: "cursor" }, finding("nit", "Other")]]);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].severity, "blocker");
  assert.equal(merged[0].reviewer, "claude + cursor");
});

function reviewRun(replies: string[], fixes: string[], maxRounds = 2, level: "mild" | "standard" | "strict" = "standard", fixAfterLastRound = false) {
  const posted: string[] = [];
  const saved: unknown[] = [];
  return {
    posted,
    fixes,
    run: reviewPullRequests({
      level,
      maxRounds,
      fixAfterLastRound,
      reviewers: [{ name: "claude", run: async () => replies.shift() ?? verdict([]) }],
      prompt: { app: { name: "Acme", id: "acme", repositories: [] }, stories: [{ key: "K-1", summary: "s", description: "d" }], branch: "K-1", base: "master", repositories: ["api"], workspaceRoot: "/w", localWorkspace: true },
      fix: async (prompt) => {
        fixes.push(prompt);
      },
      comment: async (markdown) => {
        posted.push(markdown);
      },
      save: (state) => saved.push(state),
      log: () => {},
    }),
  };
}

test("with fix_after_last_round, the last round's findings are fixed and the run goes on", async () => {
  const fixes: string[] = [];
  const { run } = reviewRun([verdict([finding("blocker", "First")]), verdict([finding("blocker", "Second")])], fixes, 2, "standard", true);
  const state = await run;
  assert.equal(state.passed, false);
  assert.equal(state.fixedAfterLastRound, true);
  assert.equal(state.rounds.length, 2);
  assert.equal(fixes.length, 2);
  assert.match(fixes[1], /Second/);
});

test("a blocking finding is fixed by the author and reviewed again", async () => {
  const fixes: string[] = [];
  const { run, posted } = reviewRun([verdict([finding("blocker", "SQL injection")]), verdict([])], fixes);
  const state = await run;
  assert.equal(state.passed, true);
  assert.equal(state.rounds.length, 2);
  assert.equal(fixes.length, 1);
  assert.match(fixes[0], /SQL injection/);
  assert.match(fixes[0], /git push origin K-1/);
  assert.equal(posted.length, 2);
});

test("a finding below the level does not stop the merge", async () => {
  const fixes: string[] = [];
  const state = await reviewRun([verdict([finding("minor")])], fixes, 2, "standard").run;
  assert.equal(state.passed, true);
  assert.equal(fixes.length, 0);
  await assert.rejects(() => reviewRun([verdict([finding("minor")]), verdict([finding("minor")])], [], 2, "strict").run, /still has 1 blocking finding after 2 rounds/);
});

test("a reviewer that never returns a verdict stops the review", async () => {
  await assert.rejects(() => reviewRun(["no json", "still none"], []).run, /did not return a readable verdict twice/);
});

test("merging skips a merged pull request, waits for checks, and refuses failed ones", async () => {
  let statusCalls = 0;
  const merged: string[] = [];
  const base = {
    requestNoun: "pull request",
    label: "Bitbucket",
    mergePullRequest: async ({ url }: { url: string }) => {
      merged.push(url);
      return { commit: "deadbeefcafe" };
    },
  };
  const records: string[] = [];
  const run = (pullRequestStatus: NonNullable<ScmProvider["pullRequestStatus"]>, wait = 1) =>
    mergePullRequests({
      scm: { ...base, pullRequestStatus },
      pullRequests: [{ repository: "api", url: "https://bitbucket.org/ws/api/pull-requests/3" }],
      strategy: "squash",
      closeSourceBranch: false,
      waitForChecksMinutes: wait,
      previous: [],
      record: (merge) => records.push(merge.url),
      log: () => {},
      pollMs: 1,
    });
  const open = (checks: { state: "none" | "pending" | "passed" | "failed"; failed: string[] }) => ({ id: "3", state: "OPEN" as const, source: "K-1", destination: "master", checks });

  await run(async () => ({ ...open({ state: "none", failed: [] }), state: "MERGED" }));
  assert.equal(merged.length, 0);
  await run(async () => open({ state: ++statusCalls < 3 ? "pending" : "passed", failed: [] }));
  assert.equal(merged.length, 1);
  await assert.rejects(() => run(async () => open({ state: "failed", failed: ["build"] })), /Build checks failed.*build/);
  await assert.rejects(() => run(async () => ({ ...open({ state: "none", failed: [] }), state: "DECLINED" })), /declined/);
  await assert.rejects(() => run(async () => open({ state: "pending", failed: [] }), 0), /still running/);
  await assert.rejects(
    () => mergePullRequests({ scm: { ...base, pullRequestStatus: undefined, mergePullRequest: undefined }, pullRequests: [], strategy: "merge", closeSourceBranch: false, waitForChecksMinutes: 0, previous: [], record: () => {}, log: () => {} }),
    /not supported for Bitbucket/
  );
});

test("Bitbucket pull request URLs and strategies are understood", () => {
  assert.deepEqual(parseBitbucketPullRequestUrl("https://bitbucket.org/acme/api/pull-requests/42/diff"), { workspace: "acme", repository: "api", id: 42 });
  assert.equal(parseBitbucketPullRequestUrl("https://bitbucket.org/ws/repo"), null);
  assert.deepEqual((["merge", "squash", "fast-forward"] as const).map(bitbucketStrategy), ["merge_commit", "squash", "fast_forward"]);
});

test("delivery flags parse, validate, and round-trip", () => {
  const argv = ["--review=strict", "--review-account=claude", "--merge=auto", "--merge-strategy=squash", "--deploy=uat", "--deploy-order=before-merge", "--deploy-ref=base"];
  const delivery = parseDelivery(argv);
  assert.deepEqual(delivery, { review: "strict", reviewAccount: "claude", merge: "auto", mergeStrategy: "squash", deployEnv: "uat", deployOrder: "before_merge", deployRef: "base" });
  assert.deepEqual(parseDelivery(deliveryArgs(delivery)), delivery);
  assert.equal(parseDelivery(["--merge"]).merge, "approval");
  assert.throws(() => parseDelivery(["--review=harsh"]), /Unknown review level/);
  assert.throws(() => parseDelivery(["--review-account=claude"]), /needs --review/);
  assert.throws(() => parseDelivery(["--merge=now"]), /Unknown --merge/);
  assert.throws(() => parseArgs(["ACME-1", "--only=deploy"]), /needs --deploy/);
  assert.equal(parseArgs(["ACME-1", "--only=deploy", "--deploy=sandbox", "--review=mild", "--merge=auto"]).delivery?.merge, "off");
});

test("stages after the pull request follow the delivery options", () => {
  const { config, cleanup } = workspaceConfig();
  try {
    const flow = (args: string[], env?: DeployEnvironment) => {
      const options = parseArgs(["ACME-1", ...args]);
      const workflow = resolveWorkflow(config.workflowConfig, options.only, options.skip);
      return planPhases(applyDelivery(workflow, options.delivery!, options.only, env)).filter((phase) => !["impact_analysis", "development", "developer_testing", "integration_testing", "tracker_closeout", "gate_implementation", "gate_pr"].includes(phase));
    };
    assert.deepEqual(flow([]), ["pull_request"]);
    assert.deepEqual(flow(["--review=mild", "--merge=auto", "--deploy=sandbox"], sandbox), ["pull_request", "pr_review", "merge", "deploy"]);
    assert.deepEqual(flow(["--merge=approval", "--deploy=sandbox", "--deploy-order=before-merge"], { ...sandbox, requireApproval: true }), ["pull_request", "gate_deploy", "deploy", "gate_merge", "merge"]);
    assert.deepEqual(flow(["--only=deploy", "--deploy=sandbox"], sandbox), ["deploy"]);
    assert.deepEqual(flow(["--only=code-only", "--deploy=sandbox", "--merge=auto", "--review=mild"], sandbox), []);
  } finally {
    cleanup();
  }
});

test("delivery settings are read from application.yaml and mistakes are named", () => {
  const settings = normalizeDelivery(
    {
      review: { default_level: "strict", max_rounds: 3, second_opinion_account: "claude" },
      merge: { strategy: "squash", wait_for_checks_minutes: 5 },
      deploy: {
        jenkins: { base_url: "https://jenkins.example.com/", user_env: "JU" },
        environments: { sandbox: { label: "Sandbox", job: sandboxUrl, branch_param: "GIT_BRANCH", params: { ENV: "sandbox" } }, uat: { require_approval: true, jobs: [{ job: "job/uat", repository: "api" }] } },
      },
    },
    "acme",
    ["api"]
  );
  assert.equal(settings.review.defaultLevel, "strict");
  assert.equal(settings.merge.strategy, "squash");
  assert.equal(settings.deploy.jenkins?.baseUrl, "https://jenkins.example.com");
  assert.equal(settings.deploy.jenkins?.tokenEnv, "JENKINS_API_TOKEN");
  assert.equal(settings.deploy.environments[0].jobs[0].branchParam, "GIT_BRANCH");
  assert.equal(settings.deploy.environments[1].requireApproval, true);
  assert.throws(() => normalizeDelivery({ deploy: { environments: { x: { job: "job/x" } } } }, "acme", []), /base_url is empty/);
  assert.throws(() => normalizeDelivery({ deploy: { jenkins: { base_url: "https://j" }, environments: { x: { jobs: [{ job: "job/x", repository: "nope" }] } } } }, "acme", ["api"]), /not in the application's repositories/);
  assert.throws(() => resolveEnvironment({ id: "acme", delivery: settings }, "prod"), /Known: sandbox, uat/);
  assert.equal(normalizeDelivery(undefined, "acme", []).deploy.environments.length, 0);
});

const prReport = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "Show the admin role", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-41763" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nAdmin role is shown." }] }
\`\`\``;

function shipScm(events: string[], checks: "passed" | "failed" = "passed"): ScmProvider {
  let state: "OPEN" | "MERGED" = "OPEN";
  return {
    id: "bitbucket",
    label: "Bitbucket",
    location: "Bitbucket workspace acme-team",
    requestNoun: "pull request",
    credentialHint: "",
    canOpenPullRequests: () => true,
    newPullRequestUrl: () => "",
    openPullRequest: async (input) => {
      events.push(`open:${input.destination}`);
      return { url: `https://bitbucket.org/acme-team/${input.repository}/pull-requests/7`, existing: false };
    },
    pullRequestStatus: async () => ({ id: "7", state, source: "ACME-41763", destination: "master", checks: { state: checks, failed: checks === "failed" ? ["build"] : [] } }),
    mergePullRequest: async (input) => {
      events.push(`merge:${input.strategy}`);
      state = "MERGED";
      return { commit: "cafebabe1234" };
    },
    commentOnPullRequest: async (_url, markdown) => {
      events.push(`comment:${markdown.split("\n")[0].replace(/\*/g, "")}`);
    },
  };
}

test("a story goes from code to a deployed environment: review, fix, merge, deploy", async () => {
  const { config, cleanup } = workspaceConfig();
  const app = config.applications.find((item) => item.projects.includes("ACME"))!;
  const withDelivery = {
    ...config,
    applications: config.applications.map((item) =>
      item.id === app.id
        ? { ...item, delivery: { ...item.delivery, deploy: { jenkins: { baseUrl: "https://jenkins.example.com", userEnv: "JU", tokenEnv: "JT" }, environments: [sandbox] } } }
        : item
    ),
  };
  const events: string[] = [];
  const reviews = [verdict([finding("blocker", "Null check missing")], "One blocker."), verdict([], "Fixed.")];
  const jenkins = fakeJenkins();
  let n = 0;
  const agent = fakeAgent({
    launch: async (_app, prompt, phase) => {
      events.push(`agent:${phase}`);
      return { agentId: `local-${++n}`, runId: `${phase}-${n}` };
    },
    followUp: async (agentId, prompt, phase) => {
      events.push(`followUp:${phase}`);
      return { agentId, runId: `fix-${++n}` };
    },
    waitForRun: async (_agentId, runId) => ({ id: runId, status: "FINISHED", result: runId.startsWith("pr_review") ? reviews.shift() : prReport }),
  });
  const logs: string[] = [];
  try {
    const result = await runOrchestrator(
      parseArgs(["ACME-41763", "--skip=impact-analysis,development,developer-testing", "--approve-all", "--base=develop", "--review=standard", "--merge=auto", "--deploy=sandbox"]),
      deps(withDelivery, { tracker: fakeTracker(story("ACME-41763", { subtasks: stageSubtasks() })), agent, scmFor: () => shipScm(events), jenkinsFor: () => jenkins, log: (line) => logs.push(line) })
    );
    const stages = events.filter((event) => /^(open|merge|agent:pr_review|followUp:development)/.test(event));
    assert.deepEqual(stages, ["open:develop", "agent:pr_review", "followUp:development", "agent:pr_review", "merge:merge"]);
    assert.equal(events.filter((event) => event.startsWith("comment")).length, 2);
    assert.equal(result.state?.review?.passed, true);
    assert.equal(result.state?.review?.rounds.length, 2);
    assert.equal(result.state?.merges?.[0].commit, "cafebabe1234");
    assert.equal(result.state?.deployments?.[0].result, "SUCCESS");
    assert.deepEqual(jenkins.triggered, [{ ENV: "sandbox", BRANCH: "origin/ACME-41763" }]);
    assert.deepEqual(loadState(config.paths.stateDir, "ACME-41763")?.completedPhases.slice(-5), ["pull_request", "pr_review", "merge", "deploy", "tracker_closeout"]);
  } finally {
    cleanup();
  }
});

test("merge waits for approval, and a deploy-only run redeploys a branch to another environment", async () => {
  const { config, cleanup } = workspaceConfig();
  const uat: DeployEnvironment = { ...sandbox, id: "uat", label: "UAT", requireApproval: true };
  const withDelivery = {
    ...config,
    applications: config.applications.map((item) =>
      item.projects.includes("ACME") ? { ...item, delivery: { ...item.delivery, deploy: { jenkins: { baseUrl: "https://jenkins.example.com", userEnv: "JU", tokenEnv: "JT" }, environments: [sandbox, uat] } } } : item
    ),
  };
  const events: string[] = [];
  const jenkins = fakeJenkins();
  const agent = fakeAgent({
    launch: async () => ({ agentId: "local-1", runId: "r" }),
    followUp: async (agentId) => ({ agentId, runId: "r" }),
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: prReport }),
  });
  const target = story("ACME-41763", { subtasks: stageSubtasks() });
  const common = { tracker: fakeTracker(target), agent, scmFor: () => shipScm(events), jenkinsFor: () => jenkins };
  try {
    const waiting = await runOrchestrator(
      parseArgs(["ACME-41763", "--skip=impact-analysis,development,developer-testing", "--approve", "--merge=approval"]),
      deps(withDelivery, common)
    );
    assert.equal(waiting.state?.pendingGate, "gate_merge");
    assert.equal(events.some((event) => event.startsWith("merge:")), false);

    const resumed = optionsForResume(waiting.state!, { keyPattern: /^[A-Z]+-\d+$/ });
    assert.equal(resumed.delivery?.merge, "approval");
    await runOrchestrator({ ...resumed, approve: true }, deps(withDelivery, common));
    assert.deepEqual(events.filter((event) => event.startsWith("merge:")), ["merge:merge"]);

    const first = await runOrchestrator(parseArgs(["ACME-41763", "--only=deploy", "--deploy=sandbox"]), deps(withDelivery, common));
    assert.equal(first.state?.storyKey, "ACME-41763.deploy-sandbox");
    assert.equal(first.state?.branch, "ACME-41763");
    await runOrchestrator(parseArgs(["ACME-41763", "--only=deploy", "--deploy=sandbox"]), deps(withDelivery, common));
    assert.equal(jenkins.triggered.length, 2, "asking again deploys again");

    const gated = await runOrchestrator(parseArgs(["ACME-41763", "--only=deploy", "--deploy=uat"]), deps(withDelivery, common));
    assert.equal(gated.state?.pendingGate, "gate_deploy", "an environment that requires approval always waits");
    assert.equal(jenkins.triggered.length, 2);
  } finally {
    cleanup();
  }
});

test("a deploy environment that does not exist is refused before anything runs", async () => {
  const { config, cleanup } = workspaceConfig();
  try {
    await assert.rejects(
      () => runOrchestrator(parseArgs(["ACME-41763", "--only=deploy", "--deploy=prod", "--plan-only"]), deps(config, { tracker: fakeTracker(story("ACME-41763")), scmFor: () => shipScm([]) })),
      /no deploy environment "prod"/
    );
  } finally {
    cleanup();
  }
});

test("when the pull request cannot be opened, a run that goes on to review and deploy stops instead of reviewing local files", async () => {
  const { config, cleanup } = workspaceConfig();
  const events: string[] = [];
  const scm = { ...shipScm(events), openPullRequest: async () => { throw new Error("Branch ACME-41763 is not on Bitbucket for core-api. Push it, then re-run with --approve."); } };
  const agent = fakeAgent({
    launch: async (_app, _prompt, phase) => {
      events.push(`agent:${phase}`);
      return { agentId: "local-1", runId: "r" };
    },
    followUp: async (agentId, _prompt, phase) => {
      events.push(`followUp:${phase}`);
      return { agentId, runId: "r" };
    },
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: prReport }),
  });
  const common = { tracker: fakeTracker(story("ACME-41763", { subtasks: stageSubtasks() })), agent, scmFor: () => scm };
  const args = ["ACME-41763", "--skip=impact-analysis,development,developer-testing", "--approve"];
  try {
    await assert.rejects(() => runOrchestrator(parseArgs([...args, "--review=mild"]), deps(config, common)), /is not on Bitbucket[\s\S]*review, merge, and deploy stages need the pull request/);
    assert.equal(events.some((event) => event === "agent:pr_review"), false, "no review of files that are not on the remote");
    assert.match(loadState(config.paths.stateDir, "ACME-41763")?.error ?? "", /need the pull request/);
    assert.equal(loadState(config.paths.stateDir, "ACME-41763")?.completedPhases.includes("pull_request"), false, "the stage is not marked done, so trying it again runs it again");
    // Without review, merge, or deploy, the pull request is the end of the run and the reviewer may open it by hand.
    const plain = await runOrchestrator(parseArgs([...args, "--fresh"]), deps(config, common));
    assert.equal(plain.state?.completedPhases.includes("pull_request"), true);
  } finally {
    cleanup();
  }
});
