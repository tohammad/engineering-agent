import { Repository } from "./application.js";

/** A process the suites need, such as a dev server, started before the suites and stopped after. */
export interface IntegrationService {
  name: string;
  /** Repository to run in. Empty runs in the workspace root. */
  repository?: string;
  /** Folder inside the repository. */
  dir?: string;
  command: string;
  /** The service is ready once this URL answers with a status below 500. */
  readyUrl?: string;
  /** Or once its output matches this regular expression. */
  readyPattern?: string;
  timeoutSeconds: number;
  env: Record<string, string>;
}

export type TestCaseKind = "positive" | "negative" | "edge" | "permission";

export type TestAutomation = "unit" | "integration" | "e2e" | "manual";

export interface TestCase {
  /** KEY-TC<n>. Assigned by the orchestrator, never by the agent, and written into the automated test's title. */
  id: string;
  /** KEY#n, the acceptance criterion this case checks. */
  criterion: string;
  title: string;
  kind: TestCaseKind;
  priority: "high" | "medium" | "low";
  automation: TestAutomation;
  /** Why a case is manual. */
  manualReason?: string;
  preconditions: string[];
  steps: Array<{ action: string; expected: string }>;
  /** What data the case needs: fixtures and factories to reuse, and what has to be created. Synthetic only. */
  data: { summary: string; reuses: string[]; creates: string[] };
  /** The test data scenario the case needs: an id from the application's catalogue, or new:<name>. */
  scenario?: string;
  /** The Jira test issue, once published. */
  testKey?: string;
}

export interface TestPlan {
  storyKeys: string[];
  summary: string;
  cases: TestCase[];
  /** Existing tests the change could break, from reading the code. Run by the suites that cover them. */
  regression: Array<{ path: string; reason: string }>;
  /** What the plan does not cover, computed from the cases: a criterion with no negative case, and so on. */
  gaps: string[];
  generatedAt: string;
}

export type IntegrationSuiteType = "playwright" | "command";

/** How to pick the tests of a suite that a change could affect. */
export interface RelatedTests {
  /**
   * files: the command itself finds related tests (Jest's --findRelatedTests), given the changed source files as {files}.
   * tests: the orchestrator picks the test files that mention a changed module or were changed themselves, and gives
   * them as {tests}, for runners such as Mocha that cannot do this on their own.
   */
  mode: "files" | "tests";
  /** The command with {files} or {tests} in it. */
  command: string;
  /** Globs, relative to the suite's folder, of the files that count as source. Empty: any script file that is not a test. */
  sources: string[];
  /** Globs, relative to the suite's folder, of the test files (mode tests). */
  tests: string[];
  /** A change to any of these globs runs the whole suite, such as package.json or shared test helpers. */
  fullWhen: string[];
}

/** How much a suite covers, and so how often it runs: smoke is minutes and always, sanity is the area of the change, regression is everything. */
export type TestTier = "smoke" | "sanity" | "regression";

export const testTiers: TestTier[] = ["smoke", "sanity", "regression"];

export interface IntegrationSuite {
  name: string;
  /** The tier this suite belongs to. A suite without one counts as regression when a run names tiers. */
  tier?: TestTier;
  /** Titles (text, or /regex/) of tests that already fail on the base branch. They are reported and do not fail the suite. */
  knownFailures?: string[];
  /** playwright adds JSON and HTML reporters and reads the results. command trusts the exit code. */
  type: IntegrationSuiteType;
  repository?: string;
  dir?: string;
  command: string;
  /** Commands run once before the suite, such as npx playwright install chromium. */
  setup: string[];
  /** Passed as BASE_URL and PLAYWRIGHT_BASE_URL. */
  baseUrl?: string;
  env: Record<string, string>;
  timeoutMinutes: number;
  /**
   * Run this suite only when a changed file in its repository matches one of these globs, such as ui/** or
   * node/api/**. Empty means always. This is how a UI change skips the API suites and the reverse.
   */
  when?: string[];
  /**
   * Names of the services this suite needs. When any suite lists services, only the services that a suite
   * which will run lists are started, so a change that needs no running application does not start one.
   */
  services?: string[];
  /**
   * Run only the tests that relate to the change instead of the whole suite (see testing/related.ts). Without it,
   * or when the change is not known, `command` runs in full.
   */
  related?: RelatedTests;
  /** Runs only when a run asks for it with --with-suite=<name>, such as a slow browser suite. */
  optional?: boolean;
  /** Commands run after the suite, pass or fail, such as removing the data it created. */
  teardown?: string[];
  /**
   * Refuses to run unless this environment variable matches the pattern, so a suite that writes data cannot be
   * pointed at a real database by a stray variable.
   */
  guard?: { env: string; pattern: string };
}

