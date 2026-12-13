import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { loadState } from "../src/pipeline/core/state.js";
import { mergeVerdicts, parseReview, reviewPrompt } from "../src/pipeline/delivery/review.js";
import { claimsFromReport, criteriaOf, extractCriteria, mergeClaims, resolveCriterionId } from "../src/pipeline/evidence/criteria.js";
import { buildEvidenceGraph, requiredDimensions, statusOf } from "../src/pipeline/evidence/graph.js";
import { evidenceComment, releaseReportMarkdown } from "../src/pipeline/evidence/report.js";
import { assessRisk } from "../src/pipeline/evidence/risk.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import type { DeploymentRecord, IntegrationState, ReviewState } from "../src/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const description = `As an admin I want to see roles.

## Acceptance criteria
- The admin role is shown on the profile page
- [ ] A user without the role sees nothing
  extra detail on a second line
2. Numbers work too

## Out of scope
- Editing roles`;

test("acceptance criteria are read from a description, whatever the list style", () => {
  assert.deepEqual(extractCriteria(description), [
    "The admin role is shown on the profile page",
    "A user without the role sees nothing extra detail on a second line",
    "Numbers work too",
  ]);
  assert.deepEqual(extractCriteria("Acceptance Criteria: it exports a CSV"), ["it exports a CSV"]);
  assert.deepEqual(extractCriteria("No criteria here."), []);
  const criteria = criteriaOf([{ key: "ACME-1", description }, { key: "ACME-2", description: "Acceptance criteria\n- one" }]);
  assert.deepEqual(criteria.map((item) => item.id), ["ACME-1#1", "ACME-1#2", "ACME-1#3", "ACME-2#1"]);
});

test("a claim names a criterion by id or by number, and claims about criteria that do not exist are dropped", () => {
  const one = criteriaOf([{ key: "ACME-1", description }]);
  assert.equal(resolveCriterionId("2", one), "ACME-1#2");
  assert.equal(resolveCriterionId("AC2", one), "ACME-1#2");
  assert.equal(resolveCriterionId("acme-1#3", one), "ACME-1#3");
  assert.equal(resolveCriterionId("9", one), undefined);
  const two = criteriaOf([{ key: "ACME-1", description }, { key: "ACME-2", description }]);
  assert.equal(resolveCriterionId("2", two), undefined, "a bare number is ambiguous with two stories");
  const claims = claimsFromReport({ criteriaCoverage: [{ id: "1", files: ["a.ts"], tests: ["a.test.ts"] }, { id: "7", files: ["x.ts"] }, { id: "ACME-1#1", files: ["b.ts"] }] }, one);
  assert.deepEqual(claims, [{ id: "ACME-1#1", files: ["a.ts", "b.ts"], tests: ["a.test.ts"] }]);
  assert.deepEqual(mergeClaims(claims, [{ id: "ACME-1#1", files: ["c.ts"], tests: [] }, { id: "ACME-1#2", files: [], tests: [] }]).map((claim) => [claim.id, claim.files]), [["ACME-1#1", ["a.ts", "b.ts", "c.ts"]], ["ACME-1#2", []]]);
});

const criteria = criteriaOf([{ key: "ACME-1", description: "Acceptance criteria\n- Admin role is shown\n- Others see nothing" }]);
const passedReview = (verdicts: NonNullable<ReviewState["rounds"][number]["criteria"]>, passed = true): ReviewState => ({
  level: "standard",
  passed,
  rounds: [{ round: 1, level: "standard", reviewers: ["claude"], summary: "", findings: [], criteria: verdicts, blocking: passed ? 0 : 1, passed, at: "2026-01-01T00:00:00Z" }],
});
const integration = (passed: boolean, verifiedBy: "orchestrator" | "agent" = "orchestrator"): IntegrationState => ({ passed, attempts: 1, verifiedBy, suites: [{ name: "e2e", status: passed ? "passed" : "failed", passed: 1, failed: passed ? 0 : 1, flaky: 0, skipped: 0 }] });
const build = (result: string, extra: Partial<DeploymentRecord> = {}): DeploymentRecord => ({ environment: "uat", job: "job/x", branch: "b", build: 5, result, startedAt: "2026-01-01T00:00:00Z", ...extra });

