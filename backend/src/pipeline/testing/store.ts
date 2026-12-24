import fs from "node:fs";
import { triageFailure, triageSummary } from "./triage.js";
import os from "node:os";
import path from "node:path";

import { CaseResult, SuiteResult, TestCase } from "../../types.js";

/**
 * One saved test run of a story: what ran, against what, when, who started it, and every result. Kept as a file per
 * run under <state.dir>/test-results/<KEY>/, so a story's history can be read, listed, and audited without the run.
 */
export interface TestRunRecord {
  id: string;
  /** Bumped when the shape changes, so an old file can still be read. */
  schema: 1;
  storyKeys: string[];
  summary: string;
  applicationId: string;
  branch: string;
  base: string;
  /** Head commit of each repository the run changed, when it could be read. */
  commits: Record<string, string>;
  /** integration: before the pull request, on this machine. deploy: against a deployed environment. */
  stage: "integration" | "deploy";
  environment?: string;
  /** The address the suites tested, when it was a deployed environment. */
  target?: string;
  /** The database the suites used, by name only. */
  testDatabase?: string;
  /** The data this run created in the test database, and what became of it. */
  data?: { executionId: string; total: number; collections: number; outcome: "cleaned" | "kept" | "not_counted" };
  attempt: number;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  verdict: "passed" | "failed" | "error";
  totals: { suites: number; passed: number; failed: number; errored: number; skippedSuites: number; cases: number; casesPassed: number; casesFailed: number; casesNotRun: number; casesManual: number };
  suites: Array<{
    name: string;
    type: string;
    command: string;
    status: SuiteResult["status"];
    passed: number;
    failed: number;
    flaky: number;
    skipped: number;
    durationMs: number;
    tests: Array<{ title: string; status: "passed" | "failed" }>;
    failures: Array<{ title: string; message: string }>;
  }>;
  skippedSuites: string[];
  /** The designed test cases with their result, when the story had a test plan. */
  cases: Array<{ id: string; criterion: string; title: string; kind: string; level: string; result: CaseResult; testKey?: string }>;
  report?: string;
  audit: {
    /** intake: moved to the trigger status. console and cli: started by a person. */
    source: string;
    runKey: string;
    account?: string;
    engine?: string;
    host: string;
    osUser: string;
    product: string;
  };
}

const safe = (text: string) => text.replace(/[^A-Za-z0-9._+-]+/g, "-");

export function testResultsDir(stateDir: string, key: string) {
  return path.join(stateDir, "test-results", safe(key));
}

export function newTestRunId(now = new Date()) {
  return `${now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z")}-${Math.random().toString(36).slice(2, 6)}`;
}

export function saveTestRun(stateDir: string, record: TestRunRecord) {
  const dir = testResultsDir(stateDir, record.storyKeys[0]);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${record.id}.json`);
  fs.writeFileSync(file, JSON.stringify(record, null, 2));
  return file;
}

/** A story's saved runs, newest first. A file that cannot be read is skipped. */
export function listTestRuns(stateDir: string, key: string): TestRunRecord[] {
  const dir = testResultsDir(stateDir, key);
  if (!fs.existsSync(dir)) return [];
  const runs: TestRunRecord[] = [];
  for (const name of fs.readdirSync(dir).filter((item) => item.endsWith(".json"))) {
    try {
      runs.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as TestRunRecord);
    } catch {
      // A half-written file is not a record.
    }
  }
  return runs.sort((left, right) => right.startedAt.localeCompare(left.startedAt));
}

export function loadTestRun(stateDir: string, key: string, id: string): TestRunRecord | null {
  if (!/^[A-Za-z0-9._+-]+$/.test(id)) return null;
  const file = path.join(testResultsDir(stateDir, key), `${id}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as TestRunRecord;
  } catch {
    return null;
  }
}

