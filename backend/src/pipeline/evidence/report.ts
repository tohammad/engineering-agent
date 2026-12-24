import { BuildDiagnosis, CaseResult, DeploymentRecord, EvidenceSnapshot, MergeRecord, PullRequestRef, ReviewState, TestPlan } from "../../types.js";

import { Check, CriterionEvidence, Dimension, dimensions, EvidenceLevel, summarize } from "./graph.js";
import { RiskAssessment } from "./risk.js";

const mark: Record<EvidenceLevel, string> = { evidenced: "✅", claimed: "🟡", failed: "❌", missing: "⚪" };
const word: Record<EvidenceLevel, string> = { evidenced: "evidence", claimed: "claimed", failed: "failed", missing: "none" };
const statusWord = { verified: "Verified", failing: "Failing", partial: "Partly proven", unproven: "Unproven" } as const;
const columns: Record<Dimension, string> = { implemented: "Implemented", tested: "Tested", reviewed: "Reviewed", deployed: "Deployed" };

export interface ReleaseReportInput {
  productName: string;
  application: string;
  stories: Array<{ key: string; summary: string; url?: string }>;
  branch: string;
  base: string;
  pullRequests: PullRequestRef[];
  merges?: MergeRecord[];
  deployments?: DeploymentRecord[];
  review?: ReviewState;
  buildFailures?: BuildDiagnosis[];
  graph: CriterionEvidence[];
  required: Dimension[];
  risk: RiskAssessment;
  /** What the agent said it changed. Release notes are built from it and are labeled as the agent's account. */
  changes: string[];
  implementationSummary?: string;
  files: string[];
  testPlan?: TestPlan;
  caseResults?: Record<string, CaseResult>;
  /** The test execution the results were sent to, such as PROJ-123. */
  executionKey?: string;
  /** Tests run against the deployed branch. */
  deployTests?: { environment: string; passed: boolean; attempts: number; suites: Array<{ name: string; status: string }> };
  generatedAt: string;
}

/** The snapshot kept in the run state, without the long text. */
export function snapshotOf(input: Pick<ReleaseReportInput, "graph" | "risk" | "generatedAt">, report?: string): EvidenceSnapshot {
  return {
    generatedAt: input.generatedAt,
    summary: summarize(input.graph),
    risk: { level: input.risk.level, reasons: input.risk.reasons },
    criteria: input.graph.map((item) => ({ id: item.id, text: item.text, status: item.status, checks: item.checks })),
    report,
  };
}

function cell(check: Check) {
  return `${mark[check.level]} ${word[check.level]}`;
}

