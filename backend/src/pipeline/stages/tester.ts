import { changeBaseApp } from "./workspace.js";
import fs from "node:fs";
import path from "node:path";

import { integrationDir, integrationReportFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { buildPrompt } from "../core/prompt.js";
import { extractCompletion } from "../core/report.js";
import { emitRunEvent } from "../../platform/run/events.js";
import { writeRunOutput } from "../../platform/run/output.js";
import { saveState } from "../core/state.js";
import { suitesForRun } from "../integration/settings.js";
import { integrationFixPrompt, integrationReport, integrationSummaryLine, suiteAccepted } from "../integration/report.js";
import { runIntegrationSuites } from "../integration/runner.js";
import { missingCasesPrompt } from "../testing/plan.js";
import { caseResults, summarizeCases } from "../testing/results.js";
import { changedFilesByRepository } from "../testing/changes.js";
import { AgentRunSnapshot, IntegrationAttempt, Phase, SuiteResult } from "../../types.js";

import { followUpAgent, runAgent } from "./agent.js";
import { recordTestRun } from "./test-run-record.js";
import { beginExecution, finishExecution } from "./qa-data.js";
import { commentsEnabled } from "./comments.js";
import { describePullRequests } from "./pull-request.js";
import { emitReport, rememberClaims, runAgentStage, templateRelative } from "./stage.js";
import { ensureSubtasks, subtaskFor } from "./subtasks.js";

/** Tester, first half: runs the unit, build, lint, and relevant checks of every changed repository and records the results. */
export async function developerTestStage(run: RunContext) {
  const { workflow, stories } = run;
  const keys = stories.map((story) => story.key).join(", ");
  await ensureSubtasks(
    run,
    "testing",
    workflow.create_developer_testing_subtask,
    `Execute unit, build, lint, and relevant integration checks for ${keys}. Record commands, results, and limitations using ${templateRelative(run, "developer-testing.md")}. Name the route or screen, the expected status or message, and who receives each notification the change sends.`
  );
  if (!workflow.developer_testing) return;
  await runAgentStage(run, "developer_testing", { save: (snapshot) => void describePullRequests(run, snapshot) });
}

/** Tester, second half: adds Playwright and integration tests, runs every suite, and sends failures back to the coder. */
export async function integrationTestStage(run: RunContext) {
  const { app, workflow, stories } = run;
  const keys = stories.map((story) => story.key).join(", ");
  await ensureSubtasks(
    run,
    "integration",
    workflow.create_integration_testing_subtask,
    `Add end-to-end and integration tests for the acceptance criteria of ${keys}, then run every integration suite of ${app.name}${
      app.integration.suites.length ? ` (${app.integration.suites.map((suite) => suite.name).join(", ")})` : ""
    } against the running application.`
  );
  if (!workflow.integration_testing) return;
  await runIntegrationPhase(run);
}

/**
 * The agent adds tests for the acceptance criteria, then the orchestrator runs every configured suite on this machine
 * and sends failures back to the agent until they pass or the fix attempts run out. Without suites, or when the agent
 * runs in the cloud where the orchestrator cannot reach the checkouts, the agent runs the suites and reports them.
 */
async function runIntegrationPhase(run: RunContext) {
  const { app, config, workflow, stories, state, scope, deps, log } = run;
  // A run uses the suites that are not optional, plus the optional ones it asked for, minus the ones it left out.
  const chosen = suitesForRun(app.integration.suites, state.launch?.profile);
  if (chosen.unknown.length) log(`These suites are not in ${app.name}'s integration_testing.suites and were ignored: ${chosen.unknown.join(", ")}.`);
  const profile = state.launch?.profile;
  // A run can ask for more than the application's defaults: write the missing tests, and allow more fix attempts.
  const settings = {
    ...app.integration,
    suites: chosen.suites,
    ...(profile?.writeTests ? { writeTests: true } : {}),
    ...(profile?.fixAttempts !== undefined ? { maxFixAttempts: profile.fixAttempts } : {}),
  };
  const phase: Phase = "integration_testing";
  const fileKey = stories.length === 1 ? stories[0].key : scope.branch;
  const orchestratorRuns = scope.localWorkspace && settings.suites.length > 0;
  if (settings.suites.length === 0) {
    log(`${app.name} lists no integration suites. The agent finds and runs the repositories' own integration and end-to-end suites.`);
  } else if (!scope.localWorkspace) {
    log("The agent runs in the cloud, where this machine cannot reach its checkouts. The agent runs the integration suites and reports them.");
  }

  let snapshot: AgentRunSnapshot | undefined;
  if (settings.writeTests || !orchestratorRuns) {
    const prompt = buildPrompt(app, workflow, phase, {
      config,
      links: run.links,
      scm: run.scm,
      scope: { stories, context: run.context, ...scope, orchestratorRunsIntegration: orchestratorRuns },
    });
    snapshot = await runAgent(run, phase, prompt);
  }

  const attempts: IntegrationAttempt[] = [];
  // One execution id for this run of the tests, handed to the suites so the data they create can be found, counted and removed.
  const execution = orchestratorRuns ? beginExecution(run) : undefined;
  if (orchestratorRuns) {
    const runner = deps.runIntegration ?? runIntegrationSuites;
    for (let number = 1; ; number += 1) {
      // Read each time: a fix between attempts changes which suites the change needs.
      const changedFiles = settings.suites.some((suite) => suite.when?.length || suite.related) ? await changedFilesByRepository(changeBaseApp(run), config.paths.workspaceRoot) : undefined;
      log(`Integration suites, run ${number}: ${settings.suites.map((suite) => suite.name).join(", ")}.`);
      const attempt = await runner(settings, {
        app,
        workspaceRoot: config.paths.workspaceRoot,
        reportDir: integrationDir(config.paths, fileKey),
        branch: scope.branch,
        attempt: number,
        log,
        output: writeRunOutput,
        changedFiles,
        ...(execution ? { env: execution.env } : {}),
      });
      attempts.push(attempt);
      emitIntegration(attempt, number, "orchestrator");
      recordIntegration(run, attempts, "orchestrator");
      if (attempt.passed) {
        // Green suites prove nothing about a case no test carries the id of. Ask for the missing tests, within the same attempts.
        const missing = state.testPlan ? Object.entries(caseResults(state.testPlan, attempt)).filter(([, result]) => result === "not_run").map(([id]) => id) : [];
        if (missing.length === 0 || number > settings.maxFixAttempts) break;
        log(`${missing.length} designed test case${missing.length === 1 ? " has" : "s have"} no automated test yet (${missing.join(", ")}). Asking the agent to write ${missing.length === 1 ? "it" : "them"}.`);
        snapshot = await followUpAgent(run, phase, missingCasesPrompt(state.testPlan!, missing, scope.branch));
        continue;
      }
      if (number > settings.maxFixAttempts) break;
      log(`Integration suites failed. Asking the agent to fix them (${number} of ${settings.maxFixAttempts}).`);
      snapshot = await followUpAgent(run, phase, integrationFixPrompt(attempt, number, settings.maxFixAttempts, scope.branch));
    }
  } else {
    attempts.push(attemptFromReport(snapshot?.result ?? ""));
    emitIntegration(attempts[0], 1, "agent");
    if (attempts[0].suites.length === 0) log("The agent reported no integration suite results.");
  }
  state.activePhase = undefined;

  const reportFile = integrationReportFile(config.paths, fileKey);
  const completion = extractCompletion(snapshot?.result ?? "");
  emitReport(completion);
  rememberClaims(run, completion);
  fs.mkdirSync(path.dirname(reportFile), { recursive: true });
  fs.writeFileSync(
    reportFile,
    `${integrationReport({
      storyKeys: stories.map((story) => story.key),
      branch: scope.branch,
      attempts,
      settings,
      verifiedBy: orchestratorRuns ? "orchestrator" : "agent",
      agentSummary: completion?.testResults || completion?.implementationSummary,
      reportFile,
    })}\n`
  );
  recordIntegration(run, attempts, orchestratorRuns ? "orchestrator" : "agent", reportFile);
  log(`Integration report: ${reportFile}`);
  // The agent's own report has no test titles or timings to keep; only runs the orchestrator made are recorded.
  if (orchestratorRuns && execution && attempts.length > 0) await finishExecution(run, execution, attempts.at(-1)!.passed);
  if (orchestratorRuns && attempts.length > 0) {
    await recordTestRun(run, { stage: "integration", attempt: attempts.at(-1)!, attempts: attempts.length, report: path.relative(config.paths.workspaceRoot, reportFile), startedAt: attempts[0].startedAt });
  }

  const last = attempts.at(-1);
  const passed = last?.passed ?? true;
  if (commentsEnabled(workflow)) {
    const body = `${config.product.name} finished integration testing: ${passed ? "passed" : "failed"}.\n${integrationSummaryLine(last)}`;
    for (const story of stories) await run.tracker.addComment(subtaskFor(state, story.key, phase) ?? story.key, body);
  }
  if (!passed) {
    const message = `Integration tests still fail after ${attempts.length} ${attempts.length === 1 ? "run" : "runs"}. See ${reportFile}.`;
    if (settings.onFailure === "stop") throw new Error(`${message} Fix them and re-run the same command, or set integration_testing.on_failure: continue.`);
    log(`${message} Continuing, because integration_testing.on_failure is continue.`);
  }
  log(`Finished ${phase}.`);
}

function recordIntegration(run: RunContext, attempts: IntegrationAttempt[], verifiedBy: "orchestrator" | "agent", report?: string) {
  const last = attempts.at(-1);
  const cases = verifiedBy === "orchestrator" && run.state.testPlan && last ? caseResults(run.state.testPlan, last) : run.state.integration?.cases;
  run.state.integration = {
    passed: last?.passed ?? true,
    attempts: attempts.length,
    verifiedBy,
    suites: (last?.suites ?? []).map(({ name, status, passed, failed, flaky, skipped, reportDir }) => ({ name, status, passed, failed, flaky, skipped, reportDir })),
    report: report ?? run.state.integration?.report,
    ...(cases ? { cases } : {}),
    ...(last?.skipped?.length ? { skippedSuites: last.skipped } : {}),
  };
  if (cases) {
    const summary = summarizeCases(cases);
    run.log(`Test cases: ${summary.passed} passed, ${summary.failed} failed, ${summary.notRun} not run, ${summary.manual} manual (of ${summary.total}).`);
  }
  saveState(run.config.paths.stateDir, run.state);
}

/** Suite results the agent put in its completion report, when it ran the suites itself. */
function attemptFromReport(result: string): IntegrationAttempt {
  const reported = extractCompletion(result)?.integrationResults ?? [];
  const suites = reported.map((item, index) => {
    const failed = Number(item.failed ?? 0);
    // The agent may mark a suite pre-existing only after reproducing the failure on the base branch; see the integration prompt.
    const status: SuiteResult["status"] = /pre-?existing/i.test(item.status ?? "")
      ? "pre-existing"
      : failed > 0 || /fail|error/i.test(item.status ?? "")
        ? "failed"
        : "passed";
    return {
      name: item.suite || `suite-${index + 1}`,
      type: "command" as const,
      command: item.command ?? "",
      cwd: "",
      status,
      exitCode: null,
      durationMs: 0,
      passed: Number(item.passed ?? 0),
      failed,
      flaky: 0,
      skipped: 0,
      failures: [],
      outputTail: "",
    };
  });
  return { attempt: 1, passed: suites.every(suiteAccepted), suites, startedAt: new Date().toISOString() };
}

function emitIntegration(attempt: IntegrationAttempt, number: number, verifiedBy: "orchestrator" | "agent") {
  emitRunEvent({
    type: "integration",
    attempt: number,
    passed: attempt.passed,
    verifiedBy,
    suites: attempt.suites.map((suite) => ({
      name: suite.name,
      status: suite.status,
      passed: suite.passed,
      failed: suite.failed,
      skipped: suite.skipped,
      flaky: suite.flaky,
    })),
  });
}
