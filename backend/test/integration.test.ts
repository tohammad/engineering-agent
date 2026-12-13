import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { normalizeApplication, resolveWorkflow } from "../src/platform/config/index.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { buildPrompt } from "../src/pipeline/core/prompt.js";
import { integrationFixPrompt, integrationReport } from "../src/pipeline/integration/report.js";
import { runCommand, runIntegrationSuites } from "../src/pipeline/integration/runner.js";
import { normalizeIntegration } from "../src/pipeline/integration/settings.js";
import { parsePlaywrightJson, playwrightInvocation } from "../src/pipeline/integration/playwright.js";
import { createScmProvider } from "../src/connectors/scm/index.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { IntegrationAttempt, IntegrationSettings } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, jiraSite, story, workspaceConfig } from "./helpers.js";

const links = { label: "Jira", browseUrl: (key: string) => `${jiraSite}/browse/${key}` };

/** A Playwright JSON report in the shape the json reporter writes. */
const playwrightReport = {
  stats: { expected: 3, unexpected: 1, flaky: 1, skipped: 1 },
  suites: [
    {
      title: "checkout.spec.ts",
      specs: [
        { title: "pays with a gift card", tests: [{ projectName: "chromium", status: "expected", results: [{ status: "passed" }] }] },
        {
          title: "rejects an expired card",
          tests: [{ projectName: "chromium", status: "unexpected", results: [{ status: "failed", error: { message: "\u001b[31mexpect(locator).toBeVisible() failed\u001b[39m\nLocator: getByText('Card expired')" } }] }],
        },
      ],
      suites: [{ title: "nested", specs: [{ title: "retries", tests: [{ status: "flaky", results: [] }] }] }],
    },
  ],
  errors: [],
};

test("integration settings have defaults and reject what cannot run", () => {
  const empty = normalizeIntegration(undefined, "app", []);
  assert.deepEqual(empty, { writeTests: true, maxFixAttempts: 2, onFailure: "stop", services: [], suites: [] });

  const settings = normalizeIntegration(
    {
      max_fix_attempts: 3,
      on_failure: "continue",
      services: [{ name: "web", repository: "web", command: "npm run dev", ready_url: "http://localhost:3000", env: { PORT: 3000 } }],
      suites: [{ name: "e2e", type: "playwright", repository: "web", base_url: "http://localhost:3000", setup: "npx playwright install chromium" }],
    },
    "app",
    ["web"]
  );
  assert.equal(settings.maxFixAttempts, 3);
  assert.equal(settings.onFailure, "continue");
  assert.equal(settings.services[0].timeoutSeconds, 120);
  assert.deepEqual(settings.services[0].env, { PORT: "3000" });
  assert.equal(settings.suites[0].command, "npx playwright test");
  assert.deepEqual(settings.suites[0].setup, ["npx playwright install chromium"]);
  assert.equal(settings.suites[0].timeoutMinutes, 30);

  assert.throws(() => normalizeIntegration({ suites: [{ type: "cypress", command: "x" }] }, "app", []), /Use playwright or command/);
  assert.throws(() => normalizeIntegration({ suites: [{ command: "x", repository: "api" }] }, "app", ["web"]), /names repository "api"/);
  assert.throws(() => normalizeIntegration({ suites: [{ type: "command" }] }, "app", []), /needs a command/);
  assert.throws(() => normalizeIntegration({ suites: [{ name: "a", command: "x" }, { name: "a", command: "y" }] }, "app", []), /used twice/);
  assert.throws(() => normalizeIntegration({ on_failure: "ignore" }, "app", []), /stop or continue/);
  assert.throws(() => normalizeIntegration({ services: [{ command: "x", ready_pattern: "(" }] }, "app", []), /ready_pattern/);

  const app = normalizeApplication({ id: "shop", scm: { provider: "github", namespace: "acme" }, repositories: ["web"], integration_testing: { suites: [{ type: "playwright", repository: "web" }] } });
  assert.equal(app.integration.suites[0].name, "playwright-1");
});

