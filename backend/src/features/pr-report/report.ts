import { FindingSeverity, ScmProviderId } from "../../types.js";
import { aiCredit } from "../../platform/config/credit.js";

import type { AppliedProfile, Level } from "./profile.js";
import type { Comparison } from "./second.js";
import { levelMultiplier } from "./profile.js";

export type Dimension = "correctness" | "tests" | "security" | "performance" | "scalability" | "maintainability" | "clarity" | "risk";
export type Verdict = "approve" | "approve_with_comments" | "request_changes";
export type Risk = "low" | "medium" | "high";

export interface PrIssue {
  severity: FindingSeverity;
  category: string;
  file?: string;
  line?: number;
  title: string;
  detail: string;
  suggestion?: string;
  /** Who reported it, when there was more than one reviewer: "Claude", "Cursor", or both. */
  by?: string[];
  /** When both reported it and disagreed on how serious it is, the other's severity. */
  otherSeverity?: FindingSeverity;
}

/** What the reviewing agent returns. Everything but the scores is for a person to read. */
export interface PrReport {
  /** What the pull request does and why, in plain language. */
  summary: string;
  /** Behaviour that is added, changed, or removed, as a user or a caller would see it. */
  functionality: string[];
  impact: {
    areas: Array<{ name: string; detail: string; risk: Risk }>;
    breakingChanges: string[];
    migrationsOrConfig: string[];
  };
  issues: PrIssue[];
  tests: { assessment: string; gaps: string[] };
  risks: string[];
  /** Questions for the author. */
  questions: string[];
  /** 1 to 5 each. For risk, 5 means little risk. */
  scores: Record<Dimension, number>;
  scoreNotes: Partial<Record<Dimension, string>>;
  verdict: Verdict;
  /** Where a human reviewer should look first. */
  reviewFocus: string[];
}

/** The weights are what a dimension counts for at the Normal level. A profile raises or lowers them, or takes a dimension out. */
export const dimensions: Array<{ id: Dimension; label: string; weight: number; meaning: string }> = [
  { id: "correctness", label: "Correctness", weight: 0.25, meaning: "Does it do what it should, including edge cases and failure paths?" },
  { id: "tests", label: "Tests", weight: 0.15, meaning: "Do the tests prove the change, and would they catch a regression?" },
  { id: "security", label: "Security", weight: 0.15, meaning: "Input handling, authorization, secrets, injection, data exposure." },
  { id: "performance", label: "Performance", weight: 0.1, meaning: "Speed and resource use: needless work, slow queries, memory, blocking calls." },
  { id: "scalability", label: "Scalability", weight: 0.05, meaning: "Whether it still works as data, users and traffic grow: unbounded loops, no paging, shared state, single points of failure." },
  { id: "maintainability", label: "Maintainability", weight: 0.12, meaning: "Readable, consistent with the codebase, no needless duplication or complexity." },
  { id: "clarity", label: "Clarity and scope", weight: 0.08, meaning: "A clear description, a focused change, no unrelated edits." },
  { id: "risk", label: "Release risk", weight: 0.1, meaning: "How safe it is to ship. 5 is low risk." },
];

/** The dimension a reported issue belongs to, by its category. */
export function dimensionOfCategory(category: string): Dimension {
  const name = category.trim().toLowerCase();
  if (name === "style") return "clarity";
  if (name === "compatibility") return "risk";
  return dimensions.some((item) => item.id === name) ? (name as Dimension) : "correctness";
}

export interface PrRating {
  /** 0 to 100. */
  score: number;
  label: "Excellent" | "Good" | "Fair" | "Weak" | "Poor";
  /** weight is what the dimension counted for in this review, after the profile. A skipped dimension has weight 0 and no score. */
  dimensions: Array<{ id: Dimension; label: string; score: number; weight: number; note: string; level?: Level; skipped?: boolean }>;
  /** What the review was done as, so the score is read for that kind of change. Absent on reviews made before profiles. */
  profile?: Pick<AppliedProfile, "id" | "label" | "context" | "source" | "rule" | "customised">;
  /** The score a change of this kind should reach, and whether this one did. */
  bar?: number;
  meetsBar?: boolean;
  /** Issues that were left out of the score because their dimension was not assessed, or that were counted as minor because it was relaxed. */
  notCounted?: Array<{ title: string; dimension: Dimension; reason: string }>;
  /** What the second reviewer's own report comes to, rated the same way. The headline rating is the first reviewer's. */
  secondOpinion?: { by: string; score: number; label: PrRating["label"]; verdict: Verdict; stricter: boolean };
  /** Why the score was held down, when blocking issues or several major ones did it. */
  cap?: string;
  /** The verdict after the issues are taken into account: it is never milder than the issues allow. */
  verdict: Verdict;
}

