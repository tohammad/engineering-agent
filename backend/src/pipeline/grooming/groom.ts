import { writingStyle } from "../../platform/writing/style.js";
import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import { guideOf } from "../../platform/policy/tickets.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { Application, Story } from "../../types.js";

import { checkStory, ChecklistPolicy, defaultChecklistPolicy, ReadinessCheck } from "./checklist.js";
import { IssueKind } from "./kinds.js";

export type AmbiguitySeverity = "blocker" | "major" | "minor";

export interface Ambiguity {
  severity: AmbiguitySeverity;
  about: string;
  /** The question for the product owner. */
  question: string;
}

export interface GroomingAnalysis {
  summary: string;
  ambiguities: Ambiguity[];
  missing: string[];
  edgeCases: string[];
  dependencies: string[];
  suggestedCriteria: string[];
  gherkin: Array<{ criterion: string; scenario: string }>;
  estimate?: { size: string; reason: string };
  technical: string[];
  /** The agent's reading of the "why". A suggestion for people to weigh; it never decides readiness. */
  businessValue?: { level: "high" | "medium" | "low" | "unclear"; reason: string };
  /** The story rewritten in the application's story format, from what the author wrote. Unknowns are marked, never invented. */
  suggestedStory?: { summary: string; description: string };
}

export interface SimilarIssue {
  key: string;
  summary: string;
  status: string;
}

export interface GroomingReport {
  key: string;
  /** What kind of ticket it was judged as: story, bug, or task. */
  kind?: IssueKind;
  summary: string;
  at: string;
  ready: boolean;
  /** 0 to 100, computed here from the checks and the ambiguities, not by the agent. */
  score: number;
  checks: ReadinessCheck[];
  analysis?: GroomingAnalysis;
  /** Why there is no agent analysis, when the agent could not run. The checks still decide. */
  analysisError?: string;
  similar: SimilarIssue[];
  /** What the product owner has to answer, in the order to ask it. */
  questions: string[];
  /** How to write a story, for the author. Shown when the story is not ready. */
  guide?: string;
}

const severities = new Set(["blocker", "major", "minor"]);

export function groomPrompt(app: Pick<Application, "name" | "id" | "instructions" | "repositories">, story: Pick<Story, "key" | "summary" | "description" | "comments">, similar: SimilarIssue[], template?: string, kind: IssueKind = "story") {
  const repos = app.repositories.map((repo) => `- ${repo.name} (${repo.stack}): ${repo.role}`).join("\n");
  return `You are a senior business analyst and tech lead preparing a story for implementation in ${app.name}. You do not change anything. You read the story and, where it helps, the code, and you say what is missing or unclear before anyone builds it.

${writingStyle("analyst")}

THE ${kind.toUpperCase()} ${story.key}: ${story.summary}
DESCRIPTION:
${story.description || "(empty)"}

COMMENTS:
${story.comments.join("\n---\n") || "(none)"}
${similar.length ? `\nSTORIES THAT LOOK SIMILAR (check whether this one duplicates them):\n${similar.map((item) => `- ${item.key} [${item.status}] ${item.summary}`).join("\n")}\n` : ""}
REPOSITORIES (read-only, search them to see what already exists):
${repos}
${app.instructions?.trim() ? `\nRULES OF THIS APPLICATION:\n${app.instructions.trim()}\n` : ""}
WHAT TO DO:
1. Find what a developer could not decide on their own: undefined behavior, unstated rules, missing states (empty, error, loading, permissions), contradictions, numbers and names left open. Each becomes one ambiguity with the question to put to the product owner.${kind === "bug" ? "\n   This is a BUG: also check that the steps to reproduce can be followed as written, that the expected and the actual behavior differ in a way a test can show, and name the likely area of the code if you can find it." : kind === "task" ? "\n   This is a TASK: also check that it says what is to be done and how anyone can tell it is done." : ""}
2. Rate each ambiguity. blocker: building would be a guess. major: a likely rework if guessed wrong. minor: a sensible default exists, say which.
3. List edge cases the story does not cover, dependencies on other work, services, or data, and the parts of the code it touches (name real files or modules you found).
4. Suggest acceptance criteria that are missing, each one something a tester can see pass or fail.
5. Write one Gherkin scenario for each acceptance criterion the story has, plus for the ones you suggest.
6. Estimate the size: XS, S, M, L, or XL, with the reason.
6b. Say how valuable the story looks to the business: high, medium, low, or unclear (when the story does not say who benefits or why). Base it on what the story states, not on guesses, and give the reason in one sentence.
${template ? `7. Rewrite the story in this format, so the author can paste it over the original:
<story_format>
${template}
</story_format>
Use only what the author wrote, what the comments settled, and code you read. Where something is unknown, write "TO CONFIRM: <the question>" in its place. Never fill a gap with a guess. Keep the author's wording where it was clear.
` : ""}Do not invent requirements. Ask. Do not pad: an empty list is a fine answer.

REPLY with a short summary, then one fenced json block and nothing after it:
\`\`\`json
{
  "summary": "two sentences on whether this is ready to build",
  "ambiguities": [{ "severity": "blocker|major|minor", "about": "short", "question": "the question for the product owner" }],
  "missing": ["what the story lacks"],
  "edgeCases": ["..."],
  "dependencies": ["..."],
  "suggestedCriteria": ["..."],
  "gherkin": [{ "criterion": "the criterion", "scenario": "Scenario: ...\\n  Given ...\\n  When ...\\n  Then ..." }],
  "estimate": { "size": "M", "reason": "..." },
  "businessValue": { "level": "high|medium|low|unclear", "reason": "one sentence" },
  "technical": ["src/path or module and what changes there"]${template ? `,
  "suggestedStory": { "summary": "one line", "description": "the description in the story format, as plain text with the section headings" }` : ""}
}
\`\`\``;
}