test("Playwright results are read from the JSON reporter", () => {
  const summary = parsePlaywrightJson(JSON.stringify(playwrightReport));
  assert.ok(summary);
  assert.deepEqual([summary.passed, summary.failed, summary.flaky, summary.skipped], [3, 1, 1, 1]);
  assert.equal(summary.failures.length, 1);
  assert.equal(summary.failures[0].title, "[chromium] checkout.spec.ts › rejects an expired card");
  assert.match(summary.failures[0].message, /^expect\(locator\)\.toBeVisible\(\) failed\nLocator/);
  assert.equal(parsePlaywrightJson("not json"), null);

  const added = playwrightInvocation("npx playwright test", "/r/results.json", "/r/html");
  assert.equal(added.command, "npx playwright test --reporter=line,json,html");
  assert.equal(added.env.PLAYWRIGHT_JSON_OUTPUT_FILE, "/r/results.json");
  assert.equal(added.env.PLAYWRIGHT_JSON_OUTPUT_NAME, "/r/results.json");
  assert.equal(added.env.PLAYWRIGHT_HTML_OPEN, "never");
  assert.equal(playwrightInvocation("npx playwright test --reporter=list,json", "a", "b").command, "npx playwright test --reporter=list,json");
});

test("suites run against started services, and the services are stopped afterwards", async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "integration-run-"));
  const port = await freePort();
  try {
    const web = path.join(workspace, "web");
    fs.mkdirSync(web);
    fs.writeFileSync(
      path.join(web, "server.mjs"),
      `import http from "node:http";
setTimeout(() => http.createServer((_q, s) => s.end("ok")).listen(${port}, () => console.log("listening")), 300);`
    );
    // Stands in for npx playwright test: checks the base URL is up, then writes a JSON report where Playwright would.
    fs.writeFileSync(
      path.join(web, "fake-playwright.mjs"),
      `import fs from "node:fs";
const response = await fetch(process.env.PLAYWRIGHT_BASE_URL);
if (await response.text() !== "ok") process.exit(2);
fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, ${JSON.stringify(JSON.stringify(playwrightReport))});
process.exit(1);`
    );
    const app = normalizeApplication({ id: "shop", scm: { provider: "github", namespace: "acme" }, repositories: ["web"] });
    const settings: IntegrationSettings = normalizeIntegration(
      {
        services: [{ name: "web", repository: "web", command: "node server.mjs", ready_url: `http://127.0.0.1:${port}/`, timeout_seconds: 20 }],
        suites: [
          { name: "e2e", type: "playwright", repository: "web", command: "node fake-playwright.mjs", base_url: `http://127.0.0.1:${port}` },
          { name: "api", type: "command", repository: "web", command: `node -e "process.exit(process.env.CI === '1' ? 0 : 3)"` },
        ],
      },
      "shop",
      ["web"]
    );
    const lines: string[] = [];
    const attempt = await runIntegrationSuites(settings, {
      app,
      workspaceRoot: workspace,
      reportDir: path.join(workspace, "reports"),
      branch: "SHOP-1",
      attempt: 1,
      log: (line) => lines.push(line),
    });

    assert.equal(attempt.passed, false);
    const [e2e, api] = attempt.suites;
    assert.equal(e2e.status, "failed");
    assert.deepEqual([e2e.passed, e2e.failed, e2e.flaky], [3, 1, 1]);
    assert.match(e2e.command, /--reporter=line,json,html$/);
    assert.equal(e2e.failures[0].title, "[chromium] checkout.spec.ts › rejects an expired card");
    assert.ok(fs.existsSync(path.join(workspace, "reports", "e2e", "results-attempt-1.json")));
    assert.equal(api.status, "passed");
    assert.ok(lines.includes("web is ready."));
    assert.equal(await answers(`http://127.0.0.1:${port}/`), false, "the service is stopped after the suites");
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("a service that never becomes ready marks every suite as not run", async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "integration-down-"));
  try {
    const app = normalizeApplication({ id: "shop", scm: { provider: "github", namespace: "acme" } });
    const settings = normalizeIntegration(
      {
        services: [{ name: "api", command: `node -e "console.error('port in use'); process.exit(4)"`, ready_pattern: "started" }],
        suites: [{ name: "api-tests", command: "node -e 0" }],
      },
      "shop",
      []
    );
    const attempt = await runIntegrationSuites(settings, { app, workspaceRoot: workspace, reportDir: workspace, branch: "b", attempt: 1, log: () => {} });
    assert.equal(attempt.passed, false);
    assert.equal(attempt.suites[0].status, "error");
    assert.match(attempt.suites[0].failures[0].message, /Service api did not become ready\. It exited with code 4\.\n.*port in use/);
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("a command that runs too long is stopped", async () => {
  const result = await runCommand(`node -e "setTimeout(() => {}, 60000)"`, { cwd: os.tmpdir(), env: process.env, timeoutMs: 300 });
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, null);
});