const severities = new Set<string>(["blocker", "major", "minor", "nit"]);
const verdicts = new Set<string>(["approve", "approve_with_comments", "request_changes"]);

const strings = (value: unknown) => (Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : []);
const text = (value: unknown) => String(value ?? "").trim();

/** The report in the agent's reply, or null when there is none that can be read. */
export function parsePrReport(reply: string): PrReport | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]).reverse();
  const candidates = blocks.length ? blocks : [reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)];
  for (const candidate of candidates) {
    let body: Record<string, any>;
    try {
      body = JSON.parse(candidate);
    } catch {
      continue;
    }
    if (!body || typeof body !== "object" || typeof body.summary !== "string") continue;
    const scores = {} as Record<Dimension, number>;
    for (const { id } of dimensions) {
      const value = Number(body.scores?.[id]);
      scores[id] = Number.isFinite(value) ? Math.min(5, Math.max(1, Math.round(value))) : 3;
    }
    return {
      summary: text(body.summary),
      functionality: strings(body.functionality),
      impact: {
        areas: (Array.isArray(body.impact?.areas) ? body.impact.areas : []).map((area: any) => ({
          name: text(area.name),
          detail: text(area.detail),
          risk: (["low", "medium", "high"].includes(text(area.risk)) ? text(area.risk) : "medium") as Risk,
        })),
        breakingChanges: strings(body.impact?.breakingChanges),
        migrationsOrConfig: strings(body.impact?.migrationsOrConfig),
      },
      issues: (Array.isArray(body.issues) ? body.issues : [])
        .filter((issue: any) => severities.has(text(issue.severity).toLowerCase()))
        .map((issue: any) => ({
          severity: text(issue.severity).toLowerCase() as FindingSeverity,
          category: text(issue.category) || "other",
          file: text(issue.file) || undefined,
          line: Number(issue.line) > 0 ? Number(issue.line) : undefined,
          title: text(issue.title) || "(untitled)",
          detail: text(issue.detail),
          suggestion: text(issue.suggestion) || undefined,
        })),
      tests: { assessment: text(body.tests?.assessment), gaps: strings(body.tests?.gaps) },
      risks: strings(body.risks),
      questions: strings(body.questions),
      scores,
      scoreNotes: Object.fromEntries(dimensions.map(({ id }) => [id, text(body.scoreNotes?.[id])]).filter(([, note]) => note)),
      verdict: (verdicts.has(text(body.verdict)) ? text(body.verdict) : "approve_with_comments") as Verdict,
      reviewFocus: strings(body.reviewFocus),
    };
  }
  return null;
}

const rank: Record<Verdict, number> = { approve: 0, approve_with_comments: 1, request_changes: 2 };

/**
 * The rating is computed here, not by the agent, so every pull request is scored the same way and the score can be
 * explained. The agent scores six dimensions from 1 to 5. They are weighted into 0 to 100, and the issues it found hold
 * the score down: a blocker keeps it at 45 or less, and major issues keep it at 60 or 80.
 */
export function ratePullRequest(report: PrReport, profile?: Pick<AppliedProfile, "id" | "label" | "context" | "source" | "rule" | "customised" | "levels" | "bar">): PrRating {
  const levelOf = (id: Dimension): Level => profile?.levels[id] ?? "normal";
  // The profile changes what each dimension counts for. What is left is shared out again, so the score is still out of 100.
  const raw = dimensions.map(({ id, weight }) => ({ id, weight: weight * levelMultiplier[levelOf(id)] }));
  const total = raw.reduce((sum, row) => sum + row.weight, 0) || 1;
  const rows = dimensions.map(({ id, label }, index) => {
    const level = levelOf(id);
    const skipped = level === "skip";
    return { id, label, weight: skipped ? 0 : raw[index].weight / total, score: skipped ? 0 : report.scores[id], note: skipped ? "Not assessed for this kind of change." : report.scoreNotes[id] ?? "", level, ...(skipped ? { skipped: true } : {}) };
  });
  let score = Math.round(rows.reduce((sum, row) => sum + (row.skipped ? 0 : row.weight * ((row.score - 1) / 4) * 100), 0));

  // Only issues in an assessed dimension hold the score down. In a relaxed one a problem counts as at most minor.
  const notCounted: NonNullable<PrRating["notCounted"]> = [];
  let blockers = 0;
  let majors = 0;
  for (const issue of report.issues) {
    const dimension = dimensionOfCategory(issue.category);
    const level = levelOf(dimension);
    if (level === "skip") {
      notCounted.push({ title: issue.title, dimension, reason: `${dimensions.find((item) => item.id === dimension)!.label} is not assessed for this kind of change` });
      continue;
    }
    if (level === "relaxed" && (issue.severity === "blocker" || issue.severity === "major")) {
      notCounted.push({ title: issue.title, dimension, reason: `${dimensions.find((item) => item.id === dimension)!.label} is relaxed, so a ${issue.severity} issue counts as minor` });
      continue;
    }
    if (issue.severity === "blocker") blockers += 1;
    else if (issue.severity === "major") majors += 1;
  }
  let cap: string | undefined;
  const limit = (ceiling: number, why: string) => {
    if (score > ceiling) {
      score = ceiling;
      cap = why;
    }
  };
  if (blockers > 0) limit(45, `${blockers} blocking ${blockers === 1 ? "issue" : "issues"}`);
  else if (majors >= 3) limit(60, `${majors} major issues`);
  else if (majors > 0) limit(80, `${majors} major ${majors === 1 ? "issue" : "issues"}`);
  const label = score >= 85 ? "Excellent" : score >= 70 ? "Good" : score >= 55 ? "Fair" : score >= 40 ? "Weak" : "Poor";
  const bar = profile?.bar;
  const meetsBar = bar === undefined ? undefined : score >= bar;
  // A change that misses the bar for its kind cannot be approved without comment, whatever the agent said.
  const floor: Verdict = blockers > 0 ? "request_changes" : majors > 0 || meetsBar === false ? "approve_with_comments" : "approve";
  return {
    score,
    label,
    dimensions: rows,
    cap,
    verdict: rank[report.verdict] >= rank[floor] ? report.verdict : floor,
    ...(profile ? { profile: { id: profile.id, label: profile.label, context: profile.context, source: profile.source, ...(profile.rule ? { rule: profile.rule } : {}), customised: profile.customised }, bar, meetsBar } : {}),
    ...(notCounted.length ? { notCounted } : {}),
  };
}

