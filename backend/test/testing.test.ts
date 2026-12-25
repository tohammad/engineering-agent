import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { normalizeApplication } from "../src/platform/config/index.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { planPhases } from "../src/platform/run/phases.js";
import { loadState } from "../src/pipeline/core/state.js";
import { criteriaOf } from "../src/pipeline/evidence/criteria.js";
import { buildEvidenceGraph } from "../src/pipeline/evidence/graph.js";
import { normalizeIntegration } from "../src/pipeline/integration/settings.js";
import { runIntegrationSuites, shouldRun } from "../src/pipeline/integration/runner.js";
import { globToRegExp, matchesAny, titleCollector } from "../src/pipeline/integration/titles.js";
import { casesForCoder, coverageGaps, missingCasesPrompt, parseTestPlan, testDesignPrompt, testPlanMarkdown } from "../src/pipeline/testing/plan.js";
import { caseResults, summarizeCases } from "../src/pipeline/testing/results.js";
import { createXray, type TestManager } from "../src/pipeline/testing/xray.js";
import type { IntegrationAttempt, TestPlan } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const description = "Show roles.\n\nAcceptance criteria\n- Admin role is shown on the profile\n- Others see no role line";
const criteria = criteriaOf([{ key: "ACME-1", description }]);

const rawPlan = (cases: object[], regression: object[] = []) => `Plan.\n\n\`\`\`json\n${JSON.stringify({ summary: "Six cases.", cases, regression })}\n\`\`\``;
const aCase = (criterion: string, kind: string, extra: object = {}) => ({
  criterion, title: `${kind} case for ${criterion}`, kind, priority: "high", automation: "integration",
  preconditions: ["An admin exists"], steps: [{ action: "Open the profile", expected: "The role shows" }],
  data: { summary: "One admin and one plain user", reuses: ["factories.createUser"], creates: [] }, ...extra,
});