/** One command of the test data setup, run in a repository (and a folder in it). */
export interface TestDataStep {
  command: string;
  repository?: string;
  dir?: string;
}

/**
 * Test data that lives beside the real data in the same database, in collections whose names start with a prefix. The
 * application reads the prefix from an environment variable and must use it for every collection. Nothing is seeded
 * until `verify` shows that it does.
 */
export interface TestDataSettings {
  /** The variable the application reads, such as TEST_COLLECTION_PREFIX. */
  prefixEnv: string;
  /** For example zz_test_. Must contain "test" and end in an underscore. */
  prefix: string;
  /** Must all succeed before seeding. Shows the application really prefixes its collections, so seeding cannot reach real data. */
  verify: TestDataStep[];
  /** Load the data set. Run before the suites, after a reset. */
  seed: TestDataStep[];
  /** Remove the prefixed collections. Run before each seed and after the last suite, pass or fail. */
  reset: TestDataStep[];
}

export interface IntegrationSettings {
  /** Test data in prefixed collections. Absent when the application has none. */
  testData?: TestDataSettings;
  /** Ask the agent to add or update tests for the acceptance criteria before the suites run. */
  writeTests: boolean;
  /** Times the agent is asked to fix failures before the stage gives up. */
  maxFixAttempts: number;
  /** stop fails the run when tests still fail; continue records the failure and moves on. */
  onFailure: "stop" | "continue";
  services: IntegrationService[];
  suites: IntegrationSuite[];
}

/** Where the designed test cases and their results are kept, besides this tool's own files. */
export interface TestManagementSettings {
  provider: "xray";
  /** The Xray Cloud API root for your region, such as https://xray.cloud.getxray.app. */
  baseUrl: string;
  /** Environment variable names. The values stay in backend/.env. */
  clientIdEnv: string;
  clientSecretEnv: string;
  /** Jira project key the Test issues are created in. Default: the story's project. */
  project?: string;
  /** The Jira link type that joins a Test to the story it tests, by name. */
  linkType: string;
  /** Create a Test issue for each designed case and link it to its story. */
  publish: boolean;
  /** Send each case's result to a Test Execution when the run finishes. */
  pushResults: boolean;
}

export interface SuiteFailure {
  title: string;
  message: string;
}

export interface SuiteResult {
  name: string;
  type: IntegrationSuiteType;
  command: string;
  cwd: string;
  /**
   * error means the suite could not run, for example a service never became ready.
   * pre-existing means it fails the same way on the base branch without this change, as the agent verified and reported.
   */
  status: "passed" | "failed" | "error" | "pre-existing";
  exitCode: number | null;
  durationMs: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  failures: SuiteFailure[];
  outputTail: string;
  reportDir?: string;
  /** Titles of the tests that passed and failed, so a test case can be matched by the id in its title. */
  passedTitles?: string[];
  failedTitles?: string[];
  /** Failures that match the suite's knownFailures. They did not fail the suite. */
  knownFailed?: string[];
}

/** What happened to one designed test case in the suites the orchestrator ran. */
export type CaseResult = "passed" | "failed" | "not_run" | "manual";

export interface IntegrationAttempt {
  attempt: number;
  passed: boolean;
  suites: SuiteResult[];
  startedAt: string;
  /** Suites left out because no changed file matched their `when`. */
  skipped?: string[];
}

export interface IntegrationState {
  passed: boolean;
  /** Suite runs, including the first. */
  attempts: number;
  /** Where the suites ran: orchestrator ran them, or the agent ran them and reported. */
  verifiedBy: "orchestrator" | "agent";
  suites: Array<Pick<SuiteResult, "name" | "status" | "passed" | "failed" | "flaky" | "skipped" | "reportDir">>;
  report?: string;
  /** The result of each designed test case, found by its id in the titles of the tests the orchestrator ran. */
  cases?: Record<string, CaseResult>;
  /** Suites left out because no changed file matched their `when`. */
  skippedSuites?: string[];
}
