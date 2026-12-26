import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The nearest folder above this file that has a package.json, so it does not depend on how deep this file sits. */
function findBackendRoot(from: string): string {
  for (let dir = from; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    if (path.dirname(dir) === dir) throw new Error(`Could not find the backend folder above ${from}.`);
  }
}

/** backend/, wherever the process was started from. */
export const backendRoot = findBackendRoot(path.dirname(fileURLToPath(import.meta.url)));

export interface OutputFolders {
  impactAnalysis: string;
  subtasks: string;
  pullRequests: string;
  integrationTests: string;
  /** Files uploaded from the console, one folder per upload. */
  attachments: string;
  /** Stories written by the agent, one folder per story. */
  stories: string;
  /** Release notes and evidence reports, one folder per run. */
  releases: string;
  /** Readiness reports from grooming, one file per story. */
  grooming: string;
  /** Test plans, one folder per story. */
  testPlans: string;
  /** Root cause reports from bug investigations, one file per bug. */
  rootCause: string;
}

export interface AgentPaths {
  backendRoot: string;
  configDir: string;
  promptsDir: string;
  templatesDir: string;
  /** Folder holding the product checkouts and the generated documents. */
  workspaceRoot: string;
  stateDir: string;
  uiDist: string;
  /** Absolute folders for generated documents. */
  outputs: OutputFolders;
}

export function impactAnalysisFile(paths: AgentPaths, key: string) {
  return path.join(paths.outputs.impactAnalysis, `IMPACT_ANALYSIS_${key}.md`);
}

export function subtaskFile(paths: AgentPaths, key: string, suffix = "") {
  return path.join(paths.outputs.subtasks, key, `${key}_SUBTASKS${suffix}.md`);
}

/** Integration report and suite artifacts for one run. */
export function integrationDir(paths: AgentPaths, key: string) {
  return path.join(paths.outputs.integrationTests, key);
}

export function integrationReportFile(paths: AgentPaths, key: string) {
  return path.join(integrationDir(paths, key), `INTEGRATION_TESTS_${path.basename(key)}.md`);
}

export function pullRequestFile(paths: AgentPaths, branch: string, repository: string) {
  return path.join(paths.outputs.pullRequests, branch, repository, `${path.basename(branch)}.md`);
}

export function releaseReportFile(paths: AgentPaths, key: string) {
  return path.join(paths.outputs.releases, key, `RELEASE_${path.basename(key)}.md`);
}

/** One file per finished run, so an earlier receipt of the same story is kept. */
export function receiptFile(paths: AgentPaths, key: string, createdAt: string) {
  return path.join(paths.outputs.releases, key, `RECEIPT_${path.basename(key)}_${createdAt.replace(/[-:]|\.\d+/g, "")}.json`);
}

export function groomingReportFile(paths: AgentPaths, key: string) {
  return path.join(paths.outputs.grooming, `GROOMING_${path.basename(key)}.md`);
}

export function rootCauseFile(paths: AgentPaths, key: string) {
  return path.join(paths.outputs.rootCause, `ROOT_CAUSE_${path.basename(key)}.md`);
}

export function testPlanFile(paths: AgentPaths, key: string, extension = "md") {
  return path.join(paths.outputs.testPlans, key, `TEST_PLAN_${path.basename(key)}.${extension}`);
}