/** Every story that has saved runs, with its latest, for a list of stories. */
export function latestTestRuns(stateDir: string, limit = 100): Array<{ key: string; latest: TestRunRecord; runs: number }> {
  const root = path.join(stateDir, "test-results");
  if (!fs.existsSync(root)) return [];
  const rows: Array<{ key: string; latest: TestRunRecord; runs: number }> = [];
  for (const entry of fs.readdirSync(root)) {
    const runs = listTestRuns(stateDir, entry);
    if (runs.length > 0) rows.push({ key: runs[0].storyKeys.join("+"), latest: runs[0], runs: runs.length });
  }
  return rows.sort((left, right) => right.latest.startedAt.localeCompare(left.latest.startedAt)).slice(0, limit);
}

export interface RecordInput {
  storyKeys: string[];
  summary: string;
  applicationId: string;
  branch: string;
  base: string;
  commits: Record<string, string>;
  stage: TestRunRecord["stage"];
  environment?: string;
  target?: string;
  testDatabase?: string;
  data?: TestRunRecord["data"];
  attempt: number;
  startedAt: string;
  suites: SuiteResult[];
  skippedSuites?: string[];
  plan?: Array<Pick<TestCase, "id" | "criterion" | "title" | "kind" | "automation" | "testKey">>;
  caseResults?: Record<string, CaseResult>;
  report?: string;
  source?: string;
  runKey: string;
  account?: string;
  engine?: string;
  product: string;
  now?: Date;
}

/** Builds the record. Pure, so the shape can be tested without a run. */
export function buildTestRun(input: RecordInput): TestRunRecord {
  const now = input.now ?? new Date();
  const finishedAt = now.toISOString();
  const suites = input.suites.map((suite) => ({
    name: suite.name,
    type: suite.type,
    command: suite.command,
    status: suite.status,
    passed: suite.passed,
    failed: suite.failed,
    flaky: suite.flaky,
    skipped: suite.skipped,
    durationMs: suite.durationMs,
    tests: [
      ...(suite.passedTitles ?? []).map((title) => ({ title, status: "passed" as const })),
      ...(suite.failedTitles ?? []).map((title) => ({ title, status: "failed" as const })),
    ].slice(0, 2000),
    failures: suite.failures.slice(0, 50).map((failure) => ({ title: failure.title, message: failure.message.slice(0, 2000) })),
  }));
  const cases = (input.plan ?? []).map((item) => ({ id: item.id, criterion: item.criterion, title: item.title, kind: item.kind, level: item.automation, result: input.caseResults?.[item.id] ?? ("not_run" as CaseResult), ...(item.testKey ? { testKey: item.testKey } : {}) }));
  const count = (result: CaseResult) => cases.filter((item) => item.result === result).length;
  const errored = suites.filter((suite) => suite.status === "error").length;
  const failed = suites.filter((suite) => suite.status === "failed").length;
  return {
    id: newTestRunId(now),
    schema: 1,
    storyKeys: input.storyKeys,
    summary: input.summary,
    applicationId: input.applicationId,
    branch: input.branch,
    base: input.base,
    commits: input.commits,
    stage: input.stage,
    ...(input.environment ? { environment: input.environment } : {}),
    ...(input.target ? { target: input.target } : {}),
    ...(input.testDatabase ? { testDatabase: input.testDatabase } : {}),
    ...(input.data ? { data: input.data } : {}),
    attempt: input.attempt,
    startedAt: input.startedAt,
    finishedAt,
    durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(input.startedAt)),
    verdict: failed > 0 ? "failed" : errored > 0 ? "error" : "passed",
    totals: {
      suites: suites.length,
      passed: suites.reduce((sum, suite) => sum + suite.passed, 0),
      failed: suites.reduce((sum, suite) => sum + suite.failed, 0),
      errored,
      skippedSuites: input.skippedSuites?.length ?? 0,
      cases: cases.length,
      casesPassed: count("passed"),
      casesFailed: count("failed"),
      casesNotRun: count("not_run"),
      casesManual: count("manual"),
    },
    suites,
    skippedSuites: input.skippedSuites ?? [],
    cases,
    ...(input.report ? { report: input.report } : {}),
    audit: { source: input.source ?? "cli", runKey: input.runKey, account: input.account, engine: input.engine, host: os.hostname(), osUser: os.userInfo().username, product: input.product },
  };
}