function escapeCell(text: string) {
  return text.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

/** The release notes and the deployment evidence report, as one markdown document. */
export function releaseReportMarkdown(input: ReleaseReportInput): string {
  const counts = summarize(input.graph);
  const keys = input.stories.map((story) => story.key).join(", ");
  const lines: string[] = [`# Release notes and evidence: ${keys}`, ""];
  lines.push(`${input.application} · branch \`${input.branch}\` into \`${input.base}\` · ${input.generatedAt}`, "");

  lines.push("## Release notes", "");
  for (const story of input.stories) lines.push(`- **${story.key}** ${story.summary}${story.url ? ` (${story.url})` : ""}`);
  if (input.implementationSummary) lines.push("", `What the agent says it did: ${input.implementationSummary}`);
  if (input.changes.length > 0) lines.push("", ...input.changes.map((change) => `- ${change}`));
  const prs = input.pullRequests.filter((pr) => pr.url);
  if (prs.length > 0) lines.push("", "Pull requests:", ...prs.map((pr) => `- ${pr.url}${merged(input.merges, pr.url) ? " (merged)" : ""}`));
  lines.push("");

  lines.push("## Evidence", "");
  if (input.graph.length === 0) {
    lines.push("The story has no acceptance criteria to link, so nothing can be marked verified. Add them to the description.", "");
  } else {
    lines.push(
      `${counts.verified} of ${counts.total} acceptance criteria verified${counts.failing ? `, ${counts.failing} failing` : ""}${counts.partial + counts.unproven ? `, ${counts.partial + counts.unproven} not fully proven` : ""}.`,
      `Required for "verified": ${input.required.map((name) => columns[name].toLowerCase()).join(", ") || "nothing"}. ✅ evidence: seen by the orchestrator or a separate reviewer. 🟡 claimed: an agent said so. ❌ contradicted. ⚪ nothing links it.`,
      ""
    );
    lines.push(`| Criterion | ${dimensions.map((name) => columns[name]).join(" | ")} | Status |`, `|---|${dimensions.map(() => "---").join("|")}|---|`);
    for (const item of input.graph) {
      lines.push(`| ${escapeCell(`${item.id} ${item.text}`)} | ${dimensions.map((name) => cell(item.checks[name])).join(" | ")} | ${statusWord[item.status]} |`);
    }
    const notes = input.graph.flatMap((item) => dimensions.filter((name) => item.checks[name].detail && item.checks[name].level !== "evidenced").map((name) => `- ${item.id} ${columns[name].toLowerCase()}: ${item.checks[name].detail}`));
    if (notes.length > 0) lines.push("", "Why not proven:", ...notes);
    lines.push("");
  }

  if (input.testPlan && input.testPlan.cases.length > 0) {
    const mark = { passed: "✅ passed", failed: "❌ failed", not_run: "⚪ not run", manual: "🟡 manual" } as const;
    const total = input.testPlan.cases.length;
    const passed = input.testPlan.cases.filter((item) => input.caseResults?.[item.id] === "passed").length;
    lines.push("## Test cases", "", `${passed} of ${total} designed cases passed in suites the orchestrator ran.${input.executionKey ? ` Results sent to ${input.executionKey}.` : ""}`, "", "| Case | Criterion | Kind | Level | Result |", "|---|---|---|---|---|");
    for (const item of input.testPlan.cases) lines.push(`| ${item.testKey ? `${item.id} (${item.testKey})` : item.id} ${escapeCell(item.title)} | ${item.criterion} | ${item.kind} | ${item.automation} | ${mark[input.caseResults?.[item.id] ?? "not_run"]} |`);
    if (input.testPlan.gaps.length) lines.push("", "Not covered by the plan:", ...input.testPlan.gaps.map((gap) => `- ${gap}`));
    lines.push("");
  }

  lines.push("## Review", "");
  if (!input.review) lines.push("No automated review ran.", "");
  else {
    const round = input.review.rounds.at(-1);
    lines.push(`${input.review.level} review ${input.review.passed ? "passed" : "did not pass"} after ${input.review.rounds.length} round${input.review.rounds.length === 1 ? "" : "s"}${round ? ` (${round.reviewers.join(" + ")})` : ""}.`);
    const open = round?.findings.filter((finding) => finding.severity !== "nit") ?? [];
    if (open.length > 0) lines.push("", ...open.map((finding) => `- ${finding.severity}: ${finding.title}${finding.file ? ` (${finding.file}${finding.line ? `:${finding.line}` : ""})` : ""}`));
    lines.push("");
  }

  lines.push("## Deployments", "");
  const deployments = input.deployments ?? [];
  if (deployments.length === 0) lines.push("Not deployed by this run.", "");
  else {
    lines.push("| Environment | Job | Build | Commit | Result | Health checks |", "|---|---|---|---|---|---|");
    for (const item of deployments) {
      const health = item.verification ? `${item.verification.passed ? "✅ passed" : "❌ failed"} (${item.verification.checks.filter((check) => check.ok).length}/${item.verification.checks.length})` : "none configured";
      lines.push(`| ${item.environment} | ${escapeCell(item.job)} | ${item.build ? `[#${item.build}](${item.url ?? ""})` : ""} | ${item.commit ? item.commit.slice(0, 10) : ""} | ${item.result} | ${health} |`);
    }
    if (input.deployTests) {
      lines.push("", `Tests run against ${input.deployTests.environment}: ${input.deployTests.passed ? "passed" : "failed"} (${input.deployTests.suites.map((suite) => `${suite.name} ${suite.status}`).join(", ")}${input.deployTests.attempts > 1 ? `, ${input.deployTests.attempts} runs` : ""}).`);
    }
    lines.push("", "A successful Jenkins build proves the build ran. It does not prove a criterion works; the evidence table above does.", "");
  }

  if ((input.buildFailures?.length ?? 0) > 0) {
    lines.push("## Build failures on the way", "", ...input.buildFailures!.map((failure) => `- ${failure.environment} build${failure.build ? ` #${failure.build}` : ""}: ${failure.category}, ${failure.summary} (${actionWord[failure.action]})`), "");
  }

  lines.push("## Risk and rollback", "", `Risk: **${input.risk.level}**`, ...input.risk.reasons.map((reason) => `- ${reason}`), "", `Rollback: ${input.risk.rollback}`, "");
  return lines.join("\n");
}

const actionWord = { diagnosed: "diagnosed only", fix_sent: "fix sent to the agent", not_permitted: "fixing is not permitted here", attempts_spent: "fix attempts used up" } as const;

function merged(merges: MergeRecord[] | undefined, url: string | undefined) {
  return Boolean(url && merges?.some((merge) => merge.url === url && merge.merged));
}

/** Plain text for a tracker comment, which does not render markdown tables. */
export function evidenceComment(input: ReleaseReportInput): string {
  const counts = summarize(input.graph);
  const lines = [
    `${input.productName} evidence for ${input.stories.map((story) => story.key).join(", ")}: ${counts.verified} of ${counts.total} acceptance criteria verified${counts.failing ? `, ${counts.failing} failing` : ""}. Risk: ${input.risk.level}.`,
  ];
  for (const item of input.graph) {
    lines.push(`${item.status === "verified" ? "[verified]" : item.status === "failing" ? "[failing]" : "[not proven]"} ${item.id} ${item.text}`);
    lines.push(`   ${dimensions.map((name) => `${columns[name]}: ${word[item.checks[name].level]}`).join(" · ")}`);
  }
  const deployments = input.deployments ?? [];
  if (deployments.length > 0) lines.push(`Deployed: ${deployments.map((item) => `${item.environment} ${item.result}${item.build ? ` #${item.build}` : ""}${item.url ? ` ${item.url}` : ""}`).join(", ")}`);
  lines.push(`Rollback: ${input.risk.rollback}`);
  return lines.join("\n");
}