function list(value: unknown) {
  return Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : [];
}

/** The groomer's json block, or null when the reply has none that can be read. */
export function parseGrooming(reply: string): GroomingAnalysis | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  const candidates = blocks.length ? blocks.reverse() : [reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)];
  for (const text of candidates) {
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      if (!body || typeof body !== "object" || !("ambiguities" in body || "summary" in body)) continue;
      const ambiguities: Ambiguity[] = [];
      for (const item of Array.isArray(body.ambiguities) ? (body.ambiguities as Array<Record<string, unknown>>) : []) {
        const severity = String(item?.severity ?? "").toLowerCase();
        const question = String(item?.question ?? "").trim();
        if (!severities.has(severity) || !question) continue;
        ambiguities.push({ severity: severity as AmbiguitySeverity, about: String(item.about ?? "").trim() || question.slice(0, 60), question });
      }
      const estimate = body.estimate as { size?: unknown; reason?: unknown } | undefined;
      return {
        summary: String(body.summary ?? "").trim(),
        ambiguities,
        missing: list(body.missing),
        edgeCases: list(body.edgeCases),
        dependencies: list(body.dependencies),
        suggestedCriteria: list(body.suggestedCriteria),
        gherkin: (Array.isArray(body.gherkin) ? (body.gherkin as Array<Record<string, unknown>>) : [])
          .map((item) => ({ criterion: String(item?.criterion ?? "").trim(), scenario: String(item?.scenario ?? "").trim() }))
          .filter((item) => item.scenario),
        estimate: estimate?.size ? { size: String(estimate.size).toUpperCase(), reason: String(estimate.reason ?? "").trim() } : undefined,
        technical: list(body.technical),
        suggestedStory: parseSuggestedStory(body.suggestedStory),
        businessValue: parseValue(body.businessValue),
      };
    } catch {
      continue;
    }
  }
  return null;
}

function parseValue(value: unknown): GroomingAnalysis["businessValue"] {
  const body = value as { level?: unknown; reason?: unknown } | undefined;
  const level = String(body?.level ?? "").toLowerCase();
  return ["high", "medium", "low", "unclear"].includes(level) ? { level: level as "high", reason: String(body?.reason ?? "").trim() } : undefined;
}

function parseSuggestedStory(value: unknown) {
  const body = value as { summary?: unknown; description?: unknown } | undefined;
  const description = String(body?.description ?? "").trim();
  return description ? { summary: String(body?.summary ?? "").trim(), description } : undefined;
}