/** The result as plain text for a tracker comment: the verdict, the totals, and each failing case or test. */
const CAUSE_LABEL = { product: "product issue", test: "test issue", environment: "environment", account: "account", data: "test data", unknown: "unclear" } as const;

export function testRunComment(record: TestRunRecord, consoleUrl?: string): string {
  const where = record.stage === "deploy" ? `on ${record.environment ?? "the deployed environment"}${record.target ? ` (${record.target})` : ""}` : "before the pull request";
  const t = record.totals;
  const lines = [
    `Test run ${record.verdict.toUpperCase()} ${where}, ${record.finishedAt.replace("T", " ").replace(/\.\d+Z$/, " UTC")} (branch ${record.branch}, attempt ${record.attempt}).`,
    `Tests: ${t.passed} passed, ${t.failed} failed${t.errored ? `, ${t.errored} suite${t.errored === 1 ? "" : "s"} could not run` : ""}. ${record.suites.map((suite) => `${suite.name} ${suite.status}`).join(", ")}.${record.skippedSuites.length ? ` Left out (no change matched): ${record.skippedSuites.join(", ")}.` : ""}`,
  ];
  if (record.data && record.data.outcome !== "not_counted") {
    lines.push(record.data.total === 0 ? `Test data: none was created (execution ${record.data.executionId}).` : `Test data: ${record.data.total} synthetic record${record.data.total === 1 ? "" : "s"} in ${record.data.collections} collection${record.data.collections === 1 ? "" : "s"} (execution ${record.data.executionId}), ${record.data.outcome === "cleaned" ? "removed after the run" : `kept for investigation. Remove with: npm run test-db -- cleanup ${record.data.executionId}`}.`);
  }
  if (record.cases.length > 0) {
    lines.push(`Cases: ${t.casesPassed} passed, ${t.casesFailed} failed, ${t.casesNotRun} not run${t.casesManual ? `, ${t.casesManual} manual` : ""} of ${t.cases}.`);
    for (const item of record.cases.filter((entry) => entry.result === "failed")) lines.push(`  FAILED ${item.id}: ${item.title}`);
    for (const item of record.cases.filter((entry) => entry.result === "not_run").slice(0, 8)) lines.push(`  not run ${item.id}: ${item.title}`);
    // The rest too, so the list in Jira is the whole plan with a result beside each case.
    for (const item of record.cases.filter((entry) => entry.result === "passed").slice(0, 40)) lines.push(`  passed ${item.id}: ${item.title}`);
    for (const item of record.cases.filter((entry) => entry.result === "manual").slice(0, 20)) lines.push(`  manual ${item.id}: ${item.title}`);
  }
  const failing = record.suites.filter((entry) => entry.status !== "passed" && entry.status !== "pre-existing");
  const causes = triageSummary(failing.flatMap((suite) => suite.failures.map((failure) => ({ triage: triageFailure(failure.message) }))));
  if (causes.length > 0) lines.push(`Likely causes (guessed from the error text): ${causes.map((cause) => `${cause.count} ${CAUSE_LABEL[cause.kind]}`).join(", ")}.`);
  for (const suite of failing) {
    for (const failure of suite.failures.slice(0, 5)) {
      const guess = triageFailure(failure.message);
      lines.push(`  ${suite.name}: ${failure.title}${failure.message ? ` — ${failure.message.split("\n")[0].slice(0, 160)}` : ""} [${guess.confidence === "likely" ? "" : "maybe "}${CAUSE_LABEL[guess.kind]}]`);
    }
  }
  if (consoleUrl) lines.push(`Details: ${consoleUrl}`);
  return lines.join("\n");
}