test("the plan is read strictly, ids are assigned here, and a criterion without a negative case is a gap", () => {
  const plan = parseTestPlan(rawPlan([
    aCase("ACME-1#1", "positive"), aCase("ACME-1#1", "negative"), aCase("ACME-1#2", "positive"),
    aCase("ACME-1#9", "positive"), aCase("ACME-1#2", "weird"), { ...aCase("ACME-1#2", "edge"), steps: [] },
  ], [{ path: "test/unit/profile.spec.js", reason: "renders the profile" }]), criteria, ["ACME-1"])!;
  assert.deepEqual(plan.cases.map((item) => [item.id, item.criterion, item.kind]), [["ACME-1-TC1", "ACME-1#1", "positive"], ["ACME-1-TC2", "ACME-1#1", "negative"], ["ACME-1-TC3", "ACME-1#2", "positive"]]);
  assert.deepEqual(plan.gaps, ["ACME-1#2 has no negative, edge, or permission case."]);
  assert.deepEqual(plan.regression, [{ path: "test/unit/profile.spec.js", reason: "renders the profile" }]);
  assert.equal(parseTestPlan("no json", criteria, ["ACME-1"]), null);
  assert.deepEqual(coverageGaps({ cases: [] }, criteria), ["ACME-1#1 has no test case.", "ACME-1#2 has no test case."]);
  const markdown = testPlanMarkdown(plan);
  assert.match(markdown, /3 cases, 3 to automate, 0 manual\./);
  assert.match(markdown, /\| ACME-1-TC1 \| ACME-1#1 \| positive \| integration \|/);
  assert.match(markdown, /Not covered/);
});

test("the agent that writes the tests is told each case id, to put it in the test title, and to reuse existing data", () => {
  const plan = parseTestPlan(rawPlan([aCase("ACME-1#1", "positive"), aCase("ACME-1#1", "negative", { automation: "manual", manualReason: "needs a person" })]), criteria, ["ACME-1"])!;
  const text = casesForCoder(plan);
  assert.match(text, /- ACME-1-TC1 \[integration, positive\]/);
  assert.doesNotMatch(text, /ACME-1-TC2/, "a manual case is not for the coder");
  assert.match(text, /case id at the start of the test's title/);
  assert.match(text, /reuse factories\.createUser/);
  assert.match(text, /synthetic: no real customer data/);
  assert.match(missingCasesPrompt(plan, ["ACME-1-TC1"], "ACME-1"), /no test whose title carries these case ids/);
  const prompt = testDesignPrompt({ app: { name: "Acme", id: "acme", repositories: [] }, stories: [{ key: "ACME-1", summary: "s", description }], criteria, branch: "ACME-1", suites: [{ name: "api", command: "npm run test:integration" }] });
  assert.match(prompt, /- ACME-1#1: Admin role is shown/);
  assert.match(prompt, /api: npm run test:integration/);
  assert.match(prompt, /never real customer data/);
});

const attempt = (suites: Array<{ status: "passed" | "failed"; passed?: string[]; failed?: string[] }>): Pick<IntegrationAttempt, "suites"> => ({
  suites: suites.map((suite, index) => ({ name: `s${index}`, type: "command", command: "", cwd: "", status: suite.status, exitCode: 0, durationMs: 1, passed: 0, failed: 0, flaky: 0, skipped: 0, failures: [], outputTail: "", passedTitles: suite.passed, failedTitles: suite.failed })),
});

test("a case is found by its id in a test title; TC1 is not mistaken for TC10, and a failure anywhere is a failure", () => {
  const cases = Array.from({ length: 11 }, (_, index) => aCase("ACME-1#1", index === 0 ? "positive" : "negative", { title: `case ${index}` }));
  const plan = parseTestPlan(rawPlan(cases), criteria, ["ACME-1"], 20)!;
  const results = caseResults(plan, attempt([{ status: "passed", passed: ["ACME-1-TC10 does the thing", "ACME-1-TC2 other"] }, { status: "failed", failed: ["ACME-1-TC3 broke"], passed: ["ACME-1-TC3 broke earlier"] }]));
  assert.equal(results["ACME-1-TC1"], "not_run", "TC10 must not count for TC1");
  assert.equal(results["ACME-1-TC10"], "passed");
  assert.equal(results["ACME-1-TC2"], "passed");
  assert.equal(results["ACME-1-TC3"], "failed");
  assert.equal(caseResults(plan, attempt([{ status: "failed", passed: ["ACME-1-TC2 x"] }]))["ACME-1-TC2"], "not_run", "a passing title in a suite that failed overall does not count");
  assert.deepEqual(summarizeCases({ a: "passed", b: "failed", c: "not_run", d: "manual" }), { total: 4, passed: 1, failed: 1, notRun: 1, manual: 1 });
  const manual = parseTestPlan(rawPlan([aCase("ACME-1#1", "positive", { automation: "manual" })]), criteria, ["ACME-1"])!;
  assert.equal(caseResults(manual, attempt([{ status: "passed", passed: ["ACME-1-TC1 anything"] }]))["ACME-1-TC1"], "manual");
});

test("the evidence graph calls a criterion tested only when its positive and negative cases passed in orchestrator suites", () => {
  const plan = parseTestPlan(rawPlan([aCase("ACME-1#1", "positive"), aCase("ACME-1#1", "negative"), aCase("ACME-1#2", "positive")]), criteria, ["ACME-1"])!;
  const graph = (results: Record<string, "passed" | "failed" | "not_run" | "manual">) => buildEvidenceGraph({ criteria, claims: [], testPlan: plan, caseResults: results, required: ["tested"] });
  const good = graph({ "ACME-1-TC1": "passed", "ACME-1-TC2": "passed", "ACME-1-TC3": "passed" });
  assert.equal(good[0].checks.tested.level, "evidenced");
  assert.equal(good[1].checks.tested.level, "missing", "only a positive case passed for the second criterion");
  assert.match(good[1].checks.tested.detail ?? "", /a negative, edge, or permission case/);
  assert.equal(graph({ "ACME-1-TC1": "passed", "ACME-1-TC2": "failed", "ACME-1-TC3": "passed" })[0].status, "failing");
  assert.equal(graph({})[0].checks.tested.level, "missing");
  assert.equal(buildEvidenceGraph({ criteria, claims: [], testPlan: { ...plan, cases: [] }, required: ["tested"] })[0].checks.tested.level, "missing");
});

test("test titles are read from mocha and jest output, and globs choose the suites a change needs", () => {
  const collector = titleCollector();
  collector.line("  profile\n    ✔ ACME-1-TC1 shows the role (12ms)\n    ✓ ACME-1-TC2 hides it (3 ms)\n    1) ACME-1-TC3 breaks\n PASS src/a.test.js\n  ✕ ACME-1-TC4 fails (5 ms)\n    ✔ ACME-1-TC5 last without newline");
  collector.end();
  assert.deepEqual(collector.passed, ["ACME-1-TC1 shows the role", "ACME-1-TC2 hides it", "ACME-1-TC5 last without newline"]);
  assert.deepEqual(collector.failed, ["ACME-1-TC3 breaks", "ACME-1-TC4 fails"]);
  const split = titleCollector();
  split.line("   ✔ ACME-1-TC");
  split.line("1 split across chunks (4ms)\n");
  assert.deepEqual(split.passed, ["ACME-1-TC1 split across chunks"]);

  assert.equal(matchesAny(["ui/**"], "ui/src/a/b.tsx"), true);
  assert.equal(matchesAny(["ui/**"], "node/ui.js"), false);
  assert.equal(matchesAny(["node/*.js"], "node/server.js"), true);
  assert.equal(matchesAny(["node/*.js"], "node/api/x.js"), false);
  assert.equal(matchesAny(["**/*.spec.js"], "test/unit/a.spec.js"), true);
  assert.equal(globToRegExp("a?.js").test("ab.js"), true);
  const suite = { when: ["ui/**"], repository: "web" };
  assert.equal(shouldRun(suite, { changedFiles: { web: ["ui/a.tsx"] } }), true);
  assert.equal(shouldRun(suite, { changedFiles: { web: ["node/a.js"], api: ["ui/a.tsx"] } }), false, "the files must be in the suite's own repository");
  assert.equal(shouldRun(suite, {}), true, "nothing known about the change: run it");
  assert.equal(shouldRun({ when: [], repository: "web" }, { changedFiles: { web: [] } }), true);
});

test("suite settings: when, teardown and guard are read, and a bad guard pattern is named", () => {
  const settings = normalizeIntegration({ suites: [{ name: "api", command: "npm test", repository: "core", when: "node/**", teardown: ["npm run clean"], guard: { env: "MONGO_URL", pattern: "localhost|test" } }] }, "acme", ["core"]);
  assert.deepEqual(settings.suites[0].when, ["node/**"]);
  assert.deepEqual(settings.suites[0].teardown, ["npm run clean"]);
  assert.deepEqual(settings.suites[0].guard, { env: "MONGO_URL", pattern: "localhost|test" });
  assert.throws(() => normalizeIntegration({ suites: [{ name: "api", command: "x", guard: { env: "A", pattern: "(" } }] }, "acme", []), /not a valid regular expression/);
});

test("the orchestrator's suite run skips a suite no change needs, refuses an unguarded database, tears down, and collects titles", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "suite-run-"));
  fs.mkdirSync(path.join(root, "core"));
  const log: string[] = [];
  const app = { repositories: [{ name: "core", path: "core" }] } as never;
  const printer = (lines: string[]) => `node -e ${JSON.stringify(`console.log(${JSON.stringify(lines.join("\n"))})`)}`;
  const settings = normalizeIntegration({
    suites: [
      { name: "api", repository: "core", command: printer(["  ✔ ACME-1-TC1 works (2ms)", "  ✔ ACME-1-TC2 also (1ms)"]), when: ["node/**"], teardown: [`node -e "require('fs').writeFileSync('torn-down','yes')"`] },
      { name: "ui", repository: "core", command: printer(["  ✔ never"]), when: ["ui/**"] },
      { name: "db", repository: "core", command: printer(["  ✔ never"]), guard: { env: "TEST_DB_URL", pattern: "localhost" } },
    ],
  }, "acme", ["core"]);
  try {
    const result = await runIntegrationSuites(settings, { app, workspaceRoot: root, reportDir: path.join(root, "report"), branch: "b", attempt: 1, log: (line) => log.push(line), env: { ...process.env, TEST_DB_URL: "mongodb://prod-db.example.com/x" }, changedFiles: { core: ["node/server.js"] } });
    assert.deepEqual(result.skipped, ["ui"]);
    assert.deepEqual(result.suites.map((suite) => [suite.name, suite.status]), [["api", "passed"], ["db", "error"]]);
    assert.deepEqual(result.suites[0].passedTitles, ["ACME-1-TC1 works", "ACME-1-TC2 also"]);
    assert.match(result.suites[1].failures[0].message, /TEST_DB_URL is "mongodb:\/\/prod-db.example.com\/x", which does not match localhost/);
    assert.equal(fs.readFileSync(path.join(root, "core", "torn-down"), "utf8"), "yes");
    assert.match(log.join("\n"), /Skipping ui: no changed file matches ui\/\*\*/);
    const redacted = await runIntegrationSuites(settings, { app, workspaceRoot: root, reportDir: path.join(root, "r2"), branch: "b", attempt: 1, log: () => {}, env: { ...process.env, TEST_DB_URL: "mongodb://user:secret@prod/x" }, changedFiles: { core: [] } });
    assert.doesNotMatch(redacted.suites[0].failures[0].message, /secret/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Xray: signs in once, creates a manual test per case, and imports results to one execution", async () => {
  const calls: Array<{ url: string; body: any; auth?: string }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body, auth: (init?.headers as Record<string, string> | undefined)?.Authorization });
    if (url.endsWith("/authenticate")) return new Response(JSON.stringify("tok123"), { status: 200 });
    if (url.endsWith("/graphql")) return new Response(JSON.stringify({ data: { createTest: { test: { issueId: "1", jira: { key: `ACME-${100 + calls.length}` } } } } }), { status: 200 });
    return new Response(JSON.stringify({ id: "9", key: "ACME-900" }), { status: 200 });
  }) as typeof fetch;
  const settings = normalizeApplication({ id: "a", projects: ["ACME"], scm: { provider: "bitbucket", workspace: "w" }, repositories: [], test_management: { base_url: "https://xray.example.com/", project: "ACME" } } as never).testManagement!;
  const plan = parseTestPlan(rawPlan([aCase("ACME-1#1", "positive"), aCase("ACME-1#1", "negative")]), criteria, ["ACME-1"])!;
  plan.cases[1].testKey = "ACME-77";
  const xray = createXray(settings, { XRAY_CLIENT_ID: "id", XRAY_CLIENT_SECRET: "secret" }, fetchImpl);
  const keys = await xray.createTests(plan, "ACME");
  assert.equal(keys["ACME-1-TC2"], "ACME-77", "a case that already has a test is not created again");
  assert.equal(calls.filter((call) => call.url.endsWith("/authenticate")).length, 1);
  const create = calls.find((call) => call.url.endsWith("/graphql"))!;
  assert.equal(create.url, "https://xray.example.com/api/v2/graphql");
  assert.equal(create.auth, "Bearer tok123");
  assert.equal(create.body.variables.jira.fields.summary, "[ACME-1-TC1] positive case for ACME-1#1");
  assert.deepEqual(create.body.variables.jira.fields.project, { key: "ACME" });
  assert.deepEqual(create.body.variables.steps[0], { action: "Open the profile", data: "One admin and one plain user", result: "The role shows" });
  assert.deepEqual(calls.find((call) => call.url.endsWith("/authenticate"))!.body, { client_id: "id", client_secret: "secret" });
  const imported = await xray.importResults({ project: "ACME", summary: "s", description: "d", results: [{ testKey: "ACME-77", status: "PASSED", comment: "ok" }] });
  assert.equal(imported.key, "ACME-900");
  assert.deepEqual(calls.at(-1)!.body.tests, [{ testKey: "ACME-77", status: "PASSED", comment: "ok" }]);
  await assert.rejects(() => createXray(settings, {}, fetchImpl).createTests(plan, "ACME"), /Xray credentials are missing/);
  assert.throws(() => normalizeApplication({ id: "a", projects: [], scm: { provider: "bitbucket", workspace: "w" }, repositories: [], test_management: { provider: "zephyr" } } as never), /Use xray/);
});

