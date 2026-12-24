import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { normalizeApplication } from "../src/platform/config/index.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { loadState } from "../src/pipeline/core/state.js";
import { normalizeDelivery } from "../src/pipeline/delivery/settings.js";
import type { IntegrationRunner } from "../src/pipeline/integration/runner.js";
import type { Jenkins } from "../src/connectors/jenkins/client.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import type { DeployEnvironment, IntegrationAttempt, SuiteResult } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const jobUrl = "https://jenkins.example.com/job/apps-deploy";

test("deploy tests are read from application.yaml and checked against the suites", () => {
  const settings = normalizeDelivery({ deploy: { jenkins: { base_url: "https://j" }, environments: { uat: { job: "job/x", url: "https://uat.example.com/", tests: { suites: ["e2e", "api"], on_failure: "continue", wait_seconds: 5, fix_attempts: 2 } } } } }, "acme", []);
  const uat = settings.deploy.environments[0];
  assert.equal(uat.url, "https://uat.example.com");
  assert.deepEqual(uat.tests, { suites: ["e2e", "api"], onFailure: "continue", waitSeconds: 5, fixAttempts: 2 });
  const plain = normalizeDelivery({ deploy: { jenkins: { base_url: "https://j" }, environments: { x: { job: "job/x", tests: { suites: ["a"] } } } } }, "acme", []).deploy.environments[0];
  assert.deepEqual(plain.tests, { suites: ["a"], onFailure: "stop", waitSeconds: 0, fixAttempts: 0 }, "the agent never fixes and redeploys unless the environment allows it");
  const bad = (env: object) => () => normalizeDelivery({ deploy: { jenkins: { base_url: "https://j" }, environments: { x: { job: "job/x", ...env } } } }, "acme", []);
  assert.throws(bad({ tests: {} }), /needs suites/);
  assert.throws(bad({ tests: { suites: ["a"], on_failure: "maybe" } }), /Use stop or continue/);
  assert.throws(bad({ url: "uat.example.com" }), /must start with http/);

  const app = (extra: object) => () => normalizeApplication({
    id: "acme", projects: ["ACME"], scm: { provider: "bitbucket", workspace: "w" }, repositories: ["core"],
    integration_testing: { suites: [{ name: "ui", type: "playwright", repository: "core" }, { name: "unit", repository: "core", command: "npm test" }] },
    delivery: { deploy: { jenkins: { base_url: "https://j" }, environments: { uat: { job: "job/x", ...extra } } } },
  } as never);
  assert.doesNotThrow(app({ url: "https://uat.example.com", tests: { suites: ["ui", "unit"] } }));
  assert.doesNotThrow(app({ tests: { suites: ["unit"] } }), "a command suite needs no address");
  assert.throws(app({ url: "https://uat.example.com", tests: { suites: ["nope"] } }), /names "nope", which is not in integration_testing.suites \(ui, unit\)/);
  assert.throws(app({ tests: { suites: ["ui"] } }), /browser suite, so deploy environment uat needs a url/);
});

const prReport = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "x", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-7" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nx" }] }
\`\`\``;

function scm(events: string[]): ScmProvider {
  let state: "OPEN" | "MERGED" = "OPEN";
  return {
    id: "bitbucket", label: "Bitbucket", location: "w", requestNoun: "pull request", credentialHint: "",
    canOpenPullRequests: () => true, newPullRequestUrl: () => "",
    openPullRequest: async (input) => ({ url: `https://bitbucket.org/acme-team/${input.repository}/pull-requests/7`, existing: false }),
    pullRequestStatus: async () => ({ id: "7", state, source: "ACME-7", destination: "master", checks: { state: "passed", failed: [] } }),
    mergePullRequest: async () => { events.push("merge"); state = "MERGED"; return { commit: "cafebabe1234" }; },
    commentOnPullRequest: async () => {},
  } as ScmProvider;
}

