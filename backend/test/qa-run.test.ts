import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { normalizeQa } from "../src/platform/policy/qa.js";
import { blockDir, clearBlocks, QaRuns, qaCommand, qaSuite, readBlocks } from "../src/pipeline/testing/qa-run.js";
import { FileUserSettingsStore } from "../src/platform/usersettings/store.js";
import { publicQaAccounts, qaCredentials, removeQaAccount, saveQaAccount } from "../src/platform/usersettings/qa-accounts.js";
import { saveAlerts } from "../src/platform/usersettings/service.js";
import type { IntegrationAttempt, IntegrationSuite } from "../src/types.js";

const key = Buffer.alloc(32, 9);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "qa-"));
const raw = (over: Record<string, unknown> = {}) => ({ environments: [{ id: "sandbox", name: "Sandbox", suite: "ui", api_hosts: ["sandbox-api.example.com"], shared: true, roles: [{ id: "customer", label: "Customer", url: "https://sandbox.example.com" }, { id: "seller", label: "Seller", url: "https://connect.example.com" }], ...over }] });

test("environments are read strictly, because they decide where passwords may be sent", () => {
  const qa = normalizeQa(raw());
  assert.deepEqual([qa.environments[0].id, qa.environments[0].apiHosts, qa.environments[0].shared, qa.environments[0].roles.map((r) => r.id)], ["sandbox", ["sandbox-api.example.com"], true, ["customer", "seller"]]);
  assert.equal(normalizeQa({ environments: [{ id: "local", suite: "ui", api_hosts: ["localhost"], roles: [{ id: "customer", url: "http://localhost:4200/" }] }] }).environments[0].roles[0].url, "http://localhost:4200/", "http is allowed for localhost");
  assert.throws(() => normalizeQa(raw({ id: "Bad Id" })), /invalid id/);
  assert.throws(() => normalizeQa(raw({ suite: "" })), /needs suite/);
  assert.throws(() => normalizeQa(raw({ api_hosts: [] })), /needs api_hosts/);
  assert.throws(() => normalizeQa(raw({ api_hosts: ["https://api.example.com/api"] })), /host name only/);
  assert.throws(() => normalizeQa(raw({ roles: [] })), /needs roles/);
  assert.throws(() => normalizeQa(raw({ roles: [{ id: "customer", url: "http://sandbox.example.com" }] })), /must start with https/);
  assert.throws(() => normalizeQa(raw({ roles: [{ id: "customer", url: "nope" }] })), /needs url/);
  assert.throws(() => normalizeQa(raw({ roles: [{ id: "customer", url: "https://a.example.com" }, { id: "customer", url: "https://b.example.com" }] })), /repeats/);
  assert.throws(() => normalizeQa({ environments: [raw().environments[0], raw().environments[0]] }), /repeats the id/);
});

test("the command runs the chosen roles, and one story when asked, and refuses anything that is not a role or a key", () => {
  assert.equal(qaCommand("npx playwright test --project=customer --project=seller", ["customer"]), "npx playwright test --project=customer");
  assert.equal(qaCommand("npx playwright test", ["customer", "seller"], "PROJ-43125"), "npx playwright test --project=customer --project=seller --grep=PROJ-43125");
  assert.throws(() => qaCommand("npx playwright test", ["customer; rm -rf /"]), /not a role/);
  assert.throws(() => qaCommand("npx playwright test", ["customer"], "PROJ-1; curl x"), /not a story key/);
  assert.throws(() => qaCommand("npx playwright test", ["customer"], "proj-1"), /not a story key/);
});

const base: IntegrationSuite = { name: "ui", type: "playwright", dir: "/x/e2e", command: "npx playwright test --project=customer --project=seller", setup: ["npm install"], env: { CUSTOMER_EMAIL: "installation@x.co", CUSTOMER_PASSWORD: "installation-secret", CUSTOMER_URL: "http://localhost:4200/", API_URL: "http://localhost:3100", E2E_ALLOWED_API_HOSTS: "localhost", SOMETHING: "kept" }, timeoutMinutes: 20, tier: "regression", optional: true, when: ["ui/**"], services: ["stack"], guard: { env: "X", pattern: "y" }, teardown: ["rm x"] } as IntegrationSuite;
const environment = normalizeQa(raw()).environments[0];