// ---- A run with test design ----

const devReport = `Done.\n\n\`\`\`json\n{ "repositoriesChanged": ["core-api"], "implementationSummary": "x", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-1" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nx" }] }\n\`\`\``;

test("test design runs before the code: the plan reaches the coder, Xray gets the cases, and the results go back at the end", async () => {
  const { config, cleanup } = workspaceConfig();
  const withDesign = { ...config, workflowConfig: { ...config.workflowConfig, defaults: { ...config.workflowConfig.defaults, test_design: true } } };
  withDesign.applications = withDesign.applications.map((app) => (app.projects.includes("ACME") ? { ...app, testManagement: { provider: "xray" as const, baseUrl: "https://x", clientIdEnv: "A", clientSecretEnv: "B", linkType: "Test", publish: true, pushResults: true } } : app));
  const prompts: string[] = [];
  const links: string[] = [];
  const assigned: string[] = [];
  const created: string[] = [];
  const imported: unknown[] = [];
  const manager: TestManager = {
    label: "Xray",
    createTests: async (plan) => Object.fromEntries(plan.cases.map((item, index) => { created.push(item.id); return [item.id, `ACME-${200 + index}`]; })),
    importResults: async (input) => { imported.push(input.results); return { key: "ACME-300" }; },
  };
  const agent = fakeAgent({
    launch: async (_app, prompt, phase) => { prompts.push(`${phase}::${prompt}`); return { agentId: "a", runId: phase }; },
    followUp: async (agentId, prompt, phase) => { prompts.push(`${phase}::${prompt}`); return { agentId, runId: String(phase) }; },
    waitForRun: async (_id, runId) => ({ id: runId, status: "FINISHED", result: runId === "test_design" ? rawPlan([aCase("ACME-1#1", "positive"), aCase("ACME-1#1", "negative"), aCase("ACME-1#2", "positive"), aCase("ACME-1#2", "permission")]) : devReport }),
  });
  const target = story("ACME-1", { description, subtasks: stageSubtasks() });
  const phases = planPhases({ ...(await import("../src/platform/config/index.js")).resolveWorkflow(withDesign.workflowConfig, "full"), test_design: true });
  try {
    assert.ok(phases.indexOf("test_design") > phases.indexOf("impact_analysis") && phases.indexOf("test_design") < phases.indexOf("development"));
    const result = await runOrchestrator(parseArgs(["ACME-1", "--skip=impact-analysis,developer-testing,integration-testing", "--approve-all"]), deps(withDesign, {
      tracker: fakeTracker(target, { linkIssues: async (type, inward, outward) => void links.push(`${type}:${inward}>${outward}`), assignToMe: async (key) => void assigned.push(key) }),
      agent, testManagerFor: () => manager,
    }));
    const state = loadState(config.paths.stateDir, "ACME-1")!;
    assert.equal(state.testPlan?.cases.length, 4);
    assert.deepEqual(state.testPlan?.gaps, []);
    assert.deepEqual(state.testPlan?.cases.map((item) => item.testKey), ["ACME-200", "ACME-201", "ACME-202", "ACME-203"]);
    assert.equal(links.length, 4);
    assert.equal(links[0], "Test:ACME-200>ACME-1");
    assert.deepEqual(assigned, ["ACME-200", "ACME-201", "ACME-202", "ACME-203"], "every Test the tool makes is given to the signed-in Jira account");
    const dev = prompts.find((entry) => entry.startsWith("development::"))!;
    assert.match(dev, /TEST CASES TO AUTOMATE/);
    assert.match(dev, /ACME-1-TC1 \[integration, positive\]/);
    assert.ok(prompts.findIndex((entry) => entry.startsWith("test_design::")) < prompts.findIndex((entry) => entry.startsWith("development::")));
    assert.equal(state.testManagement?.executionKey, "ACME-300");
    assert.deepEqual((imported[0] as Array<{ status: string }>).map((item) => item.status), ["TODO", "TODO", "TODO", "TODO"], "nothing ran, so nothing is reported as passed");
    const report = fs.readFileSync(path.join(config.paths.workspaceRoot, state.evidence!.report!), "utf8");
    assert.match(report, /## Test cases/);
    assert.match(report, /0 of 4 designed cases passed/);
    assert.equal(result.state?.completedPhases.includes("test_design"), true);
    assert.ok(fs.existsSync(path.join(config.paths.outputs.testPlans, "ACME-1", "TEST_PLAN_ACME-1.md")));
  } finally {
    cleanup();
  }
});

// ---- Test data in prefixed collections ----

test("test_data settings: the prefix must say test, and nothing is seeded without a verify step", () => {
  const ok = normalizeIntegration({ test_data: { prefix: "zz_test_", verify: ["node scripts/verify.js"], seed: [{ command: "node scripts/seed.js --set baseline", repository: "core" }], reset: ["node scripts/reset.js"] } }, "acme", ["core"]).testData!;
  assert.deepEqual([ok.prefixEnv, ok.prefix, ok.verify.length, ok.seed[0].repository, ok.reset.length], ["TEST_COLLECTION_PREFIX", "zz_test_", 1, "core", 1]);
  const bad = (raw: object) => () => normalizeIntegration({ test_data: raw as never }, "acme", ["core"]);
  assert.throws(bad({ prefix: "shop_", verify: ["x"] }), /must be lower case, contain "test", and end in an underscore/);
  assert.throws(bad({ prefix: "zz_test", verify: ["x"] }), /end in an underscore/);
  assert.throws(bad({ prefix: "Test_", verify: ["x"] }), /lower case/);
  assert.throws(bad({ prefix: "zz_test_" }), /needs a verify command/);
  assert.throws(bad({ prefix: "zz_test_", verify: [{ command: "x", repository: "nope" }] }), /not in repositories/);
  assert.equal(normalizeIntegration({}, "acme", []).testData, undefined);
});

test("the orchestrator verifies the prefix, resets and seeds before the suites, tells every suite the prefix, and resets after", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "test-data-"));
  fs.mkdirSync(path.join(root, "core"));
  const app = { repositories: [{ name: "core", path: "core" }] } as never;
  const note = (name: string) => `node -e "require('fs').appendFileSync('order.log','${name}:'+(process.env.TEST_COLLECTION_PREFIX||'unset')+'\\n')"`;
  const settings = normalizeIntegration({
    test_data: { prefix: "zz_test_", verify: [{ command: note("verify"), repository: "core" }], reset: [{ command: note("reset"), repository: "core" }], seed: [{ command: note("seed"), repository: "core" }] },
    suites: [{ name: "api", repository: "core", command: note("suite") }],
  }, "acme", ["core"]);
  try {
    const result = await runIntegrationSuites(settings, { app, workspaceRoot: root, reportDir: path.join(root, "r"), branch: "b", attempt: 1, log: () => {}, env: { ...process.env } });
    assert.equal(result.passed, true);
    assert.deepEqual(fs.readFileSync(path.join(root, "core", "order.log"), "utf8").trim().split("\n"), ["verify:zz_test_", "reset:zz_test_", "seed:zz_test_", "suite:zz_test_", "reset:zz_test_"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("when the prefix cannot be verified nothing is seeded, every suite reports why, and the data is still reset", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "test-data-"));
  fs.mkdirSync(path.join(root, "core"));
  const app = { repositories: [{ name: "core", path: "core" }] } as never;
  const note = (name: string) => `node -e "require('fs').appendFileSync('order.log','${name}\\n')"`;
  const settings = normalizeIntegration({
    test_data: { prefix: "zz_test_", verify: [{ command: `node -e "console.error('collection sellers is not prefixed');process.exit(3)"`, repository: "core" }], seed: [{ command: note("seed"), repository: "core" }], reset: [{ command: note("reset"), repository: "core" }] },
    suites: [{ name: "api", repository: "core", command: note("suite") }, { name: "ui", repository: "core", command: note("suite") }],
  }, "acme", ["core"]);
  try {
    const result = await runIntegrationSuites(settings, { app, workspaceRoot: root, reportDir: path.join(root, "r"), branch: "b", attempt: 1, log: () => {}, env: { ...process.env } });
    assert.equal(result.passed, false);
    assert.deepEqual(result.suites.map((suite) => suite.status), ["error", "error"]);
    assert.match(result.suites[0].failures[0].message, /Nothing was seeded, because without a verified prefix the data could land in real collections/);
    assert.match(result.suites[0].failures[0].message, /collection sellers is not prefixed/);
    assert.deepEqual(fs.readFileSync(path.join(root, "core", "order.log"), "utf8").trim().split("\n"), ["reset"], "no seed and no suite ran; only the final reset");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("agents are told to set the prefix before they run anything that can reach the database", async () => {
  const { testDataRules } = await import("../src/pipeline/core/prompt.js");
  const text = testDataRules({ prefixEnv: "TEST_COLLECTION_PREFIX", prefix: "zz_test_", seed: ["node scripts/seed.js"] });
  assert.match(text, /TEST_COLLECTION_PREFIX=zz_test_ first/);
  assert.match(text, /Never write to, update, or delete a collection whose name does not start with zz_test_/);
  assert.match(text, /node scripts\/seed\.js/);
  const design = testDesignPrompt({ app: { name: "A", id: "a", repositories: [] }, stories: [], criteria: [], branch: "b", suites: [], testData: { prefix: "zz_test_", seed: [] } });
  assert.match(design, /COLLECTIONS PREFIXED zz_test_/);
});

test("the test database commands refuse anything that is not a test database on this machine with a limited account", async () => {
  const { parseTestDatabase, applicationEnvironment } = await import("../src/pipeline/testing/test-database.js");
  const ok = parseTestDatabase("mongodb://simTestUser:pw@localhost:27017/shop_test");
  assert.deepEqual([ok.name, ok.host], ["shop_test", "localhost"]);
  assert.throws(() => parseTestDatabase(undefined), /TEST_MONGODB_URL is not set/);
  assert.throws(() => parseTestDatabase("mongodb://u:p@localhost:27017/shop"), /must end in _test/);
  assert.throws(() => parseTestDatabase("mongodb://u:p@localhost:27017/"), /must end in _test/);
  assert.throws(() => parseTestDatabase("mongodb://u:p@db.example.com:27017/shop_test"), /not this machine/);
  assert.equal(parseTestDatabase("mongodb://u:p@db.example.com:27017/shop_test", { allowRemote: true }).host, "db.example.com");
  assert.throws(() => parseTestDatabase("mongodb://root:p@localhost:27017/shop_test"), /admin account/);
  assert.throws(() => parseTestDatabase("http://localhost/shop_test"), /must start with mongodb:\/\//);
  assert.deepEqual(applicationEnvironment(ok, { env: { APP_DB: "url", APP_DB_NAME: "name" } }), { APP_DB: ok.url, APP_DB_NAME: "shop_test" });
});

// ---- Saved test results ----

test("a saved test run carries the audit fields, ties results to the code and the database, and reads back newest first", async () => {
  const { buildTestRun, saveTestRun, listTestRuns, loadTestRun, latestTestRuns, testRunComment } = await import("../src/pipeline/testing/store.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "results-"));
  const suite = (name: string, status: "passed" | "failed" | "error", extra: object = {}) => ({ name, type: "command" as const, command: `run ${name}`, cwd: "/w", status, exitCode: 0, durationMs: 1500, passed: status === "passed" ? 2 : 0, failed: status === "failed" ? 1 : 0, flaky: 0, skipped: 0, failures: status === "failed" ? [{ title: "ACME-1-TC2 breaks", message: "expected 200 got 500\nat x" }] : [], outputTail: "", passedTitles: status === "passed" ? ["ACME-1-TC1 works", "other"] : [], failedTitles: status === "failed" ? ["ACME-1-TC2 breaks"] : [], ...extra });
  try {
    const first = buildTestRun({
      storyKeys: ["ACME-1"], summary: "Show roles", applicationId: "acme", branch: "ACME-1", base: "develop", commits: { core: "abcdef0123456789" },
      stage: "integration", testDatabase: "shop_test", attempt: 1, startedAt: "2026-10-27T10:00:00.000Z", now: new Date("2026-10-27T10:01:30.000Z"),
      suites: [suite("api", "passed"), suite("ui", "failed")], skippedSuites: ["unit"],
      plan: [{ id: "ACME-1-TC1", criterion: "ACME-1#1", title: "works", kind: "positive", automation: "integration" }, { id: "ACME-1-TC2", criterion: "ACME-1#1", title: "breaks", kind: "negative", automation: "e2e" }, { id: "ACME-1-TC3", criterion: "ACME-1#2", title: "later", kind: "edge", automation: "manual" }],
      caseResults: { "ACME-1-TC1": "passed", "ACME-1-TC2": "failed", "ACME-1-TC3": "manual" },
      source: "intake", runKey: "ACME-1", account: "claude", engine: "claude", product: "Engineering Agent",
    });
    assert.equal(first.verdict, "failed");
    assert.equal(first.durationMs, 90_000);
    assert.deepEqual(first.totals, { suites: 2, passed: 2, failed: 1, errored: 0, skippedSuites: 1, cases: 3, casesPassed: 1, casesFailed: 1, casesNotRun: 0, casesManual: 1 });
    assert.deepEqual([first.audit.source, first.audit.account, first.audit.engine, first.testDatabase, first.commits.core], ["intake", "claude", "claude", "shop_test", "abcdef0123456789"]);
    assert.ok(first.audit.host && first.audit.osUser);
    assert.deepEqual(first.suites[0].tests, [{ title: "ACME-1-TC1 works", status: "passed" }, { title: "other", status: "passed" }]);
    assert.equal(buildTestRun({ ...{ storyKeys: ["A-1"], summary: "", applicationId: "a", branch: "b", base: "m", commits: {}, stage: "deploy" as const, attempt: 1, startedAt: "2026-10-27T10:00:00.000Z", runKey: "A-1", product: "p" }, suites: [suite("ui", "error")] }).verdict, "error", "a suite that could not run is not a pass and not a test failure");

    const second = buildTestRun({ storyKeys: ["ACME-1"], summary: "Show roles", applicationId: "acme", branch: "ACME-1", base: "develop", commits: {}, stage: "deploy", environment: "sandbox", target: "https://sandbox.example.com", attempt: 1, startedAt: "2026-10-27T11:00:00.000Z", suites: [suite("api", "passed")], runKey: "ACME-1", product: "p", now: new Date("2026-10-27T11:00:10.000Z") });
    saveTestRun(dir, first);
    saveTestRun(dir, second);
    assert.deepEqual(listTestRuns(dir, "ACME-1").map((run) => run.stage), ["deploy", "integration"], "newest first");
    assert.equal(loadTestRun(dir, "ACME-1", first.id)?.suites.length, 2);
    assert.equal(loadTestRun(dir, "ACME-1", "../../etc/passwd"), null);
    assert.equal(loadTestRun(dir, "ACME-1", "nope"), null);
    assert.deepEqual(latestTestRuns(dir).map((row) => [row.key, row.runs, row.latest.stage]), [["ACME-1", 2, "deploy"]]);
    assert.equal(listTestRuns(dir, "OTHER-9").length, 0);

    const text = testRunComment(first);
    assert.match(text, /^Test run FAILED before the pull request, 2026-10-27 10:01:30 UTC \(branch ACME-1, attempt 1\)\./);
    assert.match(text, /Tests: 2 passed, 1 failed\. api passed, ui failed\. Left out \(no change matched\): unit\./);
    assert.match(text, /Cases: 1 passed, 1 failed, 0 not run, 1 manual of 3\./);
    assert.match(text, /FAILED ACME-1-TC2: breaks/);
    assert.match(text, /ui: ACME-1-TC2 breaks — expected 200 got 500/);
    assert.match(testRunComment(second, "https://console.example.com/?run=ACME-1"), /Test run PASSED on sandbox \(https:\/\/sandbox\.example\.com\)[\s\S]*Details: https:\/\/console\.example\.com/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a story's label asks for an approval before its deploy, and it can only add one", async () => {
  const { wantsDeployApproval, argsWithDeployApproval } = await import("../src/pipeline/intake/labels.js");
  const { parseDelivery, applyDelivery, deliveryArgs } = await import("../src/pipeline/delivery/options.js");
  assert.equal(wantsDeployApproval(["backend", "Approve-Deploy"], "approve-deploy"), true);
  assert.equal(wantsDeployApproval(["approve"], "approve-deploy"), false);
  assert.equal(wantsDeployApproval(undefined, "approve-deploy"), false);
  assert.equal(wantsDeployApproval(["x"], ""), false);
  assert.deepEqual(argsWithDeployApproval(["--review=standard"], true), ["--review=standard", "--deploy-approval"]);
  assert.deepEqual(argsWithDeployApproval(["--review=standard"], false), ["--review=standard"]);
  const delivery = parseDelivery(["--deploy=sandbox", "--deploy-approval"]);
  assert.equal(delivery.deployApproval, true);
  assert.ok(deliveryArgs(delivery).includes("--deploy-approval"), "a resumed run keeps the approval");
  const workflow = (await import("../src/platform/config/index.js")).resolveWorkflow(workspaceConfig().config.workflowConfig, "full");
  const env = { id: "sandbox", label: "Sandbox", requireApproval: false, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] }, timeoutMinutes: 5, jobs: [] };
  assert.equal(applyDelivery(workflow, parseDelivery(["--deploy=sandbox"]), "full", env).gates.approve_before_deploy, false);
  assert.equal(applyDelivery(workflow, delivery, "full", env).gates.approve_before_deploy, true);
  assert.equal(applyDelivery(workflow, parseDelivery(["--deploy=uat"]), "full", { ...env, requireApproval: true }).gates.approve_before_deploy, true, "an environment that requires approval keeps it");
});

test("only the services that a suite which will run needs are started, and a service that already answers is never tested by accident", async () => {
  const { servicesToStart } = await import("../src/pipeline/integration/runner.js");
  const settings = normalizeIntegration({
    services: [{ name: "api", command: "x" }, { name: "web", command: "y" }],
    suites: [{ name: "unit", command: "npm test" }, { name: "api-tests", command: "a", repository: "core", services: ["api"], when: ["node/**"] }, { name: "ui-tests", command: "b", repository: "core", services: ["api", "web"], when: ["ui/**"] }],
  }, "acme", ["core"]);
  assert.deepEqual(servicesToStart(settings, { changedFiles: { core: ["node/a.js"] } }).map((service) => service.name), ["api"]);
  assert.deepEqual(servicesToStart(settings, { changedFiles: { core: ["ui/a.js"] } }).map((service) => service.name), ["api", "web"]);
  assert.deepEqual(servicesToStart(settings, { changedFiles: { core: ["docs/a.md"] } }).map((service) => service.name), [], "no suite needs an application, so none is started");
  assert.equal(servicesToStart(settings, {}).length, 2, "nothing known about the change: start what the suites name");
  const plain = normalizeIntegration({ services: [{ name: "api", command: "x" }], suites: [{ name: "unit", command: "npm test" }] }, "acme", []);
  assert.equal(servicesToStart(plain, {}).length, 1, "with no suite naming services, all start as before");
  assert.throws(() => normalizeIntegration({ services: [{ name: "api", command: "x" }], suites: [{ name: "s", command: "a", services: ["nope"] }] }, "acme", []), /needs service "nope", which is not in integration_testing.services \(api\)/);

  const http = await import("node:http");
  const server = http.createServer((_req, res) => res.end("ok")).listen(0);
  const port = (server.address() as { port: number }).port;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "svc-"));
  const logs: string[] = [];
  try {
    const guarded = normalizeIntegration({ services: [{ name: "api", command: "node -e \"setTimeout(()=>{},5000)\"", ready_url: `http://localhost:${port}/` }], suites: [{ name: "t", command: "node -e \"1\"" }] }, "acme", []);
    const result = await runIntegrationSuites(guarded, { app: { repositories: [] } as never, workspaceRoot: root, reportDir: path.join(root, "r"), branch: "b", attempt: 1, log: (line) => logs.push(line) });
    assert.equal(result.passed, false);
    assert.equal(result.suites[0].status, "error");
    assert.match(result.suites[0].failures[0].message, /already answers, so api was not started/);
    assert.match(logs.join("\n"), /different database/);
  } finally {
    server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("suites and services run without the orchestrator's own credentials, and an empty variable does not hide a program's default", async () => {
  const { childEnvironment } = await import("../src/platform/config/env.js");
  const env = childEnvironment({ PATH: "/bin", HOME: "/h", AWS_REGION: "", JIRA_API_TOKEN: "j", BITBUCKET_API_TOKEN: "b", JENKINS_API_TOKEN: "k", CLAUDE_CODE_OAUTH_TOKEN: "c", ANTHROPIC_API_KEY: "a", XRAY_CLIENT_SECRET: "x", TEST_MONGODB_URL: "mongodb://u:p@h/d_test", KEEP_ME: "yes" });
  assert.deepEqual(Object.keys(env).sort(), ["HOME", "KEEP_ME", "PATH"]);
});

test("a service does not take the console's own port, but can still be given one", async () => {
  const { childEnvironment } = await import("../src/platform/config/env.js");
  const env = childEnvironment({ PATH: "/bin", PORT: "8787", UI_PORT: "5173", AGENT_API_URL: "http://127.0.0.1:8787", SERVICE_PORT: "4900" });
  assert.deepEqual(Object.keys(env).sort(), ["PATH", "SERVICE_PORT"]);
  assert.equal({ ...env, ...{ PORT: "4900" } }.PORT, "4900", "a service's own env in services.yaml still sets PORT");
});

// ---- Only the tests related to the change ----

test("only the tests that mention a changed module run, a changed test runs itself, and shared files run everything", async () => {
  const { selectRelated } = await import("../src/pipeline/testing/related.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "related-"));
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  write("node/services/relationshipService.js", "exports.a = 1;");
  write("node/services/userService.js", "exports.b = 1;");
  write("node/services/index.js", "");
  write("test/unit/relationship.spec.js", "const s = require('../../node/services/relationshipService');");
  write("test/unit/user.spec.js", "const s = require('../../node/services/userService.js');");
  write("test/unit/other.spec.js", "const s = require('../../node/utilities/other');");
  write("test/unit/mentions-in-text.spec.js", "// relationshipServiceX is not the module\nconst x = 'relationshipServiceX';");
  write("node_modules/dep/test/unit/ignored.spec.js", "require('relationshipService')");
  const related = { mode: "tests" as const, command: "TESTING=test npx mocha {tests} --exit", sources: ["node/**"], tests: ["test/unit/**/*.spec.js"], fullWhen: ["package.json", "test/utils/**"] };
  try {
    const one = selectRelated(related, root, ["node/services/relationshipService.js"], "full");
    assert.equal(one.kind, "some");
    assert.equal((one as { command: string }).command, "TESTING=test npx mocha 'test/unit/relationship.spec.js' --exit");
    assert.match((one as { detail: string }).detail, /1 of 4 test files/);
    const both = selectRelated(related, root, ["node/services/relationshipService.js", "node/services/userService.js"], "full");
    assert.match((both as { command: string }).command, /relationship\.spec\.js' 'test\/unit\/user\.spec\.js'/);
    const itself = selectRelated(related, root, ["test/unit/other.spec.js"], "full");
    assert.match((itself as { command: string }).command, /other\.spec\.js/, "a changed test runs on its own");
    assert.equal(selectRelated(related, root, ["node/services/index.js"], "full").kind, "none", "an index file is found by its folder name, services, which no test mentions");
    assert.equal(selectRelated(related, root, ["README.md", "docs/a.md"], "full").kind, "none");
    assert.match((selectRelated(related, root, ["node/other/untested.js"], "full") as { reason: string }).reason, /no test mentions untested/);
    assert.deepEqual(selectRelated(related, root, ["package.json", "node/services/userService.js"], "full"), { kind: "all", reason: "package.json changed, which every test depends on" });
    assert.equal(selectRelated(related, root, undefined, "full").kind, "all");

    const files = { mode: "files" as const, command: "npx jest --findRelatedTests {files} --passWithNoTests", sources: ["src/**"], tests: [], fullWhen: ["craco.config.js"] };
    const ui = selectRelated(files, root, ["src/components/Card's.js", "src/a.test.js", "public/index.html", "docs/x.js"], "full");
    assert.equal((ui as { command: string }).command, "npx jest --findRelatedTests 'src/components/Card'\\''s.js' 'src/a.test.js' --passWithNoTests", "paths are quoted, a changed test is handed over, other folders are not");
    assert.equal(selectRelated(files, root, ["public/index.html"], "full").kind, "none");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a suite with related settings runs only the related tests, and is left out when nothing relates to the change", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "related-run-"));
  fs.mkdirSync(path.join(root, "core/ui/src"), { recursive: true });
  fs.mkdirSync(path.join(root, "core/test/unit"), { recursive: true });
  fs.writeFileSync(path.join(root, "core/test/unit/a.spec.js"), "require('../../node/a');");
  fs.writeFileSync(path.join(root, "core/test/unit/b.spec.js"), "require('../../node/b');");
  const app = { repositories: [{ name: "core", path: "core" }] } as never;
  const printer = "node -e \"console.log('RAN ' + process.argv.slice(1).join(' '))\" -- {tests}";
  const settings = normalizeIntegration({
    suites: [
      { name: "unit", repository: "core", command: "node -e \"console.log('WHOLE SUITE')\"", related: { mode: "tests", command: printer, sources: ["node/**"], tests: ["test/unit/**/*.spec.js"], full_when: ["package.json"] } },
      { name: "ui", repository: "core", dir: "ui", command: "node -e \"console.log('WHOLE UI')\"", related: { mode: "files", command: "node -e \"console.log('UI ' + process.argv.slice(1).join(' '))\" -- {files}", sources: ["src/**"] } },
    ],
  }, "acme", ["core"]);
  const logs: string[] = [];
  const run = (changed: Record<string, string[]> | undefined) => runIntegrationSuites(settings, { app, workspaceRoot: root, reportDir: path.join(root, "r"), branch: "b", attempt: 1, log: (line) => logs.push(line), env: { ...process.env }, changedFiles: changed });
  try {
    const some = await run({ core: ["node/a.js"] });
    assert.deepEqual(some.suites.map((suite) => suite.name), ["unit"], "the UI suite has no changed file under ui/");
    assert.deepEqual(some.skipped, ["ui"]);
    assert.match(some.suites[0].outputTail, /RAN .*test\/unit\/a\.spec\.js/);
    assert.doesNotMatch(some.suites[0].outputTail, /b\.spec|WHOLE/);
    assert.match(some.suites[0].command, /a\.spec\.js/);
    assert.match(logs.join("\n"), /unit: running 1 of 2 test files mention the change\./);
    assert.match(logs.join("\n"), /Skipping ui: no changed source file belongs to this suite\./);

    const ui = await run({ core: ["ui/src/App.js", "node/zzz.js"] });
    assert.match(ui.suites.find((suite) => suite.name === "ui")!.outputTail, /UI .*src\/App\.js/, "the folder prefix is removed");
    assert.deepEqual(ui.skipped, ["unit"], "nothing mentions zzz");

    const all = await run(undefined);
    assert.match(all.suites[0].outputTail, /WHOLE SUITE/);
    assert.match(all.suites[1].outputTail, /WHOLE UI/);
    const shared = await run({ core: ["package.json"] });
    assert.match(shared.suites[0].outputTail, /WHOLE SUITE/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("related settings are checked: a mode, and a command with the place for the files", () => {
  const bad = (related: object) => () => normalizeIntegration({ suites: [{ name: "u", command: "x", related: related as never }] }, "acme", []);
  assert.throws(bad({ mode: "all", command: "x {files}" }), /Use files or tests/);
  assert.throws(bad({ mode: "files", command: "npx jest" }), /must contain \{files\}/);
  assert.throws(bad({ mode: "tests", command: "npx mocha {files}" }), /must contain \{tests\}/);
  const ok = normalizeIntegration({ suites: [{ name: "u", command: "x", related: { mode: "tests", command: "mocha {tests}" } }] }, "acme", []).suites[0].related!;
  assert.deepEqual(ok.tests, ["test/**/*.spec.js", "test/**/*.test.js"]);
});

test("a test plan is trimmed to the story: no repeats, and a positive and a negative case first", async () => {
  const { limitCases } = await import("../src/pipeline/testing/plan.js");
  const criteria = [{ id: "K-1#1", story: "K-1", text: "a" }] as never;
  const raw = [
    { criterion: "K-1#1", title: "low a", kind: "edge", priority: "low" },
    { criterion: "K-1#1", title: "Low A", kind: "edge", priority: "low" },
    { criterion: "K-1#1", title: "high b", kind: "edge", priority: "high" },
    { criterion: "K-1#1", title: "pos", kind: "positive", priority: "low" },
    { criterion: "K-1#1", title: "neg", kind: "negative", priority: "low" },
  ];
  assert.deepEqual(limitCases(raw, criteria, 2).map((item) => item.title).sort(), ["low a", "pos"]);
  assert.equal(limitCases(raw, criteria, 3).length, 3);
});

test("a run that names tiers runs the suites in them, optional ones too, and a run that names none is unchanged", async () => {
  const { suitesForRun, normalizeIntegration, isKnownFailure } = await import("../src/pipeline/integration/settings.js");
  const base = { type: "command", command: "x", setup: [], env: {}, timeoutMinutes: 5 } as const;
  const suites = [
    { ...base, name: "smoke-api", tier: "smoke", optional: true },
    { ...base, name: "unit", tier: "sanity" },
    { ...base, name: "full-ui", optional: true },
    { ...base, name: "plain" },
  ] as never[];
  const names = (profile: object | undefined) => suitesForRun(suites, profile as never).suites.map((suite: { name: string }) => suite.name);
  assert.deepEqual(names(undefined), ["unit", "plain"], "no tier: the suites it always ran");
  assert.deepEqual(names({ tiers: ["smoke"] }), ["smoke-api"]);
  assert.deepEqual(names({ tiers: ["smoke", "sanity"] }), ["smoke-api", "unit"]);
  assert.deepEqual(names({ tiers: ["regression"] }), ["full-ui", "plain"], "a suite with no tier is regression");
  assert.deepEqual(names({ tiers: ["smoke"], withSuites: ["full-ui"], skipSuites: ["smoke-api"] }), ["full-ui"]);
  assert.throws(() => normalizeIntegration({ suites: [{ name: "a", command: "x", tier: "nightly" }] } as never, "app", []), /tier "nightly"\. Use smoke, sanity, regression/);
  assert.throws(() => normalizeIntegration({ suites: [{ name: "a", command: "x", known_failures: ["/(/"] }] } as never, "app", []), /not a valid regular expression/);
  const own = { knownFailures: ["processPreloadRelationshipType", "/dedicated section$/"] };
  assert.equal(isKnownFailure(own, "suite processPreloadRelationshipType handles x"), true);
  assert.equal(isKnownFailure(own, "skips apps that already have a dedicated section"), true);
  assert.equal(isKnownFailure(own, "a brand new failure"), false);
});

test("the policy's scenarios are read strictly, and a case names its scenario", async () => {
  const { normalizeTesting } = await import("../src/platform/policy/testing.js");
  const policy = normalizeTesting({ scenarios: [{ id: "customer-gift-wrap-on", title: "Customer with Gift Wrap on", description: "x", how: "login democustomer", tags: ["Customer", "AI"] }, { id: "customer-gift-wrap-off", status: "needed" }] });
  assert.deepEqual(policy.scenarios.map((item) => [item.id, item.status, item.tags]), [["customer-gift-wrap-on", "available", ["customer", "ai"]], ["customer-gift-wrap-off", "needed", []]]);
  assert.throws(() => normalizeTesting({ scenarios: [{ id: "Bad Id" }] }), /invalid id/);
  assert.throws(() => normalizeTesting({ scenarios: [{ id: "a-b", how: "x" }, { id: "a-b", how: "y" }] }), /repeats the id/);
  assert.throws(() => normalizeTesting({ scenarios: [{ id: "a-b", status: "maybe" }] }), /status "maybe"/);
  assert.throws(() => normalizeTesting({ scenarios: [{ id: "a-b" }] }), /available but says nothing about how/);
  const plan = parseTestPlan(rawPlan([aCase("ACME-1#1", "positive", { scenario: "customer-gift-wrap-on" }), aCase("ACME-1#1", "negative", { title: "other" })]), criteria, ["ACME-1"])!;
  assert.equal(plan.cases[0].scenario, "customer-gift-wrap-on");
  assert.equal(plan.cases[1].scenario, undefined);
  assert.match(casesForCoder(plan), /scenario: customer-gift-wrap-on/);
});

test("a case id the agent wrote at the start of a title is dropped, because the orchestrator assigns the id", () => {
  const plan = parseTestPlan(rawPlan([aCase("ACME-1#1", "positive", { title: "ACME-1-TC13 Shows the message" }), aCase("ACME-1#1", "negative", { title: "TC2 stays as it is" })]), criteria, ["ACME-1"])!;
  assert.deepEqual(plan.cases.map((item) => [item.id, item.title]), [["ACME-1-TC1", "Shows the message"], ["ACME-1-TC2", "TC2 stays as it is"]]);
});
