import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { resolveWorkflow } from "../src/platform/config/index.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { loadState } from "../src/pipeline/core/state.js";
import { parseKitReply, testKitSection } from "../src/pipeline/test-kits/generate.js";
import { TestKitRunner } from "../src/pipeline/test-kits/index.js";
import { planPhases } from "../src/platform/run/phases.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { deps, fakeAgent, fakeTracker, story, workspaceConfig } from "./helpers.js";

const devReport = `Done.\n\n\`\`\`json\n{ "repositoriesChanged": ["core-api"], "implementationSummary": "x", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-1" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nx" }] }\n\`\`\``;

const kitReply = (secondLine: string) => `A kit for paid orders.

\`\`\`yaml
title: Paid orders send a receipt
variables:
  - { name: order, label: Order id, default: o-1 }
steps:
  - id: paid
    title: A paid order sends a receipt
    send:
      kafka: { topic: orderPaid, key: "{order}", value: { order: "{order}" } }
    expect:
      - { log: "receipt sent for {order}", service: orders, log_service: orders-api }
  - id: again
    title: A second payment sends nothing
    send:
      kafka: { topic: orderPaid, key: "{order}", value: { order: "{order}", again: true } }
    expect:
      - { log: "${secondLine}", service: orders }
  - id: mail
    title: The receipt looks right
    note: Check the mailbox.
\`\`\``;

function fakeScm(opened: Array<Record<string, string>>): ScmProvider {
  return {
    id: "bitbucket", label: "Bitbucket", location: "x", requestNoun: "pull request", credentialHint: "",
    canOpenPullRequests: () => true,
    newPullRequestUrl: () => "",
    openPullRequest: async (input) => (opened.push({ ...input }), { url: `https://example.test/${input.repository}/pull/1`, existing: false }),
  };
}

test("the test kit step is off unless chosen, and runs after the tests and before the pull request", () => {
  const { config, cleanup } = workspaceConfig();
  try {
    assert.ok(!planPhases(resolveWorkflow(config.workflowConfig, "full")).includes("test_kit"));
    const phases = planPhases(resolveWorkflow(config.workflowConfig, "full", [], { enables: ["test-kit"] }, {}));
    assert.ok(phases.indexOf("test_kit") > phases.indexOf("integration_testing") && phases.indexOf("test_kit") < phases.indexOf("pull_request"));
    const skipped = { ...config.workflowConfig, defaults: { ...config.workflowConfig.defaults, test_kit: true } };
    assert.ok(planPhases(resolveWorkflow(skipped, "full")).includes("test_kit"), "an installation can turn it on by default");
    assert.ok(!planPhases(resolveWorkflow(skipped, "full", ["test-kit"])).includes("test_kit"), "and a run can still leave it out");
  } finally {
    cleanup();
  }
});

test("a kit reply is read by the same parser the Test kits page uses", () => {
  const good = parseKitReply(kitReply("receipt already sent for {order}"), "ACME-1");
  assert.ok("kit" in good && good.kit.steps.length === 3);
  assert.deepEqual(parseKitReply("no kit here", "ACME-1"), { error: "The reply has no yaml block." });
  assert.match((parseKitReply("```yaml\nsteps:\n  - id: a\n```", "ACME-1") as { error: string }).error, /needs a title/);
  assert.match(testKitSection({ key: "ACME-1", note: "start orders" }), /Not run locally: start orders\./);
});