function jenkins(events: string[]): Jenkins & { builds: number } {
  const j = {
    builds: 0,
    whoAmI: async () => "agent",
    describeJob: async () => ({ url: jobUrl, name: "apps-deploy", buildable: true, parameters: [{ name: "BRANCH", type: "String" }] }),
    trigger: async () => "https://jenkins.example.com/queue/item/1",
    waitForStart: async () => { events.push("build"); return { number: 40 + ++j.builds, url: `${jobUrl}/${40 + j.builds}` }; },
    getBuild: async (_job: string, number: number) => ({ number, url: `${jobUrl}/${number}`, building: false, result: "SUCCESS", durationMs: 1 }),
    consoleTail: async () => "",
  };
  return j;
}

const suite = (name: string, status: "passed" | "failed", extra: Partial<SuiteResult> = {}): SuiteResult => ({ name, type: "command", command: `run ${name}`, cwd: "/w", status, exitCode: status === "passed" ? 0 : 1, durationMs: 1, passed: status === "passed" ? 3 : 0, failed: status === "passed" ? 0 : 1, flaky: 0, skipped: 0, failures: status === "passed" ? [] : [{ title: `${name} broke`, message: "expected 200, got 500" }], outputTail: "", ...extra });

async function run(options: { tests: Partial<NonNullable<DeployEnvironment["tests"]>>; results: Array<"passed" | "failed">; args?: string[] }) {
  const { config, cleanup } = workspaceConfig();
  const environment: DeployEnvironment = {
    id: "uat", label: "UAT", requireApproval: false, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] }, timeoutMinutes: 5,
    jobs: [{ job: jobUrl, branchParam: "BRANCH", branchValue: "{branch}", params: {} }],
    url: "https://uat.example.com",
    tests: { suites: ["ui", "unit"], onFailure: "stop", waitSeconds: 0, fixAttempts: 0, ...options.tests },
  };
  const app = config.applications.find((item) => item.projects.includes("ACME"))!;
  const withTests = {
    ...config,
    applications: config.applications.map((item) => item.id === app.id ? {
      ...item,
      integration: { ...item.integration, suites: [
        { name: "ui", type: "playwright" as const, command: "npx playwright test", setup: [], env: {}, timeoutMinutes: 5 },
        { name: "unit", type: "command" as const, command: "npm test", setup: [], env: {}, timeoutMinutes: 5 },
        { name: "other", type: "command" as const, command: "npm run other", setup: [], env: {}, timeoutMinutes: 5 },
      ] },
      delivery: { ...item.delivery, deploy: { jenkins: { baseUrl: "https://jenkins.example.com", userEnv: "JU", tokenEnv: "JT" }, environments: [environment] } },
    } : item),
  };
  const events: string[] = [];
  const seen: Array<{ names: string[]; baseUrls: Array<string | undefined>; services: number; deployedEnv: Array<string | undefined> }> = [];
  const results = [...options.results];
  const runIntegration: IntegrationRunner = async (settings, context): Promise<IntegrationAttempt> => {
    events.push("tests");
    seen.push({ names: settings.suites.map((item) => item.name), baseUrls: settings.suites.map((item) => item.baseUrl), services: settings.services.length, deployedEnv: settings.suites.map((item) => item.env.DEPLOYED_ENVIRONMENT) });
    const status = results.shift() ?? "passed";
    return { attempt: context.attempt, passed: status === "passed", suites: settings.suites.map((item) => suite(item.name, status)), startedAt: "" };
  };
  const fixes: string[] = [];
  const agent = fakeAgent({
    launch: async () => ({ agentId: "a", runId: "r" }),
    followUp: async (agentId, prompt) => { if (prompt.includes("fix attempt")) { events.push("fix"); fixes.push(prompt); } return { agentId, runId: "r" }; },
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: prReport }),
  });
  const j = jenkins(events);
  try {
    const outcome = await runOrchestrator(
      parseArgs(["ACME-7", "--skip=impact-analysis,development,developer-testing,integration-testing", "--approve-all", "--base=develop", "--deploy=uat", "--deploy-order=before-merge", "--merge=auto", ...(options.args ?? [])]),
      deps(withTests, { tracker: fakeTracker(story("ACME-7", { subtasks: stageSubtasks() })), agent, scmFor: () => scm(events), jenkinsFor: () => j, runIntegration })
    ).then((value) => ({ value, error: undefined as Error | undefined }), (error: Error) => ({ value: undefined, error }));
    return { ...outcome, events, seen, fixes, jenkins: j, state: loadState(config.paths.stateDir, "ACME-7") };
  } finally {
    cleanup();
  }
}