test("the suite uses this environment's addresses and this person's accounts, and nothing of the installation's own logins", () => {
  const suite = qaSuite({ base, environment, roles: ["customer"], credentials: { customer: { email: "ana@x.co", password: "ana-pass" } }, storyKey: "PROJ-43125", blocks: "/blocks/ana/sandbox" });
  assert.equal(suite.command, "npx playwright test --project=customer --grep=PROJ-43125");
  assert.deepEqual(suite.env, { API_URL: "http://localhost:3100", SOMETHING: "kept", E2E_ALLOWED_API_HOSTS: "sandbox-api.example.com", E2E_STATE_DIR: "/blocks/ana/sandbox", CUSTOMER_URL: "https://sandbox.example.com", CUSTOMER_EMAIL: "ana@x.co", CUSTOMER_PASSWORD: "ana-pass" });
  assert.ok(!JSON.stringify(suite).includes("installation-secret") && !JSON.stringify(suite).includes("installation@x.co"), "the suite's own logins are gone");
  assert.deepEqual([suite.services, suite.when, suite.guard, suite.optional, suite.tier, suite.teardown, suite.dir, suite.setup], [undefined, undefined, undefined, undefined, undefined, [], "/x/e2e", ["npm install"]]);
  assert.throws(() => qaSuite({ base, environment, roles: ["customer", "seller"], credentials: { customer: { email: "a@x.co", password: "p" } }, blocks: "/b" }), /no account for Seller/);
});

test("test accounts are sealed, never sent back, kept apart from alerts, and removable", async () => {
  const store = new FileUserSettingsStore(tmp());
  const none = await saveAlerts(store, "ana@x.co", { events: ["failed"] }, { key });
  assert.deepEqual(none.events, ["failed"]);
  await assert.rejects(() => saveQaAccount(store, "ana@x.co", "sandbox", "customer", { email: "not an email", password: "p" }, { key }), /email address/);
  await assert.rejects(() => saveQaAccount(store, "ana@x.co", "sandbox", "customer", { email: "b@x.co" }, { key }), /Enter the password/);
  await assert.rejects(() => saveQaAccount(store, "ana@x.co", "sandbox", "customer", { email: "b@x.co", password: "p" }, { key: null }), /SETTINGS_ENCRYPTION_KEY/);
  const shown = await saveQaAccount(store, "ana@x.co", "sandbox", "customer", { email: "b@x.co", password: "TopSecret1" }, { key });
  assert.deepEqual(shown, { "sandbox:customer": { email: "b@x.co", passwordSaved: true, totpSaved: false } });
  assert.ok(!JSON.stringify(shown).includes("TopSecret1"));
  const stored = await store.get("ana@x.co");
  assert.ok(!JSON.stringify(stored).includes("TopSecret1"), "the password is not stored in the clear");
  assert.deepEqual(qaCredentials(stored, "sandbox", "customer", key), { email: "b@x.co", password: "TopSecret1" });
  assert.equal(qaCredentials(stored, "sandbox", "customer", Buffer.alloc(32, 1)), null, "another key cannot read it");
  assert.equal(qaCredentials(stored, "sandbox", "seller", key), null);
  assert.deepEqual(stored!.alerts.events, ["failed"], "saving an account keeps the alerts");
  await saveAlerts(store, "ana@x.co", { events: ["completed"] }, { key });
  assert.equal(publicQaAccounts(await store.get("ana@x.co"))["sandbox:customer"].passwordSaved, true, "saving alerts keeps the account");
  const changed = await saveQaAccount(store, "ana@x.co", "sandbox", "customer", { email: "new@x.co" }, { key });
  assert.equal(changed["sandbox:customer"].email, "new@x.co");
  assert.equal(qaCredentials(await store.get("ana@x.co"), "sandbox", "customer", key)!.password, "TopSecret1", "changing only the email keeps the password");
  await saveQaAccount(store, "vik@x.co", "sandbox", "customer", { email: "v@x.co", password: "VikPass" }, { key });
  assert.equal(qaCredentials(await store.get("ana@x.co"), "sandbox", "customer", key)!.email, "new@x.co", "one person's account never touches another's");
  assert.deepEqual(await removeQaAccount(store, "ana@x.co", "sandbox", "customer"), {});
});

