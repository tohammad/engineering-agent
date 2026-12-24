import { CaseResult, CriterionClaim, DeploymentRecord, IntegrationState, ReviewState, TestPlan } from "../../types.js";

import { Criterion } from "./criteria.js";

/**
 * The requirement-to-evidence graph. For each acceptance criterion it says what is proven and who proved it.
 *
 * evidenced: the orchestrator saw it itself (the pull request's file list, the suites it ran, a reviewer's verdict
 *            in a separate session, a Jenkins build result, a health check).
 * claimed:   an agent said so and nothing independent confirms it.
 * failed:    the evidence contradicts it.
 * missing:   nothing links the criterion to this check.
 *
 * Only a criterion whose required checks are all evidenced is verified. An agent's claim never counts, and a green
 * build alone does not prove a user-facing requirement works.
 */
export type EvidenceLevel = "evidenced" | "claimed" | "failed" | "missing";
export type Dimension = "implemented" | "tested" | "reviewed" | "deployed";
export const dimensions: Dimension[] = ["implemented", "tested", "reviewed", "deployed"];
export type CriterionStatus = "verified" | "failing" | "partial" | "unproven";

export interface Check {
  level: EvidenceLevel;
  /** Where the evidence or the claim came from, such as pr:src/a.ts, jenkins:#42, or review:claude. */
  sources: string[];
  detail?: string;
}

export interface CriterionEvidence {
  id: string;
  story: string;
  text: string;
  checks: Record<Dimension, Check>;
  status: CriterionStatus;
}

export interface EvidenceInput {
  criteria: Criterion[];
  claims: CriterionClaim[];
  /** Files the pull requests changed, read from the source control host. Undefined when they could not be read. */
  changedFiles?: string[];
  integration?: IntegrationState;
  /** The designed test cases. With a plan, "tested" is decided by the cases that passed in suites the orchestrator ran. */
  testPlan?: TestPlan;
  caseResults?: Record<string, CaseResult>;
  review?: ReviewState;
  deployments?: DeploymentRecord[];
  /** The environment this run deploys to. Without it any environment counts. */
  environment?: string;
  /** What a criterion needs before it is verified. */
  required: Dimension[];
}

export function buildEvidenceGraph(input: EvidenceInput): CriterionEvidence[] {
  return input.criteria.map((criterion) => {
    const claim = input.claims.find((item) => item.id === criterion.id);
    const checks: Record<Dimension, Check> = {
      implemented: implemented(claim, input.changedFiles),
      tested: tested(claim, input, criterion),
      reviewed: reviewed(criterion, input.review),
      deployed: deployed(input.deployments ?? [], input.environment),
    };
    return { id: criterion.id, story: criterion.story, text: criterion.text, checks, status: statusOf(checks, input.required) };
  });
}

function normalize(file: string) {
  return file.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
}

