import { changeBaseApp } from "./workspace.js";
import fs from "node:fs";
import path from "node:path";

import { integrationDir } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { writeRunOutput } from "../../platform/run/output.js";
import { saveState } from "../core/state.js";
import { resolveEnvironment } from "../delivery/deploy.js";
import { suiteAccepted } from "../integration/report.js";
import { suitesForRun } from "../integration/settings.js";
import { runIntegrationSuites } from "../integration/runner.js";
import { changedFilesByRepository } from "../testing/changes.js";
import { caseResults, summarizeCases } from "../testing/results.js";
import { IntegrationAttempt, IntegrationSettings } from "../../types.js";

import { followUpAgent } from "./agent.js";
import { commentsEnabled } from "./comments.js";
import { deployStage } from "./releaser.js";
import { recordTestRun } from "./test-run-record.js";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Tester, on the deployed branch: runs the environment's chosen suites (unit, integration, browser) on this machine
 * against the environment the branch was just deployed to, before it is merged. With `fix_attempts` the agent may fix
 * a failure, push, and have the branch deployed and tested again; without it a failure stops the run with the report.
 */
export async function deployTestStage(run: RunContext) {
  const { app, config, state, stories, scope, deps, log } = run;
  const environment = run.environment ?? resolveEnvironment(app, run.delivery.deployEnv ?? "");
  const tests = environment.tests;
  if (!tests) return;
  const chosen = suitesForRun(app.integration.suites, state.launch?.profile).suites.filter((suite) => tests.suites.includes(suite.name)).map((suite) => ({ ...suite, baseUrl: environment.url ?? suite.baseUrl, env: { ...suite.env, DEPLOYED_ENVIRONMENT: environment.id } }));
  // The deployed application has its own data. Test data in prefixed collections is for the suites that start the application here.
  const settings: IntegrationSettings = { ...app.integration, services: [], suites: chosen, testData: undefined };
  const key = stories.length === 1 ? stories[0].key : scope.branch;
  const dir = integrationDir(config.paths, `${key}.deploy-${environment.id}`);
  const runner = deps.runIntegration ?? runIntegrationSuites;

  if (tests.waitSeconds > 0) {
    log(`Waiting ${tests.waitSeconds}s before testing ${environment.label}.`);
    await sleep(tests.waitSeconds * 1000);
  }

  const attempts: IntegrationAttempt[] = [];
  for (let number = 1; ; number += 1) {
    log(`Testing ${environment.label}${environment.url ? ` (${environment.url})` : ""}, run ${number}: ${chosen.map((suite) => suite.name).join(", ")}.`);
    const changedFiles = chosen.some((suite) => suite.when?.length || suite.related) ? await changedFilesByRepository(changeBaseApp(run), config.paths.workspaceRoot) : undefined;
    const attempt = await runner(settings, { app, workspaceRoot: config.paths.workspaceRoot, reportDir: dir, branch: scope.branch, attempt: number, log, output: writeRunOutput, changedFiles });
    attempts.push(attempt);
    record(run, environment.id, attempts);
    if (attempt.passed || number > tests.fixAttempts) break;

    log(`${environment.label} tests failed. Asking the agent to fix them (${number} of ${tests.fixAttempts}), then deploying again.`);
    await followUpAgent(run, "development", deployFixPrompt(attempt, environment.label, number, tests.fixAttempts, scope.branch));
    if (state.review) log("The fix is new code that the review did not see. Run the review again before merging if it matters.");
    await deployStage(run, { rebuild: true });
  }

  const last = attempts.at(-1)!;
  const file = writeReport(run, dir, environment.label, attempts);
  record(run, environment.id, attempts, file);
  const passed = last.passed;
  log(`${environment.label} tests ${passed ? "passed" : "failed"}. Report: ${path.relative(config.paths.workspaceRoot, file)}`);
  await recordTestRun(run, { stage: "deploy", attempt: last, attempts: attempts.length, environment: environment.id, target: environment.url, report: path.relative(config.paths.workspaceRoot, file), startedAt: attempts[0].startedAt });
  if (commentsEnabled(run.workflow)) {
    const cases = state.deployTests?.cases ? summarizeCases(state.deployTests.cases) : undefined;
    const line = `${config.product.name} tested ${environment.label} (${scope.branch}): ${passed ? "passed" : "failed"}. ${last.suites.map((suite) => `${suite.name} ${suite.status}`).join(", ")}${cases ? `. Cases: ${cases.passed} passed, ${cases.failed} failed, ${cases.notRun} not run` : ""}.`;
    for (const story of stories.filter((item) => !item.local)) await deps.tracker.addComment(story.key, line).catch(() => {});
  }
  if (!passed && tests.onFailure === "stop") {
    const failing = last.suites.filter((suite) => !suiteAccepted(suite)).map((suite) => `${suite.name}: ${suite.failures[0]?.title ?? suite.status}`).join("; ");
    throw new Error(`Tests against ${environment.label} failed (${failing}). The branch is deployed but not merged. See ${file}. Fix it and deploy again with --only=deploy, or set delivery.deploy.environments.${environment.id}.tests.fix_attempts to let the agent fix and redeploy.`);
  }
}