const application = { id: "acme", name: "Acme", default_branch: "master", integration: { suites: [base], services: [], writeTests: false, maxFixAttempts: 0, onFailure: "stop" } } as never;
const attempt = (over: Partial<IntegrationAttempt["suites"][0]> = {}): IntegrationAttempt => ({ attempt: 1, passed: over.status !== "failed" && over.status !== "error", startedAt: new Date().toISOString(), suites: [{ name: "qa-sandbox", type: "playwright", command: "x", cwd: "/x", status: "passed", exitCode: 0, durationMs: 10, passed: 2, failed: 0, flaky: 0, skipped: 0, failures: [], outputTail: "", passedTitles: ["[customer] › login", "[customer] › PROJ-1-TC1 shows"], ...over }] });
async function runWith(result: (suite: IntegrationSuite, env: Record<string, string | undefined>) => IntegrationAttempt | Promise<IntegrationAttempt>, over: { storyKey?: string; roles?: string[]; blockedAfter?: boolean } = {}) {
  const stateDir = tmp();
  const seen: { env?: Record<string, string | undefined>; command?: string; output?: string } = {};
  const runs = new QaRuns({
    stateDir, workspaceRoot: "/w", productName: "Agent",
    run: async (settings, context) => {
      const suite = settings.suites[0];
      seen.env = { ...suite.env }; seen.command = suite.command; seen.output = JSON.stringify(settings) + JSON.stringify(context.env && Object.keys(context.env));
      context.output?.("\u001b[32m  ✓  1 login\u001b[0m\n");
      if (over.blockedAfter) { fs.mkdirSync(blockDir(stateDir, "ana@x.co", "sandbox"), { recursive: true }); fs.writeFileSync(path.join(blockDir(stateDir, "ana@x.co", "sandbox"), ".login-failed-customer.json"), JSON.stringify({ at: "2026-10-31T10:00:00Z", reason: "the login answered HTTP 401" })); }
      return result(suite, suite.env);
    },
  });
  const view = runs.start({ userId: "ana@x.co", application, environment, roles: over.roles ?? ["customer"], credentials: { customer: { email: "ana@x.co", password: "ana-pass" }, seller: { email: "s@x.co", password: "s-pass" } }, ...(over.storyKey ? { storyKey: over.storyKey, storySummary: "A story" } : {}) });
  for (let i = 0; i < 200 && runs.get(view.id)!.status === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  return { runs, view: runs.get(view.id)!, seen, stateDir };
}

test("a run that passes lists its tests, is saved with the story's results, and never shows the account", async () => {
  const { view, seen, stateDir, runs } = await runWith(() => attempt(), { storyKey: "PROJ-1" });
  assert.deepEqual([view.status, view.scope, view.storyKey, view.totals], ["passed", "story", "PROJ-1", { passed: 2, failed: 0, skipped: 0 }]);
  assert.deepEqual(view.tests.map((t) => t.title), ["[customer] › login", "[customer] › PROJ-1-TC1 shows"]);
  assert.equal(seen.command, "npx playwright test --project=customer --grep=PROJ-1");
  assert.equal(seen.env!.CUSTOMER_PASSWORD, "ana-pass", "the tests themselves get the account");
  assert.ok(!JSON.stringify(view).includes("ana-pass") && !JSON.stringify(runs.list()).includes("ana-pass"), "the run view never carries the password");
  assert.ok(!fs.readFileSync(path.join(stateDir, "qa-runs.json"), "utf8").includes("ana-pass"), "nor does the saved history");
  assert.ok(view.output.some((line) => line.includes("✓  1 login")) && !view.output.some((line) => line.includes("\u001b")), "live output is shown without colour codes");
  assert.ok(view.recordId && fs.existsSync(path.join(stateDir, "test-results", "PROJ-1")), "saved with the story's other test results");
});

test("failures show what failed and why, and a story with no tests says so instead of failing", async () => {
  const failed = await runWith(() => attempt({ status: "failed", exitCode: 1, passed: 1, failed: 1, failures: [{ title: "[customer] › checkout", message: "Expected visible\nReceived hidden" }], failedTitles: ["[customer] › checkout"] }));
  assert.deepEqual([failed.view.status, failed.view.totals!.failed], ["failed", 1]);
  const { triage, ...shown } = failed.view.tests.find((t) => t.status === "failed")!;
  assert.deepEqual(shown, { title: "[customer] › checkout", status: "failed", message: "Expected visible\nReceived hidden" });
  assert.ok(triage && triage.why && triage.next, "a failed test comes with a first guess at the cause");
  assert.deepEqual(failed.view.causes?.map((cause) => cause.count), [1]);
  const none = await runWith(() => attempt({ status: "failed", exitCode: 1, passed: 0, failed: 0, passedTitles: [], failures: [{ title: "x", message: "m" }], outputTail: "Error: No tests found" }), { storyKey: "PROJ-9" });
  assert.equal(none.view.status, "no_tests");
  assert.match(none.view.message!, /No test mentions PROJ-9/);
  const broken = await runWith(() => attempt({ status: "error", exitCode: null, passed: 0, passedTitles: [], failures: [{ title: "qa-sandbox", message: "Folder /x does not exist." }] }));
  assert.deepEqual([broken.view.status, broken.view.message], ["error", "Folder /x does not exist."]);
  const thrown = await runWith(() => { throw new Error("boom"); });
  assert.deepEqual([thrown.view.status, thrown.view.message], ["error", "boom"]);
});

test("a failed sign-in stops that role for that person, says so, and the stop lifts when the account is fixed", async () => {
  const { view, stateDir, runs } = await runWith(() => attempt({ status: "failed", exitCode: 1, passed: 0, failed: 1, failures: [{ title: "login", message: "stayed on login" }], failedTitles: ["login"] }), { blockedAfter: true });
  assert.equal(view.status, "blocked");
  assert.match(view.message!, /Signing in as customer failed \(the login answered HTTP 401\).*does not lock/);
  assert.equal(view.recordId, undefined, "a blocked run is not saved as a test result");
  const dir = blockDir(stateDir, "ana@x.co", "sandbox");
  assert.deepEqual(readBlocks(dir).map((b) => b.role), ["customer"]);
  assert.throws(() => runs.start({ userId: "ana@x.co", application, environment, roles: ["customer"], credentials: { customer: { email: "a@x.co", password: "p" } } }), /failed last time.*Fix the account/);
  assert.notEqual(blockDir(stateDir, "vik@x.co", "sandbox"), dir, "each person has a folder of their own");
  assert.deepEqual(readBlocks(blockDir(stateDir, "vik@x.co", "sandbox")), [], "so Vik is not stopped");
  clearBlocks(dir, "seller");
  assert.equal(readBlocks(dir).length, 1, "clearing another role changes nothing");
  clearBlocks(dir, "customer");
  assert.deepEqual(readBlocks(dir), []);
});

test("a run needs a suite that exists, someone to sign in as, and one person's runs are not another's", async () => {
  const runs = new QaRuns({ stateDir: tmp(), workspaceRoot: "/w", productName: "Agent", run: async () => attempt() });
  assert.throws(() => runs.start({ userId: "a@x.co", application: { ...(application as object), integration: { suites: [] } } as never, environment, roles: ["customer"], credentials: {} }), /not in Acme's integration_testing.suites/);
  assert.throws(() => runs.start({ userId: "a@x.co", application, environment, roles: [], credentials: {} }), /Pick who to sign in as/);
  const mine = runs.start({ userId: "a@x.co", application, environment, roles: ["customer"], credentials: { customer: { email: "a@x.co", password: "p" } } });
  runs.start({ userId: "b@x.co", application, environment, roles: ["customer"], credentials: { customer: { email: "b@x.co", password: "p" } } });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.deepEqual(runs.list("a@x.co").map((r) => r.id), [mine.id]);
  assert.equal(runs.list().length, 2);
  const reloaded = new QaRuns({ stateDir: (runs as unknown as { deps: { stateDir: string } }).deps.stateDir, workspaceRoot: "/w", productName: "Agent" });
  assert.equal(reloaded.list().length, 2, "the history survives a restart");
});

import { announceTestRun, testRunFieldValue } from "../src/pipeline/testing/announce.js";
import { storyCases, storyPlan } from "../src/pipeline/testing/story-cases.js";
import { testPlanComment } from "../src/pipeline/testing/plan.js";
import { buildTestRun, saveTestRun, testRunComment } from "../src/pipeline/testing/store.js";
import { saveState } from "../src/pipeline/core/state.js";
import type { TestPlan } from "../src/types.js";

const plan = (key = "PROJ-1"): TestPlan => ({
  storyKeys: [key], summary: "Plan", gaps: ["PROJ-1#2 has no negative case."], regression: [], generatedAt: "2026-10-31T09:00:00.000Z",
  cases: [
    { id: `${key}-TC1`, criterion: `${key}#1`, title: "Shows the tab", kind: "positive", priority: "high", automation: "e2e", preconditions: [], steps: [{ action: "open", expected: "tab" }], data: { summary: "", reuses: [], creates: [] } },
    { id: `${key}-TC2`, criterion: `${key}#1`, title: "Hides it when empty", kind: "negative", priority: "medium", automation: "e2e", preconditions: [], steps: [], data: { summary: "", reuses: [], creates: [] } },
    { id: `${key}-TC3`, criterion: `${key}#2`, title: "Copy reads well", kind: "positive", priority: "low", automation: "manual", manualReason: "wording", preconditions: [], steps: [], data: { summary: "", reuses: [], creates: [] } },
  ],
});

test("the plan Jira is told about lists every case with its id, so Jira and the console show the same list", () => {
  const text = testPlanComment("Agent", plan());
  assert.match(text, /^Agent designed 3 test cases for PROJ-1 \(2 to automate, 1 manual\)\./);
  assert.match(text, /PROJ-1-TC1 \[positive, e2e, high\] Shows the tab \(PROJ-1#1\)/);
  assert.match(text, /PROJ-1-TC2 \[negative, e2e\] Hides it when empty/);
  assert.match(text, /PROJ-1-TC3 \[positive, manual\] Copy reads well/);
  assert.match(text, /Not covered: PROJ-1#2 has no negative case\./);
  assert.match(text, /carries its case id in its title/);
  const many = { ...plan(), cases: Array.from({ length: 70 }, (_, i) => ({ ...plan().cases[0], id: `PROJ-1-TC${i + 1}` })) };
  assert.match(testPlanComment("Agent", many), /…and 10 more\./);
});

const record = (result: Record<string, "passed" | "failed" | "not_run" | "manual">, over: Partial<Parameters<typeof buildTestRun>[0]> = {}) => buildTestRun({ storyKeys: ["PROJ-1"], summary: "S", applicationId: "acme", branch: "b", base: "master", commits: {}, stage: "integration", attempt: 1, startedAt: new Date().toISOString(), suites: [], plan: plan().cases, caseResults: result, source: "console", runKey: "k", product: "Agent", ...over });

test("each run's Jira comment shows every case with its result, however the run was started", () => {
  const text = testRunComment(record({ "PROJ-1-TC1": "passed", "PROJ-1-TC2": "failed", "PROJ-1-TC3": "manual" }));
  assert.match(text, /Cases: 1 passed, 1 failed, 0 not run, 1 manual of 3\./);
  assert.match(text, /FAILED PROJ-1-TC2: Hides it when empty/);
  assert.match(text, /passed PROJ-1-TC1: Shows the tab/);
  assert.match(text, /manual PROJ-1-TC3: Copy reads well/);
  const untested = testRunComment(record({ "PROJ-1-TC1": "not_run", "PROJ-1-TC2": "not_run", "PROJ-1-TC3": "manual" }));
  assert.match(untested, /not run PROJ-1-TC1/);
});

test("the console shows the story's stored plan with the latest result of each case in each place, the same ones Jira was told", () => {
  const stateDir = tmp();
  assert.equal(storyCases(stateDir, "PROJ-1"), undefined, "nothing is shown before any test cases are designed");
  saveState(stateDir, { storyKey: "PROJ-1", applicationId: "acme", completedPhases: [], testPlan: plan() } as never);
  const early = record({ "PROJ-1-TC1": "failed", "PROJ-1-TC2": "passed", "PROJ-1-TC3": "manual" }, { now: new Date("2026-10-31T10:00:00Z"), startedAt: "2026-10-31T09:55:00.000Z" });
  const later = record({ "PROJ-1-TC1": "passed", "PROJ-1-TC2": "passed", "PROJ-1-TC3": "manual" }, { now: new Date("2026-10-31T11:00:00Z"), startedAt: "2026-10-31T10:55:00.000Z" });
  const sandbox = record({ "PROJ-1-TC1": "passed", "PROJ-1-TC2": "not_run", "PROJ-1-TC3": "manual" }, { stage: "deploy", environment: "Sandbox (shared)", now: new Date("2026-10-31T12:00:00Z"), startedAt: "2026-10-31T11:55:00.000Z" });
  for (const item of [early, later, sandbox]) saveTestRun(stateDir, item);
  const shown = storyCases(stateDir, "PROJ-1")!;
  assert.deepEqual([shown.cases.map((c) => c.id), shown.runs, shown.gaps.length], [["PROJ-1-TC1", "PROJ-1-TC2", "PROJ-1-TC3"], 3, 1]);
  const tc1 = shown.cases[0].results;
  assert.deepEqual(tc1.map((r) => [r.where, r.result]), [["Sandbox (shared)", "passed"], ["Before the pull request", "passed"]], "the newest result in each place; the earlier failure is replaced by the later pass");
  assert.deepEqual(shown.cases[1].results.map((r) => [r.where, r.result]), [["Sandbox (shared)", "not_run"], ["Before the pull request", "passed"]]);
  assert.equal(shown.cases[2].automation, "manual");
  assert.equal(shown.cases[2].manualReason, "wording");
  assert.equal(storyPlan(stateDir, "PROJ-1")!.cases.length, 3);
  const fromFile = path.join(tmp(), "plan.json");
  fs.writeFileSync(fromFile, JSON.stringify(plan("PROJ-7")));
  assert.equal(storyCases(tmp(), "PROJ-7", fromFile)!.cases.length, 3, "or from the plan file the designer wrote");
  assert.equal(storyCases(tmp(), "PROJ-8", path.join(tmp(), "missing.json")), undefined);
});

test("a run from the console is recorded per case against the plan, and tells Jira only when asked", async () => {
  const posted: string[] = [];
  const stateDir = tmp();
  const runs = new QaRuns({ stateDir, workspaceRoot: "/w", productName: "Agent", run: async () => attempt({ passedTitles: ["[customer] › PROJ-1-TC1 shows the tab"], passed: 1, failures: [{ title: "[customer] › PROJ-1-TC2 hides it when empty", message: "boom" }], failedTitles: ["[customer] › PROJ-1-TC2 hides it when empty"], failed: 1, status: "failed", exitCode: 1 }), announce: async (rec, request) => { posted.push(`${request.storyKey}: ${testRunComment(rec)}`); } });
  const start = (postToJira: boolean) => runs.start({ userId: "a@x.co", application, environment, roles: ["customer"], credentials: { customer: { email: "a@x.co", password: "p" } }, storyKey: "PROJ-1", storySummary: "S", plan: plan(), postToJira });
  const quiet = start(false);
  for (let i = 0; i < 100 && runs.get(quiet.id)!.status === "running"; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(posted.length, 0, "nothing is posted on the story unless asked");
  const saved = JSON.parse(fs.readFileSync(path.join(stateDir, "test-results", "PROJ-1", `${runs.get(quiet.id)!.recordId}.json`), "utf8"));
  // The pipeline's own rule, shared: a test that failed is failed, and a suite that failed overall does not vouch for its other cases.
  assert.deepEqual(saved.cases.map((c: { id: string; result: string }) => [c.id, c.result]), [["PROJ-1-TC1", "not_run"], ["PROJ-1-TC2", "failed"], ["PROJ-1-TC3", "manual"]], "each designed case has its own result, found by its id in the test title");
  const green = new QaRuns({ stateDir, workspaceRoot: "/w", productName: "Agent", run: async () => attempt({ passedTitles: ["[customer] › PROJ-1-TC1 shows the tab", "[customer] › PROJ-1-TC2 hides it when empty"], passed: 2 }) });
  const ok = green.start({ userId: "a@x.co", application, environment, roles: ["customer"], credentials: { customer: { email: "a@x.co", password: "p" } }, storyKey: "PROJ-1", plan: plan() });
  for (let i = 0; i < 100 && green.get(ok.id)!.status === "running"; i += 1) await new Promise((r) => setTimeout(r, 5));
  const greenSaved = JSON.parse(fs.readFileSync(path.join(stateDir, "test-results", "PROJ-1", `${green.get(ok.id)!.recordId}.json`), "utf8"));
  assert.deepEqual(greenSaved.cases.map((c: { result: string }) => c.result), ["passed", "passed", "manual"], "a green run records each case as passed");
  const loud = start(true);
  for (let i = 0; i < 100 && !runs.get(loud.id)!.jira; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.equal(runs.get(loud.id)!.jira?.posted, true);
  assert.match(posted[0], /^PROJ-1: Test run FAILED on Sandbox \(https:\/\/sandbox\.example\.com\)/);
  assert.match(posted[0], /FAILED PROJ-1-TC2: Hides it when empty/);
  assert.match(posted[0], /not run PROJ-1-TC1: Shows the tab/, "the same words the pipeline's comment uses, and the same case rule");
  assert.match(posted[0], /manual PROJ-1-TC3: Copy reads well/);
  const failing = new QaRuns({ stateDir: tmp(), workspaceRoot: "/w", productName: "Agent", run: async () => attempt(), announce: async () => { throw new Error("Jira said no"); } });
  const bad = failing.start({ userId: "a@x.co", application, environment, roles: ["customer"], credentials: { customer: { email: "a@x.co", password: "p" } }, storyKey: "PROJ-1", plan: plan(), postToJira: true });
  for (let i = 0; i < 100 && !failing.get(bad.id)!.jira; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(failing.get(bad.id)!.jira, { posted: false, message: "Jira said no" }, "a failure to post is reported, and the run still passed");
  assert.equal(failing.get(bad.id)!.status, "passed");
});

test("the shared announcement writes the comment and the results field the same way for the pipeline and the console", async () => {
  const calls: string[] = [];
  const tracker = { addComment: async (key: string, text: string) => { calls.push(`comment ${key}: ${text.split("\n")[0]}`); }, setFields: async (key: string, values: Record<string, string | number>) => { calls.push(`field ${key}: ${JSON.stringify(values)}`); return { skipped: [] }; } };
  const rec = record({ "PROJ-1-TC1": "passed", "PROJ-1-TC2": "passed", "PROJ-1-TC3": "manual" }, { suites: [{ name: "ui", type: "playwright", command: "x", cwd: "/x", status: "passed", exitCode: 0, durationMs: 1, passed: 2, failed: 0, flaky: 0, skipped: 0, failures: [], outputTail: "" }] });
  await announceTestRun(rec, { tracker, stories: [{ key: "PROJ-1" }, { key: "draft-1", local: true }], fieldName: "AI Test results", consoleUrl: "http://c/", link: "#tests", log: () => undefined });
  assert.equal(calls.length, 2, "a draft that only exists here is not told");
  assert.match(calls[0], /^comment PROJ-1: Test run PASSED/);
  assert.match(calls[1], /field PROJ-1: \{"AI Test results":"PASSED: 2 passed, 0 failed/);
  assert.match(testRunFieldValue(rec), /^PASSED: 2 passed, 0 failed/);
});

test("an account that asks for a one-time code keeps the authenticator secret sealed and hands it to the suite", async () => {
  const store = new FileUserSettingsStore(tmp());
  await assert.rejects(() => saveQaAccount(store, "ana@x.co", "uat", "customer", { email: "b@x.co", password: "p", totpSecret: "short" }, { key }), /authenticator secret/);
  const shown = await saveQaAccount(store, "ana@x.co", "uat", "customer", { email: "b@x.co", password: "p", totpSecret: "gezd gnbv-gy3t qojq gezd gnbv gy3t qojq" }, { key });
  assert.equal(shown["uat:customer"].totpSaved, true);
  assert.ok(!JSON.stringify(await store.get("ana@x.co")).includes("GEZDGNBV"), "the secret is not stored in the clear");
  const settings = await store.get("ana@x.co");
  const found = qaCredentials(settings, "uat", "customer", key)!;
  assert.equal(found.totpSecret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  const suite = qaSuite({ base, environment, roles: ["customer"], credentials: { customer: found }, blocks: "/b" });
  assert.equal(suite.env.CUSTOMER_TOTP_SECRET, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  // Saving the email alone keeps the secret; the installation's own value never reaches the suite.
  await saveQaAccount(store, "ana@x.co", "uat", "customer", { email: "c@x.co" }, { key });
  assert.equal(qaCredentials(await store.get("ana@x.co"), "uat", "customer", key)!.totpSecret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  const withInstallationValue = qaSuite({ base: { ...base, env: { ...base.env, CUSTOMER_TOTP_SECRET: "installation" } } as IntegrationSuite, environment, roles: ["customer"], credentials: { customer: { email: "a@x.co", password: "p" } }, blocks: "/b" });
  assert.equal(withInstallationValue.env.CUSTOMER_TOTP_SECRET, undefined);
});