/** One selective post to the pull request, kept so the same finding is not posted twice by accident. */
export interface PostRecord {
  at: string;
  by: string;
  /** What was in it: issue:2, question:0, summary. */
  items: string[];
  /** How many comments it made, and how many of them are on a line of the diff. */
  comments: number;
  inline: number;
  /** Comments that the host refused. The items in them are not in `items`, so they can be tried again. */
  failed: number;
  /** True when at least one comment went through. */
  ok: boolean;
  message: string;
}

export type PrReviewStatus = "running" | "done" | "failed";

/** One review of one pull request, saved so the console can show it later. */
export interface PrReviewRecord {
  id: string;
  status: PrReviewStatus;
  /** What it is doing while it runs. */
  stage: string;
  createdAt: string;
  finishedAt?: string;
  input: string;
  /** Who asked for it, as signed in. */
  requestedBy?: string;
  target: { provider: ScmProviderId; providerLabel: string; namespace: string; repository: string; id: string; url: string; application?: string };
  account?: string;
  engine?: string;
  pr?: {
    title: string;
    author: string;
    /** How to tag the author in a comment. */
    mention?: string;
    state: string;
    source: string;
    destination: string;
    files: number;
    additions: number;
    deletions: number;
    comments: number;
    /** Files left out of what the agent read, with the reason. */
    omitted: Array<{ path: string; reason: string }>;
  };
  /** A fingerprint of the diff that was reviewed. A second opinion later is only made if it still matches. */
  diffHash?: string;
  /** The profile it was reviewed with. Absent on reviews made before profiles. */
  profile?: AppliedProfile;
  report?: PrReport;
  rating?: PrRating;
  /** A second reviewer's opinion, when one was asked for. Its failure does not fail the review. */
  second?: { account: string; engine: string; by: string; status: "running" | "done" | "failed"; error?: string; report?: PrReport; rating?: PrRating };
  /** What the two found in common and apart, and the findings listed together in report.issues. */
  opinion?: { labels: { first: string; second: string }; summary: string; comparison: Comparison };
  error?: string;
  /** The result of posting the whole report on the pull request, when that was asked for at the start. */
  posted?: { ok: boolean; message: string };
  /** Comments a person chose to post afterwards, one entry per post. */
  posts?: PostRecord[];
  /** Questions the reviewer asked about this review afterwards, and the answers. */
  thread?: ReviewMessage[];
}

/** One question about a finished review, with the files the reviewer attached to refer to. */
export interface ReviewMessage {
  id: string;
  at: string;
  finishedAt?: string;
  /** Who asked, as signed in. */
  by: string;
  question: string;
  files: Array<{ name: string; type: string; size: number }>;
  status: "running" | "done" | "failed";
  answer?: string;
  error?: string;
}

const verdictText: Record<Verdict, string> = { approve: "Approve", approve_with_comments: "Approve with comments", request_changes: "Request changes" };
export const verdictLabel = (verdict: Verdict) => verdictText[verdict];

const bullets = (items: string[]) => (items.length ? items.map((item) => `- ${item}`) : ["- None."]);