/** A path in a claim matches a pull request path when one is the end of the other, so a claim may leave out the repository folder. */
function sameFile(claimed: string, changed: string) {
  const left = normalize(claimed);
  const right = normalize(changed);
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

/** A test claim such as src/a.test.ts::renders the title names its file before the separator. */
function testFile(entry: string) {
  return entry.split(/::|#|\s+›\s+/)[0].trim();
}

function implemented(claim: CriterionClaim | undefined, changedFiles: string[] | undefined): Check {
  if (!claim || claim.files.length === 0) return { level: "missing", sources: [], detail: "The agent mapped no code to this criterion." };
  const sources = claim.files.map((file) => `claim:${file}`);
  if (!changedFiles) return { level: "claimed", sources, detail: "The pull request's files could not be read, so the mapping is not confirmed." };
  const found = claim.files.filter((file) => changedFiles.some((changed) => sameFile(file, changed)));
  if (found.length === 0) return { level: "failed", sources, detail: "None of the files the agent named is in the pull request." };
  return {
    level: "evidenced",
    sources: found.map((file) => `pr:${file}`),
    detail: found.length < claim.files.length ? `${claim.files.length - found.length} named file${claim.files.length - found.length === 1 ? " is" : "s are"} not in the pull request.` : undefined,
  };
}

/**
 * With a test plan, a criterion is tested when its automated cases passed in suites the orchestrator ran, found by
 * the case id in the test's title, including a positive case and a negative, edge, or permission case. A manual case
 * is never counted as run.
 */
function testedByCases(criterion: Criterion, plan: TestPlan, results: Record<string, CaseResult> | undefined): Check {
  const own = plan.cases.filter((item) => item.criterion === criterion.id);
  if (own.length === 0) return { level: "missing", sources: [], detail: "The test plan has no case for this criterion." };
  const sources = own.map((item) => `case:${item.id}`);
  const result = (id: string): CaseResult => results?.[id] ?? "not_run";
  const failed = own.filter((item) => result(item.id) === "failed");
  if (failed.length > 0) return { level: "failed", sources, detail: `Failed: ${failed.map((item) => item.id).join(", ")}.` };
  const passed = own.filter((item) => result(item.id) === "passed");
  const hasPositive = passed.some((item) => item.kind === "positive");
  const hasOther = passed.some((item) => item.kind !== "positive");
  if (hasPositive && hasOther) {
    const waiting = own.filter((item) => item.automation !== "manual" && result(item.id) !== "passed");
    return { level: "evidenced", sources: passed.map((item) => `case:${item.id}`), detail: waiting.length ? `${waiting.length} other case${waiting.length === 1 ? "" : "s"} did not run.` : undefined };
  }
  const missing = [!hasPositive ? "a positive case" : "", !hasOther ? "a negative, edge, or permission case" : ""].filter(Boolean).join(" and ");
  return { level: "missing", sources, detail: `${passed.length} of ${own.length} designed cases passed. Still needed: ${missing} that ran and passed.${own.some((item) => item.automation === "manual") ? " Manual cases are not counted until someone records a result." : ""}` };
}

function tested(claim: CriterionClaim | undefined, input: EvidenceInput, criterion: Criterion): Check {
  if (input.testPlan && input.testPlan.cases.length > 0) return testedByCases(criterion, input.testPlan, input.caseResults);
  if (!claim || claim.tests.length === 0) return { level: "missing", sources: [], detail: "No test is mapped to this criterion." };
  const sources = claim.tests.map((test) => `claim:${test}`);
  const { integration, changedFiles } = input;
  if (changedFiles) {
    const inPullRequest = claim.tests.filter((test) => changedFiles.some((changed) => sameFile(testFile(test), changed)));
    if (inPullRequest.length === 0) {
      return { level: "claimed", sources, detail: "The tests the agent named are not in the pull request, so they may be existing tests that do not cover this change." };
    }
  }
  if (!integration) return { level: "claimed", sources, detail: "No suite was run by the orchestrator. The agent reports its own unit test run." };
  const suites = integration.suites.map((suite) => `suite:${suite.name}`);
  if (!integration.passed) return { level: "failed", sources: [...sources, ...suites], detail: "An integration suite failed." };
  if (integration.verifiedBy !== "orchestrator") return { level: "claimed", sources: [...sources, ...suites], detail: "The agent ran the suites and reported the result; the orchestrator did not." };
  return { level: "evidenced", sources: [...sources, ...suites], detail: changedFiles ? undefined : "The pull request's files could not be read, so the test file is not confirmed." };
}

function reviewed(criterion: Criterion, review: ReviewState | undefined): Check {
  if (!review || review.rounds.length === 0) return { level: "missing", sources: [], detail: "No review ran." };
  const round = review.rounds.at(-1)!;
  const verdicts = (round.criteria ?? []).filter((item) => item.id === criterion.id);
  const sources = verdicts.map((item) => `review:${item.reviewer ?? "reviewer"}`);
  const notMet = verdicts.find((item) => item.verdict === "not_met");
  if (notMet) return { level: "failed", sources, detail: notMet.reason };
  if (!review.passed) return { level: "missing", sources, detail: "The review has not passed." };
  if (verdicts.length === 0) return { level: "claimed", sources: round.reviewers.map((name) => `review:${name}`), detail: "The review passed but did not say whether this criterion is met." };
  const unclear = verdicts.find((item) => item.verdict === "unclear");
  if (unclear) return { level: "claimed", sources, detail: unclear.reason };
  return { level: "evidenced", sources, detail: verdicts[0].reason };
}

function deployed(deployments: DeploymentRecord[], environment: string | undefined): Check {
  const scoped = deployments.filter((item) => !environment || item.environment === environment);
  if (scoped.length === 0) return { level: "missing", sources: [], detail: "Not deployed." };
  // The newest build of each job counts. An earlier failed build that was fixed is history.
  const latest = new Map<string, DeploymentRecord>();
  for (const item of [...scoped].sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt))) latest.set(`${item.environment}|${item.job}`, item);
  const records = [...latest.values()];
  const sources = records.map((item) => `jenkins:${item.environment}${item.build ? `#${item.build}` : ""}`);
  const failed = records.find((item) => !["SUCCESS", "RUNNING"].includes(item.result));
  if (failed) return { level: "failed", sources, detail: `Build ${failed.build ? `#${failed.build} ` : ""}finished ${failed.result}.` };
  if (records.some((item) => item.result === "RUNNING")) return { level: "missing", sources, detail: "The build is still running." };
  const unhealthy = records.find((item) => item.verification && !item.verification.passed);
  if (unhealthy) {
    const bad = unhealthy.verification!.checks.filter((check) => !check.ok).map((check) => check.name).join(", ");
    return { level: "failed", sources, detail: `The deployment built but failed its health check${bad ? ` (${bad})` : ""}.` };
  }
  const checked = records.every((item) => item.verification?.passed);
  return { level: "evidenced", sources, detail: checked ? "The build succeeded and every health check passed." : "The build succeeded. No health check is configured, so this proves the build, not the behavior." };
}

export function statusOf(checks: Record<Dimension, Check>, required: Dimension[]): CriterionStatus {
  const need = required.map((name) => checks[name]);
  if (need.some((check) => check.level === "failed")) return "failing";
  if (need.length > 0 && need.every((check) => check.level === "evidenced")) return "verified";
  return need.some((check) => check.level === "evidenced") ? "partial" : "unproven";
}

export function summarize(graph: CriterionEvidence[]) {
  const count = (status: CriterionStatus) => graph.filter((item) => item.status === status).length;
  return { total: graph.length, verified: count("verified"), failing: count("failing"), partial: count("partial"), unproven: count("unproven") };
}

/** Required checks for a run: what the application asks for, and a deployment only when the run deploys. */
export function requiredDimensions(configured: Dimension[] | undefined, deploys: boolean): Dimension[] {
  const base = configured ?? ["implemented", "tested", "reviewed", "deployed"];
  return base.filter((name) => name !== "deployed" || deploys);
}