test("only checks the orchestrator or a separate reviewer saw count as evidence, and an agent's claim never verifies a criterion", () => {
  const claims = [{ id: "ACME-1#1", files: ["src/role.ts"], tests: ["src/role.test.ts::shows the role"] }];
  const required = requiredDimensions(undefined, true);

  // Everything is only claimed: no pull request files, no suites, no review, no deployment.
  const claimed = buildEvidenceGraph({ criteria, claims, required });
  assert.equal(claimed[0].checks.implemented.level, "claimed");
  assert.equal(claimed[0].checks.tested.level, "claimed");
  assert.equal(claimed[0].checks.reviewed.level, "missing");
  assert.equal(claimed[0].status, "unproven");
  assert.equal(claimed[1].checks.implemented.level, "missing", "the second criterion has no claim at all");

  // Everything confirmed.
  const proven = buildEvidenceGraph({
    criteria,
    claims,
    changedFiles: ["web/src/role.ts", "web/src/role.test.ts"],
    integration: integration(true),
    review: passedReview([{ id: "ACME-1#1", verdict: "met", reason: "Shown in the header.", reviewer: "claude" }]),
    deployments: [build("SUCCESS", { verification: { passed: true, checks: [], at: "" } })],
    environment: "uat",
    required,
  });
  assert.deepEqual(Object.values(proven[0].checks).map((check) => check.level), ["evidenced", "evidenced", "evidenced", "evidenced"]);
  assert.equal(proven[0].status, "verified");
  assert.equal(proven[1].status, "partial", "the second criterion was only deployed: nothing links code or tests to it");
  assert.equal(proven[1].checks.implemented.level, "missing");
});

test("a claim the pull request contradicts fails, and a green build alone verifies nothing", () => {
  const claims = [{ id: "ACME-1#1", files: ["src/ghost.ts"], tests: ["src/ghost.test.ts"] }];
  const [first] = buildEvidenceGraph({ criteria, claims, changedFiles: ["src/other.ts"], required: ["implemented", "tested"] });
  assert.equal(first.checks.implemented.level, "failed");
  assert.equal(first.checks.tested.level, "claimed", "a test that is not in the pull request is not evidence it covers this change");
  assert.equal(first.status, "failing");

  const [onlyBuild] = buildEvidenceGraph({ criteria, claims: [], deployments: [build("SUCCESS")], environment: "uat", required: requiredDimensions(undefined, true) });
  assert.equal(onlyBuild.checks.deployed.level, "evidenced");
  assert.match(onlyBuild.checks.deployed.detail ?? "", /proves the build, not the behavior/);
  assert.equal(onlyBuild.status, "partial");
  assert.notEqual(onlyBuild.status, "verified");
});

test("tests run by the agent, a failing suite, a reviewer's not-met, and a failed health check each hold a criterion back", () => {
  const claims = [{ id: "ACME-1#1", files: ["a.ts"], tests: ["a.test.ts"] }];
  const base = { criteria, claims, changedFiles: ["a.ts", "a.test.ts"], required: ["implemented", "tested", "reviewed", "deployed"] as const };
  assert.equal(buildEvidenceGraph({ ...base, required: [...base.required], integration: integration(true, "agent") })[0].checks.tested.level, "claimed");
  assert.equal(buildEvidenceGraph({ ...base, required: [...base.required], integration: integration(false) })[0].checks.tested.level, "failed");
  const notMet = buildEvidenceGraph({ ...base, required: [...base.required], review: passedReview([{ id: "ACME-1#1", verdict: "not_met", reason: "Nothing renders it." }]) })[0];
  assert.equal(notMet.checks.reviewed.level, "failed");
  assert.equal(notMet.status, "failing");
  const silent = buildEvidenceGraph({ ...base, required: [...base.required], review: passedReview([]) })[0];
  assert.equal(silent.checks.reviewed.level, "claimed", "a review that passed without addressing the criterion is not proof of it");
  const unhealthy = buildEvidenceGraph({ ...base, required: [...base.required], deployments: [build("SUCCESS", { verification: { passed: false, checks: [{ name: "health", url: "u", ok: false, attempts: 3, detail: "503" }], at: "" } })] })[0];
  assert.equal(unhealthy.checks.deployed.level, "failed");
  // A later good build replaces an earlier failed one of the same job.
  const fixed = buildEvidenceGraph({ ...base, required: [...base.required], deployments: [build("FAILURE", { build: 4 }), build("SUCCESS", { startedAt: "2026-01-02T00:00:00Z" })] })[0];
  assert.equal(fixed.checks.deployed.level, "evidenced");
});