test("the branch is deployed first, then every chosen suite runs against it, and only then does the merge happen", async () => {
  const { value, error, events, seen, state } = await run({ tests: {}, results: ["passed"] });
  assert.equal(error, undefined);
  assert.deepEqual(events.filter((event) => ["build", "tests", "merge"].includes(event)), ["build", "tests", "merge"]);
  assert.deepEqual(value?.state?.completedPhases.slice(-5), ["pull_request", "deploy", "deploy_tests", "merge", "tracker_closeout"]);
  assert.deepEqual(seen[0].names, ["ui", "unit"], "only the suites the environment names");
  assert.deepEqual(seen[0].baseUrls, ["https://uat.example.com", "https://uat.example.com"]);
  assert.deepEqual(seen[0].deployedEnv, ["uat", "uat"]);
  assert.equal(seen[0].services, 0, "the application is already running there: no service is started here");
  assert.equal(state?.deployTests?.passed, true);
  assert.equal(state?.deployTests?.environment, "uat");
});

test("a failing suite stops the run before the merge, with the report, and the branch stays deployed", async () => {
  const { error, events, state } = await run({ tests: {}, results: ["failed"] });
  assert.match(error?.message ?? "", /Tests against UAT failed \(ui: ui broke; unit: unit broke\)\. The branch is deployed but not merged/);
  assert.match(error?.message ?? "", /fix_attempts/);
  assert.equal(events.includes("merge"), false);
  assert.equal(events.includes("fix"), false, "the agent never changes code unless the environment allows it");
  assert.equal(state?.deployTests?.passed, false);
  assert.equal(state?.completedPhases.includes("merge"), false);
});

test("with fix_attempts the agent fixes a failure, the branch is deployed again, and the tests run again", async () => {
  const { error, events, fixes, jenkins: j, state } = await run({ tests: { fixAttempts: 1 }, results: ["failed", "passed"] });
  assert.equal(error, undefined);
  assert.deepEqual(events.filter((event) => ["build", "tests", "fix", "merge"].includes(event)), ["build", "tests", "fix", "build", "tests", "merge"]);
  assert.equal(j.builds, 2, "a new build, although the first one succeeded");
  assert.match(fixes[0], /deployed to UAT and the tests run against it failed/);
  assert.match(fixes[0], /git push origin ACME-7/);
  assert.match(fixes[0], /expected 200, got 500/);
  assert.equal(state?.deployTests?.attempts, 2);
  assert.equal(state?.deployTests?.passed, true);
});

test("the fix attempts are limited, then the run stops", async () => {
  const { error, events } = await run({ tests: { fixAttempts: 1 }, results: ["failed", "failed"] });
  assert.match(error?.message ?? "", /Tests against UAT failed/);
  assert.equal(events.filter((event) => event === "fix").length, 1);
  assert.equal(events.includes("merge"), false);
});

test("with on_failure continue a failure is recorded and the run goes on to the merge", async () => {
  const { error, events, state } = await run({ tests: { onFailure: "continue" }, results: ["failed"] });
  assert.equal(error, undefined);
  assert.equal(events.includes("merge"), true);
  assert.equal(state?.deployTests?.passed, false);
});