test("the fix prompt and report name every failing suite", () => {
  const attempt: IntegrationAttempt = {
    attempt: 1,
    passed: false,
    startedAt: "",
    suites: [
      { name: "e2e", type: "playwright", command: "npx playwright test", cwd: "/w/web", status: "failed", exitCode: 1, durationMs: 4000, passed: 3, failed: 1, flaky: 0, skipped: 0, failures: [{ title: "checkout › rejects an expired card", message: "Card expired not visible" }], outputTail: "", reportDir: "/w/reports/e2e/playwright-report" },
      { name: "api", type: "command", command: "npm run test:integration", cwd: "/w/api", status: "passed", exitCode: 0, durationMs: 1000, passed: 1, failed: 0, flaky: 0, skipped: 0, failures: [], outputTail: "" },
    ],
  };
  const prompt = integrationFixPrompt(attempt, 1, 2, "SHOP-1");
  assert.match(prompt, /fix attempt 1 of 2/);
  assert.match(prompt, /### e2e \(failed\)/);
  assert.match(prompt, /checkout › rejects an expired card\n    Card expired not visible/);
  assert.doesNotMatch(prompt, /### api/);
  assert.match(prompt, /Do not skip, delete, or weaken tests/);

  const report = integrationReport({
    storyKeys: ["SHOP-1"],
    branch: "SHOP-1",
    attempts: [attempt],
    settings: normalizeIntegration(undefined, "a", []),
    verifiedBy: "orchestrator",
    reportFile: "/w/reports/INTEGRATION_TESTS_SHOP-1.md",
  });
  assert.match(report, /\*\*Result:\*\* Failed/);
  assert.match(report, /\| e2e \| failed \| 3 \| 1 \| 0 \| 0 \| 4s \| \[HTML\]\(e2e\/playwright-report\/index\.html\) \|/);
  assert.match(report, /## Failures/);
});

test("the integration prompt lists the suites the orchestrator will run", () => {
  const { config, cleanup } = workspaceConfig();
  try {
    const app = normalizeApplication({
      id: "shop",
      scm: { provider: "github", namespace: "acme" },
      repositories: ["web"],
      integration_testing: {
        services: [{ name: "web", repository: "web", command: "npm run dev", ready_url: "http://localhost:3000" }],
        suites: [{ name: "e2e", type: "playwright", repository: "web", base_url: "http://localhost:3000" }],
      },
    });
    const workflow = resolveWorkflow(config.workflowConfig, "full", [], {}, {});
    const scope = { stories: [story("SHOP-1")], context: [], prMode: "separate" as const, branch: "SHOP-1", batchKeys: ["SHOP-1"], localWorkspace: true };
    const scm = createScmProvider(app.scm, {});
    const verified = buildPrompt(app, workflow, "integration_testing", { config, links, scm, scope: { ...scope, orchestratorRunsIntegration: true } });
    assert.match(verified, /Playwright tests that drive the UI/);
    assert.match(verified, /playwright\.config that reads its base URL from process\.env\.PLAYWRIGHT_BASE_URL/);
    assert.match(verified, /- e2e \(playwright\): `npx playwright test` in .*\/web against http:\/\/localhost:3000/);
    assert.match(verified, /- web: `npm run dev` in .*\/web, ready at http:\/\/localhost:3000/);
    assert.match(verified, /up to 2 times/);
    assert.match(verified, /"integrationResults"/);

    const self = buildPrompt(app, workflow, "integration_testing", { config, links, scm, scope });
    assert.match(self, /Run every integration and end-to-end suite that covers the changed repositories/);
    assert.match(self, /Record each suite's exact command/);
  } finally {
    cleanup();
  }
});

function shopConfig(integration: Record<string, unknown>) {
  const setup = workspaceConfig();
  const shop = normalizeApplication({ id: "shop", name: "Shop", projects: ["SHOP"], scm: { provider: "github", namespace: "acme" }, repositories: ["web"], integration_testing: integration });
  return { ...setup, config: { ...setup.config, applications: [shop] } };
}

const scm: ScmProvider = {
  id: "github",
  label: "GitHub",
  location: "GitHub owner acme",
  requestNoun: "pull request",
  credentialHint: "",
  canOpenPullRequests: () => false,
  newPullRequestUrl: () => "",
  openPullRequest: async () => ({ url: "", existing: false }),
};

const done = "Done.\n\n```json\n{ \"repositoriesChanged\": [\"web\"], \"testsAdded\": [\"e2e/gift-card.spec.ts\"] }\n```";

function suiteAttempt(attempt: number, passed: boolean): IntegrationAttempt {
  return {
    attempt,
    passed,
    startedAt: "",
    suites: [{ name: "e2e", type: "playwright", command: "npx playwright test", cwd: "/w", status: passed ? "passed" : "failed", exitCode: passed ? 0 : 1, durationMs: 10, passed: passed ? 4 : 3, failed: passed ? 0 : 1, flaky: 0, skipped: 0, failures: passed ? [] : [{ title: "gift card › expired", message: "not visible" }], outputTail: "" }],
  };
}

test("failing suites go back to the agent until they pass", async () => {
  const { config, workspace, cleanup } = shopConfig({ suites: [{ name: "e2e", type: "playwright", repository: "web" }] });
  const prompts: string[] = [];
  let runs = 0;
  try {
    const result = await runOrchestrator(
      parseArgs(["SHOP-1", "--only=integration", "--local"]),
      deps(config, {
        tracker: fakeTracker(story("SHOP-1")),
        scmFor: () => scm,
        agent: fakeAgent({
          launch: async (_app, prompt) => {
            prompts.push(prompt);
            return { agentId: "local-1", runId: "r1" };
          },
          followUp: async (agentId, prompt) => {
            prompts.push(prompt);
            return { agentId, runId: `r${prompts.length}` };
          },
          waitForRun: async (_a, runId) => ({ id: runId, status: "FINISHED", result: done }),
        }),
        runIntegration: async (_settings, context) => {
          runs += 1;
          assert.equal(context.branch, "SHOP-1");
          return suiteAttempt(context.attempt, context.attempt === 2);
        },
      })
    );
    assert.equal(runs, 2);
    assert.equal(prompts.length, 2);
    assert.match(prompts[0], /ACTIVE PHASE:\nintegration_testing/);
    assert.match(prompts[1], /fix attempt 1 of 2[\s\S]*gift card › expired/);
    assert.deepEqual(result.state?.completedPhases, ["integration_testing", "tracker_closeout"]);
    assert.equal(result.state?.integration?.passed, true);
    assert.equal(result.state?.integration?.attempts, 2);
    assert.equal(result.state?.integration?.verifiedBy, "orchestrator");
    // The finished stage is saved under the story with its audit fields.
    const saved = fs.readdirSync(path.join(config.paths.stateDir, "test-results", "SHOP-1")).filter((name) => name.endsWith(".json"));
    assert.equal(saved.length, 1);
    const record = JSON.parse(fs.readFileSync(path.join(config.paths.stateDir, "test-results", "SHOP-1", saved[0]), "utf8"));
    assert.deepEqual([record.verdict, record.stage, record.attempt, record.audit.source, record.storyKeys], ["passed", "integration", 2, "cli", ["SHOP-1"]]);
    assert.equal(result.state?.testRuns?.[0], record.id);
    const report = fs.readFileSync(path.join(workspace, "integration_tests", "SHOP-1", "INTEGRATION_TESTS_SHOP-1.md"), "utf8");
    assert.match(report, /\*\*Result:\*\* Passed/);
    assert.match(report, /## History/);
  } finally {
    cleanup();
  }
});

test("on_failure decides whether still-failing suites stop the run", async () => {
  const agent = fakeAgent({
    launch: async () => ({ agentId: "local-1", runId: "r" }),
    followUp: async (agentId) => ({ agentId, runId: "r" }),
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: done }),
  });
  const stop = shopConfig({ max_fix_attempts: 1, suites: [{ name: "e2e", type: "playwright", repository: "web" }] });
  try {
    let runs = 0;
    await assert.rejects(
      runOrchestrator(
        parseArgs(["SHOP-1", "--only=integration", "--local"]),
        deps(stop.config, { tracker: fakeTracker(story("SHOP-1")), scmFor: () => scm, agent, runIntegration: async (_s, c) => (runs++, suiteAttempt(c.attempt, false)) })
      ),
      /Integration tests still fail after 2 runs/
    );
    assert.equal(runs, 2);
    const saved = JSON.parse(fs.readFileSync(path.join(stop.config.paths.stateDir, "SHOP-1.json"), "utf8"));
    assert.deepEqual(saved.completedPhases, [], "a re-run starts integration testing again");
    assert.equal(saved.integration.passed, false);
  } finally {
    stop.cleanup();
  }

  const carryOn = shopConfig({ max_fix_attempts: 0, on_failure: "continue", suites: [{ name: "e2e", type: "playwright", repository: "web" }] });
  try {
    const result = await runOrchestrator(
      parseArgs(["SHOP-1", "--only=integration", "--local"]),
      deps(carryOn.config, { tracker: fakeTracker(story("SHOP-1")), scmFor: () => scm, agent, runIntegration: async (_s, c) => suiteAttempt(c.attempt, false) })
    );
    assert.ok(result.state?.completedPhases.includes("integration_testing"));
    assert.equal(result.state?.integration?.passed, false);
  } finally {
    carryOn.cleanup();
  }
});

test("without suites, or in the cloud, the agent runs the suites and reports them", async () => {
  const { config, cleanup } = shopConfig({});
  const reported = "Ran.\n\n```json\n{ \"integrationResults\": [{ \"suite\": \"playwright\", \"command\": \"npx playwright test\", \"passed\": 12, \"failed\": 0, \"status\": \"passed\" }] }\n```";
  try {
    const result = await runOrchestrator(
      parseArgs(["SHOP-1", "--only=integration"]),
      deps(config, {
        tracker: fakeTracker(story("SHOP-1")),
        scmFor: () => scm,
        agent: fakeAgent({ launch: async () => ({ agentId: "local-1", runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: reported }) }),
        runIntegration: async () => {
          throw new Error("the orchestrator has no suites to run");
        },
      })
    );
    assert.equal(result.state?.integration?.verifiedBy, "agent");
    assert.deepEqual(result.state?.integration?.suites.map((suite) => [suite.name, suite.passed]), [["playwright", 12]]);
  } finally {
    cleanup();
  }
});

test("a failure the agent reproduced on the base branch does not stop the story; any other failure does", async () => {
  const run = async (status: string) => {
    const { config, cleanup } = shopConfig({});
    const reported = `Ran.\n\n\`\`\`json\n{ "integrationResults": [
      { "suite": "unit", "command": "npm test -- src/a", "passed": 13, "failed": 0, "status": "passed" },
      { "suite": "full jest", "command": "npm test", "passed": 13, "failed": 2, "status": "${status}" }
    ] }\n\`\`\``;
    try {
      const result = await runOrchestrator(
        parseArgs(["SHOP-1", "--only=integration"]),
        deps(config, {
          tracker: fakeTracker(story("SHOP-1")),
          scmFor: () => scm,
          agent: fakeAgent({ launch: async () => ({ agentId: "local-1", runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: reported }) }),
        })
      );
      const report = fs.readFileSync(result.state!.integration!.report!, "utf8");
      return { integration: result.state?.integration, report };
    } finally {
      cleanup();
    }
  };

  const known = await run("pre-existing");
  assert.equal(known.integration?.passed, true);
  assert.deepEqual(known.integration?.suites.map((suite) => suite.status), ["passed", "pre-existing"]);
  assert.match(known.report, /Failing on the base branch too[\s\S]*full jest/);

  await assert.rejects(run("failed"), /Integration tests still fail/);
});

function freePort() {
  return new Promise<number>((resolve) => {
    const server = net.createServer().listen(0, () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

async function answers(url: string) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(1000) });
    return true;
  } catch {
    return false;
  }
}