/** The report as Markdown, for a pull request comment, a file, or a chat. */
export function reportMarkdown(record: PrReviewRecord, options: { maxIssues?: number } = {}) {
  const { report, rating, pr } = record;
  if (!report || !rating) return "";
  const out: string[] = [];
  out.push(`## Pull request review: ${pr?.title ?? record.target.repository + " #" + record.target.id}`, "");
  out.push(`**Rating: ${rating.score}/100 (${rating.label})** · **${verdictLabel(rating.verdict)}**${rating.cap ? ` · held down by ${rating.cap}` : ""}`);
  if (rating.profile) {
    const skipped = rating.dimensions.filter((row) => row.skipped).map((row) => row.label);
    const strict = rating.dimensions.filter((row) => row.level === "strict").map((row) => row.label);
    out.push(`Reviewed as: **${rating.profile.label}**${rating.profile.source === "rule" ? " (chosen by the application's rules for these files)" : rating.profile.source === "requested" ? "" : " (the application's default)"}. ${rating.meetsBar === undefined ? "" : rating.meetsBar ? `Meets the bar for this kind of change (${rating.bar}).` : `Below the bar for this kind of change (${rating.bar}).`}${skipped.length ? ` Not assessed: ${skipped.join(", ")}.` : ""}${strict.length ? ` Held to a higher standard: ${strict.join(", ")}.` : ""}`);
  }
  if (pr) out.push(`${record.target.repository} #${record.target.id} by ${pr.author || "unknown"}: ${pr.source} → ${pr.destination} · ${pr.files} files, +${pr.additions} −${pr.deletions}`);
  out.push("", "| Dimension | Score | Why |", "|---|---|---|");
  for (const row of rating.dimensions) out.push(row.skipped ? `| ${row.label} | not assessed | ${row.note} |` : `| ${row.label} | ${row.score}/5 | ${row.note.replace(/\|/g, "\\|") || "—"} |`);
  out.push("", "### Summary", report.summary, "", "### What it changes", ...bullets(report.functionality));
  out.push("", "### Impact");
  for (const area of report.impact.areas) out.push(`- **${area.name}** (${area.risk} risk): ${area.detail}`);
  if (report.impact.areas.length === 0) out.push("- No other area is affected.");
  if (report.impact.breakingChanges.length) out.push("", "Breaking changes:", ...bullets(report.impact.breakingChanges));
  if (report.impact.migrationsOrConfig.length) out.push("", "Migrations and configuration:", ...bullets(report.impact.migrationsOrConfig));
  const order: FindingSeverity[] = ["blocker", "major", "minor", "nit"];
  const issues = [...report.issues].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity)).slice(0, options.maxIssues ?? 100);
  out.push("", `### Issues (${report.issues.length})`);
  for (const issue of issues) {
    const where = issue.file ? ` (${issue.file}${issue.line ? `:${issue.line}` : ""})` : "";
    const who = issue.by && record.opinion ? ` [${issue.by.length === 2 ? "both reviewers" : `only ${issue.by[0]}`}${issue.otherSeverity ? `; the other rated it ${issue.otherSeverity}` : ""}]` : "";
    out.push(`- **${issue.severity}** ${issue.title}${where}${who}: ${issue.detail}${issue.suggestion ? ` Suggested: ${issue.suggestion}` : ""}`);
  }
  if (report.issues.length === 0) out.push("- None found.");
  if (rating.notCounted?.length) out.push("", "Not counted in the score:", ...rating.notCounted.map((item) => `- ${item.title}: ${item.reason}.`));
  if (record.opinion && record.second) {
    const second = record.second;
    out.push("", `### Second opinion (${second.by})`, record.opinion.summary);
    if (rating.secondOpinion) out.push(`${second.by} rated it ${rating.secondOpinion.score}/100 (${rating.secondOpinion.label}), ${verdictLabel(rating.secondOpinion.verdict)}${rating.secondOpinion.stricter ? ", which is stricter" : ""}.`);
  } else if (record.second?.status === "failed") out.push("", `_The second opinion (${record.second.by}) failed: ${record.second.error ?? "unknown error"}_`);
  out.push("", "### Tests", report.tests.assessment || "Not assessed.");
  if (report.tests.gaps.length) out.push("", "Gaps:", ...bullets(report.tests.gaps));
  if (report.risks.length) out.push("", "### Risks", ...bullets(report.risks));
  if (report.questions.length) out.push("", "### Questions for the author", ...bullets(report.questions));
  if (report.reviewFocus.length) out.push("", "### Where to look first", ...bullets(report.reviewFocus));
  if (pr?.omitted.length) out.push("", `_Not read: ${pr.omitted.map((file) => `${file.path} (${file.reason})`).join(", ")}._`);
  if (aiCredit.on()) out.push("", `_Generated by Engineering Agent${record.account ? ` (${record.account})` : ""}. An automated read of the diff, not a replacement for a reviewer's judgment._`);
  return out.join("\n");
}
