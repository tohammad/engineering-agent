import fs from "node:fs";
import { describeBases } from "../../platform/workspace/bases.js";
import path from "node:path";

import { releaseReportFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { CaseResult, RunState } from "../../types.js";
import { saveState } from "../core/state.js";
import { criteriaOf } from "../evidence/criteria.js";
import { buildEvidenceGraph, requiredDimensions } from "../evidence/graph.js";
import { evidenceComment, ReleaseReportInput, releaseReportMarkdown, snapshotOf } from "../evidence/report.js";
import { assessRisk } from "../evidence/risk.js";

import { repositoryName } from "./pull-request.js";

/**
 * A case's result from the suites that ran before the pull request and the ones that ran on the deployed branch. A
 * failure in either is a failure; a pass in either counts; otherwise it did not run.
 */
export function combinedCaseResults(state: Pick<RunState, "integration" | "deployTests">): Record<string, CaseResult> | undefined {
  const local = state.integration?.verifiedBy === "orchestrator" ? state.integration.cases : undefined;
  const deployed = state.deployTests?.cases;
  if (!local && !deployed) return undefined;
  const combined: Record<string, CaseResult> = {};
  for (const id of new Set([...Object.keys(local ?? {}), ...Object.keys(deployed ?? {})])) {
    const results = [local?.[id], deployed?.[id]].filter(Boolean) as CaseResult[];
    combined[id] = results.includes("failed") ? "failed" : results.includes("passed") ? "passed" : results.includes("manual") ? "manual" : "not_run";
  }
  return combined;
}

/** The number at the end of a pull request URL, on any of the four hosts. */
export function pullRequestId(url: string) {
  return url.match(/(?:pull-requests|pull|merge_requests|pullRequests)\/(\d+)/)?.[1] ?? url.match(/\/(\d+)\/?$/)?.[1];
}

/**
 * The files the pull requests changed, as the source control host reports them. This is what lets the graph tell
 * "the agent says it changed this file" from "the file is in the pull request". Undefined when the host cannot say.
 */
export async function changedFilesOf(run: RunContext): Promise<string[] | undefined> {
  const { scm, state, app, log } = run;
  if (!scm.pullRequestDetails) return undefined;
  const files: string[] = [];
  let read = 0;
  for (const pr of state.pullRequests.filter((item) => item.url)) {
    const id = pullRequestId(pr.url!);
    if (!id) continue;
    try {
      const details = await scm.pullRequestDetails(repositoryName(pr.repository, app), id);
      files.push(...details.files.map((file) => file.path));
      read += 1;
    } catch (error) {
      log(`Evidence: could not read the files of ${pr.url}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return read > 0 ? files : undefined;
}

/** Builds the evidence graph, the risk, and the release report from the run's state. Saves the snapshot and the report file. */
export async function buildReleaseReport(run: RunContext): Promise<ReleaseReportInput & { markdown: string; file: string }> {
  const { app, state, stories, config, delivery } = run;
  const changed = await changedFilesOf(run);
  const environment = delivery.deployEnv || undefined;
  const required = requiredDimensions(app.evidence?.require, Boolean(environment) || (state.deployments?.length ?? 0) > 0);
  const graph = buildEvidenceGraph({
    criteria: criteriaOf(stories),
    claims: state.coverage ?? [],
    changedFiles: changed,
    integration: state.integration,
    testPlan: state.testPlan,
    caseResults: combinedCaseResults(state),
    review: state.review,
    deployments: state.deployments,
    environment,
    required,
  });
  const files = changed ?? [];
  const risk = assessRisk({
    files,
    review: state.review,
    integration: state.integration,
    deployments: state.deployments,
    buildFailures: state.buildFailures,
    environment: environment ?? state.deployments?.at(-1)?.environment,
    remainingRisks: state.agentRisks,
  });
  const input: ReleaseReportInput = {
    productName: config.product.name,
    application: app.name,
    stories: stories.map((story) => ({ key: story.key, summary: story.summary, url: story.local ? undefined : run.deps.tracker.browseUrl(story.key) })),
    branch: run.scope.branch,
    base: describeBases(app),
    pullRequests: state.pullRequests,
    merges: state.merges,
    deployments: state.deployments,
    review: state.review,
    buildFailures: state.buildFailures,
    graph,
    required,
    risk,
    changes: state.changes ?? [],
    implementationSummary: state.agentSummary,
    files,
    testPlan: state.testPlan,
    caseResults: combinedCaseResults(state),
    executionKey: state.testManagement?.executionKey,
    deployTests: state.deployTests ? { environment: state.deployTests.environment, passed: state.deployTests.passed, attempts: state.deployTests.attempts, suites: state.deployTests.suites } : undefined,
    generatedAt: new Date().toISOString(),
  };
  const markdown = releaseReportMarkdown(input);
  const file = releaseReportFile(config.paths, stories.length === 1 ? stories[0].key : run.scope.branch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, markdown);
  state.evidence = snapshotOf(input, path.relative(config.paths.workspaceRoot, file));
  saveState(config.paths.stateDir, state);
  return { ...input, markdown, file };
}

export { evidenceComment };
