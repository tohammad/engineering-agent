import path from "node:path";

import { describeBases } from "../../platform/workspace/bases.js";
import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { announceTestRun } from "../testing/announce.js";
import { buildTestRun, saveTestRun, TestRunRecord } from "../testing/store.js";
import { caseResults } from "../testing/results.js";
import { IntegrationAttempt } from "../../types.js";
import { git } from "../../platform/workspace/git.js";

import { changedRepositories } from "./pull-request.js";

/** The head commit of each repository the run changed, so a result can be tied to the code that produced it. */
async function commitsOf(run: RunContext) {
  const commits: Record<string, string> = {};
  for (const name of changedRepositories(run)) {
    const repo = run.app.repositories.find((item) => item.name === name);
    if (!repo) continue;
    const head = await git(path.resolve(run.config.paths.workspaceRoot, repo.path), ["rev-parse", "HEAD"]);
    if (head.code === 0 && head.stdout) commits[name] = head.stdout;
  }
  return commits;
}

/** The database name a suite was told to use, if any. Only the name is kept. */
function databaseName(run: RunContext, suiteNames: string[]) {
  for (const suite of run.app.integration.suites.filter((item) => suiteNames.includes(item.name))) {
    for (const [variable, kind] of Object.entries(run.app.policy?.testing.database?.env ?? {})) {
      if (kind === "name" && suite.env[variable]) return suite.env[variable];
    }
  }
  return undefined;
}

/**
 * Saves a finished test run under the story with its audit fields, tells the story how it went (a comment and the
 * result field), and remembers the run id. A failure to save or to tell Jira is logged and never stops the run.
 */
export async function recordTestRun(run: RunContext, input: { stage: "integration" | "deploy"; attempt: IntegrationAttempt; attempts: number; environment?: string; target?: string; report?: string; startedAt: string }) {
  const { state, stories, config, deps, log } = run;
  try {
    const caseMap = state.testPlan ? caseResults(state.testPlan, input.attempt) : undefined;
    const record: TestRunRecord = buildTestRun({
      storyKeys: stories.map((story) => story.key),
      summary: state.summary ?? stories.map((story) => story.summary).join(" | "),
      applicationId: run.app.id,
      branch: run.scope.branch,
      base: describeBases(run.app),
      commits: await commitsOf(run),
      stage: input.stage,
      environment: input.environment,
      target: input.target,
      testDatabase: databaseName(run, input.attempt.suites.map((suite) => suite.name)),
      ...(input.stage === "integration" && state.qaExecution ? { data: { executionId: state.qaExecution.id, total: state.qaExecution.total, collections: Object.keys(state.qaExecution.created).length, outcome: state.qaExecution.outcome } } : {}),
      attempt: input.attempts,
      startedAt: input.startedAt,
      suites: input.attempt.suites,
      skippedSuites: input.attempt.skipped,
      plan: state.testPlan?.cases,
      caseResults: caseMap,
      report: input.report,
      source: state.launch?.source,
      runKey: state.storyKey,
      account: deps.agent.account?.id,
      engine: deps.agent.engine,
      product: config.product.name,
    });
    const file = saveTestRun(config.paths.stateDir, record);
    state.testRuns = [...(state.testRuns ?? []), record.id];
    saveState(config.paths.stateDir, state);
    log(`Test results saved: ${path.relative(config.paths.workspaceRoot, file)} (${record.verdict}).`);

    // Test results are what the story's readers asked to see, so they are posted whenever tracker updates are on, not only when the per-stage comments are.
    if (run.workflow.tracker_updates) {
      await announceTestRun(record, { tracker: deps.tracker, stories, fieldName: config.intake.fields.tests, consoleUrl: process.env.CONSOLE_URL, link: `?run=${encodeURIComponent(state.storyKey)}`, log });
    }
    return record;
  } catch (error) {
    log(`Could not save the test results: ${error instanceof Error ? error.message : String(error)}`);
    return undefined;
  }
}