/**
 * What a ticket should look like, for the person writing it. Built from the application's template for its kind, so
 * the advice and the rewrite use the same headings. Plain text: a tracker comment does not render markdown.
 */
export function storyGuide(template?: string, kind: IssueKind = "story", own?: string[]) {
  const headings = (template ?? "").split("\n").filter((line) => /^##\s/.test(line)).map((line) => line.replace(/^##\s+/, "").trim());
  const sections = headings.length ? `Use these sections: ${headings.join(", ")}.` : undefined;
  // The application's own advice replaces the engine's. The title and the sections of its template still come first.
  if (own?.length) return [`How to write a ${kind} the agent can ${kind === "bug" ? "fix" : kind === "task" ? "do" : "build"}:`, ...(sections ? [sections] : []), ...own].join("\n");
  if (kind === "bug") {
    return [
      "How to write a bug the agent can fix:",
      sections ?? "Say what you did, what you expected, and what happened.",
      "Steps to reproduce: a numbered list, one action per step, starting from a known place (the login page, an API call).",
      "Expected and actual behavior: the exact text, value, or status, not \"it is wrong\".",
      "Environment: where it happens (local, dev, sandbox, uat, prod), the version or build, the role, and the browser for a screen.",
      "Acceptance criteria say when the bug is fixed: the wrong behavior no longer happens, and a test covers it.",
      "Add the error text, request id, or a log line if you have one.",
    ].join("\n");
  }
  if (kind === "task") {
    return [
      "How to write a task the agent can do:",
      sections ?? "Say what is to be done and why.",
      "\"Done when\" is the most important part: a list where each item is something that can be checked, not \"works well\".",
      "Name the repository or the system it touches, and what must not change.",
      "Say what is out of scope, and what it depends on.",
    ].join("\n");
  }
  return [
    "How to write a story the agent can build:",
    sections ?? "Say who needs it, what they can do afterwards, and why.",
    "Acceptance criteria are the most important part. Each one:",
    "- is one observable outcome a tester can see pass or fail,",
    "- names the screen, field, or API and the exact text or value where it matters,",
    "- has a number when speed or size matters (\"loads in under 2 seconds\", not \"fast\"),",
    "- is not \"etc.\", \"appropriately\", \"user friendly\", or \"TBD\".",
    "Cover the unhappy cases too: empty data, an error, and a user without permission.",
    "Say what is out of scope, and which other stories or services this depends on.",
  ].join("\n");
}

/**
 * off: no agent analysis, the checklist alone decides (fast, no agent session). advisory: the agent analyses and its
 * questions are posted as suggestions, but only the checklist can stop a story. blocking: a blocker or major question
 * from the agent also stops the story.
 */
export type GroomingAnalysisMode = "off" | "advisory" | "blocking";

export interface ReadinessPolicy extends ChecklistPolicy {
  /** The story must score at least this much. Applies only when the agent's questions can block. */
  minScore: number;
  /** What the agent's analysis may do. Default blocking. */
  analysis?: GroomingAnalysisMode;
}

export const defaultReadinessPolicy: ReadinessPolicy = { ...defaultChecklistPolicy, minScore: 70 };

/**
 * Decides readiness from the checks and the ambiguities, so every story is judged the same way and the verdict can be
 * explained. A failed required check, or a blocker or major ambiguity, stops the story. The agent supplies the
 * ambiguities; it does not decide the verdict.
 */
export function assessReadiness(story: Pick<Story, "key" | "summary" | "description">, analysis: GroomingAnalysis | undefined, similar: SimilarIssue[], policy: ReadinessPolicy = defaultReadinessPolicy, analysisError?: string, kind: IssueKind = "story"): GroomingReport {
  const checks = checkStory(story, policy, kind);
  const ambiguities = analysis?.ambiguities ?? [];
  const failedRequired = checks.filter((check) => !check.passed && check.required);
  const failedAdvisory = checks.filter((check) => !check.passed && !check.required);
  const count = (severity: AmbiguitySeverity) => ambiguities.filter((item) => item.severity === severity).length;
  const blocking = (policy.analysis ?? "blocking") === "blocking";
  // When the agent's questions cannot stop the story they do not lower its score either: the score is then only the checklist.
  const agentPenalty = blocking ? count("blocker") * 25 + count("major") * 10 + count("minor") * 2 : 0;
  const score = Math.max(0, 100 - failedRequired.length * 25 - failedAdvisory.length * 5 - agentPenalty);
  const ready = failedRequired.length === 0 && (!blocking || (count("blocker") === 0 && count("major") === 0 && score >= policy.minScore));
  const questions = [
    ...failedRequired.map((check) => check.detail),
    ...(blocking ? ambiguities.filter((item) => item.severity === "blocker").map((item) => item.question) : []),
    ...(blocking ? ambiguities.filter((item) => item.severity === "major").map((item) => item.question) : []),
    ...(blocking ? (analysis?.missing ?? []).map((item) => `Missing: ${item}`) : []),
  ];
  return { key: story.key, kind, summary: story.summary, at: new Date().toISOString(), ready, score, checks, analysis, analysisError, similar, questions: [...new Set(questions)] };
}

export interface GroomDeps {
  agent: AgentRunners;
  app: Application;
  policy?: ReadinessPolicy;
  /** Stories that look like this one. Failures are the caller's to swallow. */
  findSimilar?: (story: Story) => Promise<SimilarIssue[]>;
  /** The application's format for this kind of ticket. The agent rewrites the ticket in it, and the comment teaches it. */
  template?: string;
  /** What kind of ticket it is. Story when not said. */
  kind?: IssueKind;
  log: (message: string) => void;
}

async function ask(deps: GroomDeps, prompt: string) {
  const launched = await deps.agent.launch(deps.app, prompt, "grooming");
  const snapshot = await deps.agent.waitForRun(launched.agentId, launched.runId);
  if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
  return snapshot.result ?? "";
}

/** Grooms one story. If the agent cannot run, the checks alone decide and the report says so. */
export async function groomStory(deps: GroomDeps, story: Story): Promise<GroomingReport> {
  const similar = await (deps.findSimilar?.(story) ?? Promise.resolve([])).catch((error) => {
    deps.log(`Grooming ${story.key}: could not search for similar stories: ${error instanceof Error ? error.message : String(error)}`);
    return [] as SimilarIssue[];
  });
  let analysis: GroomingAnalysis | null = null;
  let analysisError: string | undefined;
  // With the analysis off, no agent session is started and the checklist alone decides.
  if (deps.policy?.analysis === "off") {
    const report = assessReadiness(story, undefined, similar, deps.policy, undefined, deps.kind);
    report.guide = storyGuide(deps.template, deps.kind, guideOf(deps.app.policy?.tickets, deps.kind ?? "story"));
    return report;
  }
  try {
    const prompt = groomPrompt(deps.app, story, similar, deps.template, deps.kind);
    analysis = parseGrooming(await ask(deps, prompt));
    if (!analysis) analysis = parseGrooming(await ask(deps, `${prompt}\n\nYour last reply had no readable json block. Reply again with the summary and the json block in the format above.`));
    if (!analysis) analysisError = "The agent did not return a readable analysis twice.";
  } catch (error) {
    analysisError = error instanceof Error ? error.message : String(error);
  }
  if (analysisError) deps.log(`Grooming ${story.key}: ${analysisError} Judging by the checklist alone.`);
  const report = assessReadiness(story, analysis ?? undefined, similar, deps.policy, analysisError, deps.kind);
  report.guide = storyGuide(deps.template, deps.kind, guideOf(deps.app.policy?.tickets, deps.kind ?? "story"));
  return report;
}

/** What to say on the story: the verdict, what to answer, and what the agent suggests. Plain text, because a tracker comment does not render markdown. */
export function groomComment(report: GroomingReport, productName: string) {
  const lines = [report.ready ? `${productName} checked this story: ready to build (${report.score}/100).` : `${productName} checked this story and cannot start it yet (${report.score}/100). Please answer these, then move it back:`];
  if (!report.ready) report.questions.forEach((question, index) => lines.push(`${index + 1}. ${question}`));
  const failed = report.checks.filter((check) => !check.passed);
  if (report.ready && failed.length > 0) lines.push(...failed.map((check) => `Note: ${check.detail}`));
  if (report.similar.length > 0) lines.push(`Possibly related: ${report.similar.map((item) => `${item.key} (${item.status})`).join(", ")}`);
  const analysis = report.analysis;
  if (analysis) {
    // A story that is ready is not held back by these, so all of them are suggestions. A story that is not ready
    // already has its blocking questions numbered above, so only the smaller ones are added.
    const extra = report.ready ? analysis.ambiguities : analysis.ambiguities.filter((item) => item.severity === "minor");
    if (extra.length) lines.push(report.ready ? "Questions to consider (they do not hold the story back):" : "Smaller questions:", ...extra.map((item) => `- ${item.question}`));
    if (analysis.edgeCases.length) lines.push("Edge cases to decide:", ...analysis.edgeCases.map((item) => `- ${item}`));
    if (analysis.dependencies.length) lines.push("Depends on:", ...analysis.dependencies.map((item) => `- ${item}`));
    if (analysis.suggestedCriteria.length) lines.push("Suggested acceptance criteria:", ...analysis.suggestedCriteria.map((item) => `- ${item}`));
    if (analysis.estimate) lines.push(`Estimate: ${analysis.estimate.size}. ${analysis.estimate.reason}`);
    if (analysis.businessValue) lines.push(`Business value (the agent's reading): ${analysis.businessValue.level}. ${analysis.businessValue.reason}`);
    if (!report.ready && analysis.suggestedStory) {
      lines.push("", "Suggested rewrite (copy it over the description, then answer each TO CONFIRM line):", `Summary: ${analysis.suggestedStory.summary || report.summary}`, analysis.suggestedStory.description);
    }
  }
  if (!report.ready && report.guide) lines.push("", report.guide);
  return lines.join("\n");
}

export function groomMarkdown(report: GroomingReport) {
  const out = [`# Grooming: ${report.key}${report.kind && report.kind !== "story" ? ` (${report.kind})` : ""} ${report.summary}`, "", `**${report.ready ? "Ready" : "Not ready"}** · ${report.score}/100 · ${report.at}`, ""];
  if (report.analysis?.summary) out.push(report.analysis.summary, "");
  if (report.analysisError) out.push(`The agent could not analyse the story (${report.analysisError}). Only the checklist was applied.`, "");
  out.push("## Definition of Ready", "", ...report.checks.map((check) => `- [${check.passed ? "x" : " "}] ${check.label}${check.passed ? "" : ` — ${check.detail}`}${!check.passed && !check.required ? " (advisory)" : ""}`), "");
  if (report.questions.length) out.push("## Questions for the product owner", "", ...report.questions.map((question, index) => `${index + 1}. ${question}`), "");
  const analysis = report.analysis;
  if (analysis) {
    const section = (title: string, items: string[]) => (items.length ? [`## ${title}`, "", ...items.map((item) => `- ${item}`), ""] : []);
    out.push(...section("Smaller questions", analysis.ambiguities.filter((item) => item.severity === "minor").map((item) => `${item.about}: ${item.question}`)));
    out.push(...section("Edge cases", analysis.edgeCases), ...section("Dependencies", analysis.dependencies), ...section("Likely code areas", analysis.technical), ...section("Suggested acceptance criteria", analysis.suggestedCriteria));
    if (analysis.estimate) out.push("## Estimate", "", `${analysis.estimate.size}. ${analysis.estimate.reason}`, "");
    if (analysis.gherkin.length) out.push("## Gherkin scenarios", "", ...analysis.gherkin.flatMap((item) => ["```gherkin", item.scenario, "```", ""]));
  }
  if (analysis?.suggestedStory) out.push("## Suggested rewrite", "", `**${analysis.suggestedStory.summary || report.summary}**`, "", analysis.suggestedStory.description, "");
  if (report.guide) out.push("## How to write a story", "", report.guide, "");
  if (report.similar.length) out.push("## Possibly related stories", "", ...report.similar.map((item) => `- ${item.key} [${item.status}] ${item.summary}`), "");
  return out.join("\n");
}