function record(run: RunContext, environment: string, attempts: IntegrationAttempt[], report?: string) {
  const last = attempts.at(-1)!;
  run.state.deployTests = {
    environment,
    passed: last.passed,
    attempts: attempts.length,
    suites: last.suites.map(({ name, status, passed, failed }) => ({ name, status, passed, failed })),
    ...(run.state.testPlan ? { cases: caseResults(run.state.testPlan, last) } : {}),
    ...(last.skipped?.length ? { skippedSuites: last.skipped } : {}),
    report: report ? path.relative(run.config.paths.workspaceRoot, report) : run.state.deployTests?.report,
    at: new Date().toISOString(),
  };
  saveState(run.config.paths.stateDir, run.state);
}

export function deployFixPrompt(attempt: IntegrationAttempt, label: string, number: number, max: number, branch: string) {
  const failing = attempt.suites.filter((suite) => !suiteAccepted(suite));
  const sections = failing.map((suite) => `### ${suite.name} (${suite.status})\nCommand: ${suite.command}\n${suite.failures.slice(0, 15).map((failure) => `- ${failure.title}\n${(failure.message || "(no message)").split("\n").map((line) => `    ${line}`).join("\n")}`).join("\n")}`);
  return `The branch ${branch} was deployed to ${label} and the tests run against it failed. This is fix attempt ${number} of ${max}.

${sections.join("\n\n")}

Find the cause of each failure. A failure against a deployed environment can also come from data or configuration there, not only code: if it is not caused by this branch, change nothing and say so.
Fix product code when the behavior is wrong. Fix a test only when the test itself is wrong, and say why. Do not skip, delete, or weaken tests, or raise timeouts to hide a failure.
Run the repository's own unit tests for what you change. Commit with the usual message format and push to ${branch}: git push origin ${branch}. Never force-push.
The orchestrator deploys the branch again and runs the suites again after your reply. Reply with one short paragraph: the cause, what you changed.`;
}

function writeReport(run: RunContext, dir: string, label: string, attempts: IntegrationAttempt[]) {
  const last = attempts.at(-1)!;
  const lines = [`# Tests on ${label}: ${run.stories.map((story) => story.key).join(", ")}`, "", `Branch ${run.scope.branch} · ${last.passed ? "passed" : "failed"} · ${attempts.length} run${attempts.length === 1 ? "" : "s"}`, "", "| Suite | Result | Passed | Failed |", "|---|---|---|---|"];
  for (const suite of last.suites) lines.push(`| ${suite.name} | ${suite.status} | ${suite.passed} | ${suite.failed} |`);
  if (last.skipped?.length) lines.push("", `Left out (no changed file matched): ${last.skipped.join(", ")}`);
  for (const suite of last.suites.filter((item) => !suiteAccepted(item))) {
    lines.push("", `## ${suite.name}`, ...suite.failures.slice(0, 20).flatMap((failure) => [`- ${failure.title}`, ...(failure.message ? ["  ```", ...failure.message.split("\n").slice(0, 12).map((line) => `  ${line}`), "  ```"] : [])]));
  }
  const file = path.join(dir, `DEPLOY_TESTS_${path.basename(dir)}.md`);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, `${lines.join("\n")}\n`);
  return file;
}