test("a run writes the kit, runs it on the local services, sends a failed step back, and the pull request carries the results", async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  const appDir = path.join(workspace, "agent-config", "acme");
  const log = path.join(workspace, "orders.log");
  fs.writeFileSync(log, "");
  const withServices = {
    ...config,
    applications: config.applications.map((app) => (app.projects.includes("ACME") ? { ...app, dir: appDir, services: { services: [{ id: "orders", label: "Orders", kind: "process" as const, group: "backend", dependsOn: [], optionalDependsOn: [], env: {}, startTimeoutSeconds: 60, cwd: "core-api" }] } } : app)),
  };
  // The fake service answers a first payment, and a second one only after the agent has fixed the code.
  let fixed = false;
  const runner = () =>
    new TestKitRunner(appDir, path.join(workspace, "results"), [{ id: "local", label: "Local", kind: "local", ready: true }], {
      async produce(message) {
        const value = JSON.parse(message.value);
        if (!value.again) fs.appendFileSync(log, `receipt sent for ${value.order}\n`);
        else if (fixed) fs.appendFileSync(log, `receipt already sent for ${value.order}\n`);
        return { cluster: "local", partition: 0, offset: "1" };
      },
      logFile: () => log,
      searchLogs: async () => [],
      notRunning: async () => [],
      sleep: async () => {},
    });
  const prompts: string[] = [];
  let kitReplies = 0;
  const agent = fakeAgent({
    launch: async (_app, prompt, phase) => (prompts.push(`${phase}::${prompt}`), { agentId: "a", runId: String(phase) }),
    followUp: async (agentId, prompt, phase) => {
      prompts.push(`${phase}::${prompt}`);
      if (phase === "test_kit" && /these steps failed/.test(prompt)) fixed = true;
      return { agentId, runId: String(phase) };
    },
    waitForRun: async (_id, runId) => ({ id: runId, status: "FINISHED", result: runId === "test_kit" ? (kitReplies++, kitReply("receipt already sent for {order}")) : devReport }),
  });
  const opened: Array<Record<string, string>> = [];
  try {
    await runOrchestrator(parseArgs(["ACME-1", "--skip=impact-analysis,developer-testing,integration-testing", "--with=test-kit", "--approve-all"]), deps(withServices, {
      tracker: fakeTracker(story("ACME-1")),
      agent,
      scmFor: () => fakeScm(opened),
      testKits: runner,
    }));
    const saved = fs.readFileSync(path.join(appDir, "test-kits", "ACME-1.yaml"), "utf8");
    assert.match(saved, /title: Paid orders send a receipt/);
    const kitPrompt = prompts.find((entry) => entry.startsWith("test_kit::"))!;
    assert.match(kitPrompt, /- orders: Orders \(runs core-api\)/);
    assert.ok(prompts.some((entry) => entry.startsWith("test_kit::") && /A second payment sends nothing: Sent to local\/orderPaid .*Not seen within 20s: "receipt already sent for o-1"/.test(entry)), "the failed step went back to the agent");
    const state = loadState(config.paths.stateDir, "ACME-1")!;
    assert.deepEqual({ passed: state.testKit?.passed, failed: state.testKit?.failed, notRun: state.testKit?.notRun }, { passed: 2, failed: 0, notRun: 1 });
    assert.equal(opened.length, 1);
    assert.match(opened[0].description, /## Test kit\n\n\*\*ACME-1 tests, Local, \d{4}-\d\d-\d\d: 2 of 3 passed\*\*/);
    assert.match(opened[0].description, /\| A second payment sends nothing \| Passed \| `receipt already sent for o-1` \|/);
    assert.match(opened[0].description, /\| The receipt looks right \| Not run \|/);
    assert.ok(kitReplies >= 2);
  } finally {
    cleanup();
  }
});

test("a kit that cannot run here is still saved, and the pull request says why it was not run", async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  const appDir = path.join(workspace, "agent-config", "acme");
  const withServices = {
    ...config,
    applications: config.applications.map((app) => (app.projects.includes("ACME") ? { ...app, dir: appDir, services: { services: [{ id: "orders", label: "Orders", kind: "process" as const, group: "backend", dependsOn: [], optionalDependsOn: [], env: {}, startTimeoutSeconds: 60 }] } } : app)),
  };
  const runner = () => new TestKitRunner(appDir, path.join(workspace, "results"), [{ id: "local", label: "Local", kind: "local", ready: true }], {
    produce: async () => { throw new Error("nothing should be sent"); },
    logFile: () => path.join(workspace, "none.log"),
    searchLogs: async () => [],
    notRunning: async (ids) => ids,
  });
  const agent = fakeAgent({
    launch: async (_app, _prompt, phase) => ({ agentId: "a", runId: String(phase) }),
    followUp: async (agentId, _prompt, phase) => ({ agentId, runId: String(phase) }),
    waitForRun: async (_id, runId) => ({ id: runId, status: "FINISHED", result: runId === "test_kit" ? kitReply("x") : devReport }),
  });
  const opened: Array<Record<string, string>> = [];
  try {
    await runOrchestrator(parseArgs(["ACME-1", "--skip=impact-analysis,developer-testing,integration-testing", "--with=test-kit", "--approve-all"]), deps(withServices, {
      tracker: fakeTracker(story("ACME-1")), agent, scmFor: () => fakeScm(opened), testKits: runner,
    }));
    assert.ok(fs.existsSync(path.join(appDir, "test-kits", "ACME-1.yaml")));
    assert.match(opened[0].description, /## Test kit\n\nNot run locally: start orders on the Local services page, then run it from the Test kits page\./);
  } finally {
    cleanup();
  }
});