test("the required checks follow the run: a deployment only when the run deploys", () => {
  assert.deepEqual(requiredDimensions(undefined, false), ["implemented", "tested", "reviewed"]);
  assert.deepEqual(requiredDimensions(["implemented", "deployed"], false), ["implemented"]);
  const checks = { implemented: { level: "evidenced" as const, sources: [] }, tested: { level: "missing" as const, sources: [] }, reviewed: { level: "missing" as const, sources: [] }, deployed: { level: "missing" as const, sources: [] } };
  assert.equal(statusOf(checks, ["implemented"]), "verified");
  assert.equal(statusOf(checks, ["implemented", "tested"]), "partial");
});

test("the reviewer is asked for a verdict per criterion, and a verdict for a criterion that does not exist is dropped", () => {
  const prompt = reviewPrompt({ app: { name: "Acme", id: "acme", repositories: [] }, stories: [{ key: "ACME-1", summary: "s", description: "Acceptance criteria\n- Admin role is shown" }], level: "standard", branch: "b", base: "main", repositories: [], workspaceRoot: "/w", localWorkspace: false });
  assert.match(prompt, /- ACME-1#1: Admin role is shown/);
  assert.match(prompt, /"criteria": \[\{ "id": "KEY#1"/);
  const reply = '```json\n{"summary":"ok","findings":[],"criteria":[{"id":"ACME-1#1","verdict":"met","reason":"yes"},{"id":"ACME-1#9","verdict":"met","reason":"invented"},{"id":"1","verdict":"maybe","reason":"x"}]}\n```';
  assert.deepEqual(parseReview(reply, criteria)?.criteria, [{ id: "ACME-1#1", verdict: "met", reason: "yes" }]);
  assert.equal(parseReview('```json\n{"summary":"ok","findings":[]}\n```')?.criteria, undefined);
  const merged = mergeVerdicts([[{ id: "a", verdict: "met", reason: "", reviewer: "claude" }], [{ id: "a", verdict: "not_met", reason: "no", reviewer: "cursor" }]]);
  assert.deepEqual(merged.map((item) => [item.verdict, item.reviewer]), [["not_met", "cursor"]]);
});

test("risk comes from facts in the change, and a failed health check recommends a rollback", () => {
  const calm = assessRisk({ files: ["src/a.ts"], review: passedReview([]), integration: integration(true) });
  assert.equal(calm.level, "low");
  const risky = assessRisk({ files: ["db/migrations/001.sql", "src/auth/login.ts", "Jenkinsfile"], review: passedReview([]), integration: integration(true), environment: "prod" });
  assert.equal(risky.level, "high");
  assert.match(risky.reasons.join("\n"), /migration/);
  assert.match(risky.rollback, /migration/);
  const down = assessRisk({ files: ["src/a.ts"], review: passedReview([]), integration: integration(true), deployments: [build("SUCCESS", { verification: { passed: false, checks: [], at: "" } })] });
  assert.match(down.rollback, /Roll back now/);
});

test("the release report separates evidence from claims, and the tracker comment is plain text", () => {
  const claims = [{ id: "ACME-1#1", files: ["a.ts"], tests: ["a.test.ts"] }];
  const graph = buildEvidenceGraph({ criteria, claims, changedFiles: ["a.ts"], required: ["implemented", "tested"] });
  const input = {
    productName: "Engineering Agent",
    application: "Acme",
    stories: [{ key: "ACME-1", summary: "Show roles", url: "https://example.atlassian.net/browse/ACME-1" }],
    branch: "ACME-1",
    base: "main",
    pullRequests: [{ repository: "core", url: "https://bitbucket.org/a/b/pull-requests/1" }],
    deployments: [build("SUCCESS", { url: "https://jenkins/5", commit: "abcdef1234567" })],
    graph,
    required: ["implemented", "tested"] as const,
    risk: assessRisk({ files: ["a.ts"] }),
    changes: ["Roles are shown on the profile page"],
    files: ["a.ts"],
    generatedAt: "2026-01-01T00:00:00Z",
  };
  const markdown = releaseReportMarkdown({ ...input, required: [...input.required] });
  assert.match(markdown, /# Release notes and evidence: ACME-1/);
  assert.match(markdown, /0 of 2 acceptance criteria verified/);
  assert.match(markdown, /\| ACME-1#1 Admin role is shown \| ✅ evidence \| 🟡 claimed \|/);
  assert.match(markdown, /\| uat \| job\/x \| \[#5\]\(https:\/\/jenkins\/5\) \| abcdef1234 \| SUCCESS \| none configured \|/);
  assert.match(markdown, /does not prove a criterion works/);
  const comment = evidenceComment({ ...input, required: [...input.required] });
  assert.doesNotMatch(comment, /\|---/);
  assert.match(comment, /\[not proven\] ACME-1#1 Admin role is shown/);
});

// ---- A run, end to end: claims in the completion report, a pull request, closeout. ----

const developed = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "filesChanged": ["src/role.ts"], "implementationSummary": "Show the admin role", "whatChanged": ["The admin role appears on the profile page"], "remainingRisks": ["Cache may show a stale role"],
  "criteriaCoverage": [{ "id": "ACME-1#1", "files": ["src/role.ts"], "tests": ["src/role.test.ts"] }, { "id": "ACME-1#2", "files": ["src/role.ts"], "tests": [] }],
  "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-1" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nAdmin role is shown." }] }
\`\`\``;

function scm(files: string[], comments: string[]): ScmProvider {
  return {
    id: "bitbucket",
    label: "Bitbucket",
    location: "Bitbucket workspace acme-team",
    requestNoun: "pull request",
    credentialHint: "",
    canOpenPullRequests: () => true,
    newPullRequestUrl: () => "",
    openPullRequest: async (input) => ({ url: `https://bitbucket.org/acme-team/${input.repository}/pull-requests/7`, existing: false }),
    commentOnPullRequest: async (_url, markdown) => void comments.push(markdown),
    pullRequestDetails: async (repository, id) => ({
      id, title: "t", description: "", author: "a", state: "open", source: "ACME-1", destination: "main", url: `https://bitbucket.org/acme-team/${repository}/pull-requests/${id}`,
      files: files.map((path) => ({ path, status: "modified" as const, additions: 1, deletions: 0 })), diff: "", comments: [],
    }),
  } as ScmProvider;
}

test("closeout writes release notes and an evidence report from what the pull request and the run actually show", async () => {
  const { config, cleanup } = workspaceConfig();
  const posted: string[] = [];
  const prComments: string[] = [];
  const target = story("ACME-1", { description: "Add roles.\n\nAcceptance criteria\n- Admin role is shown\n- Others see nothing", subtasks: stageSubtasks() });
  const agent = fakeAgent({
    launch: async () => ({ agentId: "local-1", runId: "r" }),
    followUp: async (agentId) => ({ agentId, runId: "r" }),
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: developed }),
  });
  const withComments = { ...config, workflowConfig: config.workflowConfig };
  try {
    const result = await runOrchestrator(
      parseArgs(["ACME-1", "--skip=impact-analysis,developer-testing", "--approve-all"]),
      deps(withComments, {
        tracker: fakeTracker(target, { addComment: async (_key, text) => void posted.push(text) }),
        agent,
        scmFor: () => scm(["src/role.ts"], prComments),
      })
    );
    const state = loadState(config.paths.stateDir, "ACME-1")!;
    assert.deepEqual(state.coverage?.map((claim) => claim.id), ["ACME-1#1", "ACME-1#2"]);
    assert.deepEqual(state.changes, ["The admin role appears on the profile page"]);
    const evidence = state.evidence!;
    assert.equal(evidence.summary.total, 2);
    assert.equal(evidence.summary.verified, 0, "nothing was reviewed or tested by the orchestrator");
    const [first, second] = evidence.criteria;
    assert.equal(first.checks.implemented.level, "evidenced");
    assert.equal(first.checks.tested.level, "claimed");
    assert.equal(second.checks.tested.level, "missing");
    const file = `${config.paths.workspaceRoot}/${evidence.report}`;
    const markdown = fs.readFileSync(file, "utf8");
    assert.match(markdown, /The admin role appears on the profile page/);
    assert.match(markdown, /Cache may show a stale role/);
    assert.equal(result.state?.completedPhases.at(-1), "tracker_closeout");
  } finally {
    cleanup();
  }
});
