import { writingStyle } from "../../platform/writing/style.js";
import { aiCredit } from "../../platform/config/credit.js";
import { loadDesignSystem } from "../design/index.js";
import path from "node:path";
import { criteriaOf, criteriaPrompt, resolveCriterionId } from "../evidence/criteria.js";
import { Application, CriterionVerdict, FindingSeverity, ReviewFinding, ReviewLevel, ReviewRound, ReviewState, Story } from "../../types.js";

const severityRank: Record<FindingSeverity, number> = { blocker: 3, major: 2, minor: 1, nit: 0 };
/** The lowest severity that stops the merge at each level. */
const blockingFloor: Record<Exclude<ReviewLevel, "off">, FindingSeverity> = { mild: "blocker", standard: "major", strict: "minor" };

export function blocksAt(level: ReviewLevel, severity: FindingSeverity) {
  if (level === "off") return false;
  return severityRank[severity] >= severityRank[blockingFloor[level]];
}

export function blockingFindings(level: ReviewLevel, findings: ReviewFinding[]) {
  return findings.filter((finding) => blocksAt(level, finding.severity));
}

const levelGuidance: Record<Exclude<ReviewLevel, "off">, string> = {
  mild: `MILD review. Report only what would hurt if merged today: bugs that break an acceptance criterion, security problems, data loss or corruption, crashes, and changes that break the build or existing tests. Do not comment on style, naming, or structure.`,
  standard: `STANDARD review. Report what a careful reviewer would stop the merge for: bugs and unhandled edge cases, security problems, data loss, broken contracts between services, missing validation at system boundaries, missing or weak tests for new business logic, and clear violations of this repository's conventions. Leave pure style to the formatter.`,
  strict: `STRICT review. Review as if this were a critical release. Besides everything in a standard review, report maintainability problems, duplicated logic, unclear naming, missing or misleading documentation and comments, tests that would pass without the change, unrelated changes outside the story's scope, and anything that deviates from the story.`,
};

/** For a change to a user interface, the reviewer also checks it against the application's design system. */
function reviewDesign(app: Pick<Application, "dir" | "name">) {
  const system = loadDesignSystem(app);
  return system
    ? `\nDESIGN SYSTEM (${system.name}): ${system.entry}\nIf the change builds or alters a user interface, read that file and check the change follows it: its tokens instead of raw colors, sizes or fonts, its components instead of new markup, its rules for states and copy. A hard-coded value where a token exists, or a new component where one exists, is a minor finding; a rule it states as "do not" is a major one.\n`
    : "";
}

export interface ReviewPromptInput {
  app: Pick<Application, "name" | "id" | "instructions" | "repositories" | "dir">;
  stories: Pick<Story, "key" | "summary" | "description">[];
  level: Exclude<ReviewLevel, "off">;
  branch: string;
  base: string;
  /** Repository names the pull requests cover. */
  repositories: string[];
  workspaceRoot: string;
  localWorkspace: boolean;
  /** Findings from an earlier round, so the reviewer checks they were fixed. */
  previous?: ReviewFinding[];
}

export function reviewPrompt(input: ReviewPromptInput) {
  const { app, stories, level, branch, base } = input;
  const baseFor = (name: string) => app.repositories.find((item) => item.name === name)?.baseBranch || base;
  // When the repositories have different base branches, each is named beside its checkout so the diff is taken against the right one.
  const mixed = input.repositories.some((name) => baseFor(name) !== base);
  const checkouts = input.repositories
    .map((name) => {
      const repository = app.repositories.find((item) => item.name === name);
      const where = input.localWorkspace && repository ? `${name}: ${path.join(input.workspaceRoot, repository.path)}` : name;
      return `- ${where}${mixed ? ` (base branch ${baseFor(name)})` : ""}`;
    })
    .join("\n");
  const story = stories.map((item) => `${item.key}: ${item.summary}\n${item.description || "(no description)"}`).join("\n\n");
  const criteria = criteriaOf(stories);
  return `You are a code reviewer for ${app.name}. Review the change on branch ${branch} against ${mixed ? "each repository's base branch listed below" : base}. Do not change anything.

${writingStyle("developer")}

${levelGuidance[level]}

THE STORY (what the change must do):
${story}

REPOSITORIES TO REVIEW:
${checkouts}

HOW TO LOOK:
- In each repository run: git fetch origin
- Read the change with: git diff origin/${mixed ? "<that repository's base branch>" : base}...origin/${branch}
- Read the full files around each change with: git show origin/${branch}:<path>. Do not check out a branch, edit, stash, commit, or push.
- Check every acceptance criterion of the story against the diff. Say which are not met.${
    criteria.length ? `\n- Give a verdict for each of these criteria in "criteria": met only when the diff shows it is implemented and a test or the code itself shows it works; not_met when it is missing or wrong; unclear when you cannot tell from the diff. The author's own claims are not evidence.\n${criteriaPrompt(criteria)}` : ""
  }
- Look for what the diff does to code that calls it. Search for callers when a signature, payload, or behavior changes.
- Run nothing that writes to a database or an external service.
${app.instructions?.trim() ? `\nRULES OF THIS APPLICATION (check the change against them):\n${app.instructions.trim()}\n` : ""}${reviewDesign(app)}${
    input.previous?.length
      ? `\nAN EARLIER REVIEW FOUND THESE. Check that each is fixed and report any that are not:\n${input.previous.map((finding) => `- [${finding.severity}] ${finding.repository ?? ""} ${finding.file ?? ""}${finding.line ? `:${finding.line}` : ""} ${finding.title}`).join("\n")}\n`
      : ""
  }
SEVERITY:
- blocker: breaks an acceptance criterion, security hole, data loss, crash, or broken build.
- major: a bug or gap that will bite in realistic use, or a missing test for important new logic.
- minor: maintainability, clarity, or small robustness issues.
- nit: taste. Mention at most three.
Only report problems you can point to in the diff. Do not invent problems to look thorough. If the change is good, say so and return no findings.

REPLY with a short summary, then one fenced json block and nothing after it:
\`\`\`json
{
  "summary": "two or three sentences",${criteria.length ? `
  "criteria": [{ "id": "KEY#1", "verdict": "met|not_met|unclear", "reason": "one sentence" }],` : ""}
  "findings": [
    { "severity": "blocker|major|minor|nit", "repository": "name", "file": "path", "line": 12, "title": "short", "detail": "what is wrong and why it matters", "suggestion": "how to fix it" }
  ]
}
\`\`\``;
}

const severities = new Set<string>(["blocker", "major", "minor", "nit"]);

/** The reviewer's json block, or null when the reply has none that can be read. */
export function parseReview(reply: string, knownCriteria: Array<{ id: string }> = []): { summary: string; findings: ReviewFinding[]; criteria?: CriterionVerdict[] } | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  const candidates = blocks.length ? blocks.reverse() : [reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)];
  for (const text of candidates) {
    try {
      const body = JSON.parse(text) as { summary?: unknown; findings?: unknown };
      if (!Array.isArray(body.findings)) continue;
      const findings: ReviewFinding[] = [];
      for (const item of body.findings as Array<Record<string, unknown>>) {
        const severity = String(item.severity ?? "").toLowerCase();
        if (!severities.has(severity)) continue;
        findings.push({
          severity: severity as FindingSeverity,
          repository: item.repository ? String(item.repository) : undefined,
          file: item.file ? String(item.file) : undefined,
          line: Number.isFinite(Number(item.line)) && Number(item.line) > 0 ? Number(item.line) : undefined,
          title: String(item.title ?? "").trim() || "(untitled)",
          detail: String(item.detail ?? "").trim(),
          suggestion: item.suggestion ? String(item.suggestion).trim() : undefined,
        });
      }
      const criteria = parseVerdicts((body as { criteria?: unknown }).criteria, knownCriteria);
      return { summary: String(body.summary ?? "").trim(), findings, ...(criteria.length ? { criteria } : {}) };
    } catch {
      continue;
    }
  }
  return null;
}

const verdicts = new Set<string>(["met", "not_met", "unclear"]);

function parseVerdicts(value: unknown, known: Array<{ id: string }>): CriterionVerdict[] {
  if (!Array.isArray(value)) return [];
  const result: CriterionVerdict[] = [];
  for (const item of value as Array<Record<string, unknown>>) {
    const verdict = String(item?.verdict ?? "").toLowerCase().replace(/[\s-]+/g, "_");
    const id = resolveCriterionId(item?.id, known.map((entry) => ({ id: entry.id, story: "", text: "" })));
    // A verdict about a criterion that is not in the story is dropped, so a reviewer cannot invent evidence.
    if (!id || !verdicts.has(verdict)) continue;
    if (!result.some((entry) => entry.id === id)) result.push({ id, verdict: verdict as CriterionVerdict["verdict"], reason: String(item.reason ?? "").trim() });
  }
  return result;
}

/** Verdicts from several reviewers, one per criterion. A criterion any reviewer finds not met is not met. */
export function mergeVerdicts(groups: CriterionVerdict[][]): CriterionVerdict[] {
  const rank = { not_met: 2, unclear: 1, met: 0 } as const;
  const all = groups.flat();
  const merged = new Map<string, CriterionVerdict>();
  for (const verdict of all) {
    const before = merged.get(verdict.id);
    if (!before || rank[verdict.verdict] > rank[before.verdict]) merged.set(verdict.id, verdict);
  }
  // The verdict names every reviewer who gave it.
  return [...merged.values()].map((winner) => ({
    ...winner,
    reviewer: [...new Set(all.filter((item) => item.id === winner.id && item.verdict === winner.verdict).map((item) => item.reviewer).filter(Boolean))].join(" + ") || undefined,
  }));
}

function sameFinding(left: ReviewFinding, right: ReviewFinding) {
  const key = (item: ReviewFinding) => `${item.repository ?? ""}|${item.file ?? ""}|${item.line ?? ""}|${item.title.toLowerCase()}`;
  return key(left) === key(right);
}

/** Findings from several reviewers, listed once. The higher severity wins when two reviewers raise the same one. */
export function mergeFindings(groups: ReviewFinding[][]) {
  const merged: ReviewFinding[] = [];
  for (const finding of groups.flat()) {
    const index = merged.findIndex((item) => sameFinding(item, finding));
    if (index === -1) merged.push(finding);
    else {
      const existing = merged[index];
      merged[index] = {
        ...(severityRank[finding.severity] > severityRank[existing.severity] ? finding : existing),
        reviewer: [existing.reviewer, finding.reviewer].filter((name, i, all) => name && all.indexOf(name) === i).join(" + "),
      };
    }
  }
  return merged.sort((left, right) => severityRank[right.severity] - severityRank[left.severity]);
}

export function fixPrompt(level: ReviewLevel, branch: string, blocking: ReviewFinding[]) {
  const list = blocking
    .map(
      (finding, index) =>
        `${index + 1}. [${finding.severity}] ${[finding.repository, finding.file].filter(Boolean).join("/")}${finding.line ? `:${finding.line}` : ""} ${finding.title}\n   ${finding.detail}${finding.suggestion ? `\n   Suggested: ${finding.suggestion}` : ""}`
    )
    .join("\n");
  return `A code review of branch ${branch} found problems that must be fixed before the merge (${level} review).
${list}

For each one: confirm it is real by reading the code. If it is, fix it on branch ${branch}. If you disagree, do not change the code: explain why in your reply.
Keep the fixes small and inside the files the review names. Do not refactor anything else.
Run the unit tests of every repository you change. Commit with the usual message format and push: git push origin ${branch}.
Reply with one line per finding saying what you did.\n\n${writingStyle("developer")}`;
}

export function reviewMarkdown(round: ReviewRound) {
  const outcome = round.passed ? "passed" : `${round.blocking} blocking finding${round.blocking === 1 ? "" : "s"}`;
  // agent.yaml credit_ai: false. The comment is posted on the pull request, so it does not name the reviewers or call itself automated.
  const credit = aiCredit.on();
  const lines = [credit ? `**Automated review, round ${round.round} (${round.level}, ${round.reviewers.join(" + ")}): ${outcome}**` : `**Review, round ${round.round}: ${outcome}**`, "", round.summary];
  for (const finding of round.findings) {
    const where = [finding.repository, finding.file].filter(Boolean).join("/");
    lines.push(
      "",
      `- **${finding.severity}** ${finding.title}${where ? ` (${where}${finding.line ? `:${finding.line}` : ""})` : ""}${credit && finding.reviewer ? ` — ${finding.reviewer}` : ""}`,
      ...(finding.detail ? [`  ${finding.detail}`] : []),
      ...(finding.suggestion ? [`  Suggested: ${finding.suggestion}`] : [])
    );
  }
  return lines.join("\n");
}

export interface Reviewer {
  name: string;
  /** Sends the prompt to a fresh agent session and returns its reply. */
  run: (prompt: string) => Promise<string>;
}

export interface ReviewRun {
  prompt: Omit<ReviewPromptInput, "level" | "previous">;
  level: Exclude<ReviewLevel, "off">;
  /** Reviews allowed in this attempt. Every review after the first follows a fix. */
  maxRounds: number;
  /** After the last round, have the implementing agent fix what still blocks, then go on without another review instead of stopping the run. */
  fixAfterLastRound?: boolean;
  reviewers: Reviewer[];
  /** Has the implementing agent fix the findings, commit, and push. */
  fix: (prompt: string) => Promise<void>;
  /** Posts the round on the pull requests. Failures are logged and do not stop the review. */
  comment: (markdown: string) => Promise<void>;
  previous?: ReviewState;
  save: (state: ReviewState) => void;
  log: (message: string) => void;
}

async function readReview(reviewer: Reviewer, prompt: string, known: Array<{ id: string }>) {
  const first = await reviewer.run(prompt);
  const parsed = parseReview(first, known);
  if (parsed) return parsed;
  const retry = parseReview(await reviewer.run(`${prompt}\n\nYour last reply had no readable json block. Reply again with the summary and the json block in the format above.`), known);
  if (!retry) throw new Error(`The ${reviewer.name} reviewer did not return a readable verdict twice. Check its output in the run log.`);
  return retry;
}

/** Reviews, has the fixes made, and reviews again until nothing blocks at this level or the rounds run out. Throws when something still blocks. */
export async function reviewPullRequests(run: ReviewRun): Promise<ReviewState> {
  const { level, log } = run;
  const state: ReviewState = { level, passed: false, rounds: run.previous?.rounds ? [...run.previous.rounds] : [] };
  let previous: ReviewFinding[] | undefined = state.rounds.at(-1)?.passed === false ? state.rounds.at(-1)?.findings.filter((finding) => blocksAt(level, finding.severity)) : undefined;
  let last: ReviewRound | undefined;

  for (let attempt = 1; attempt <= run.maxRounds; attempt += 1) {
    const prompt = reviewPrompt({ ...run.prompt, level, previous });
    const names = run.reviewers.map((reviewer) => reviewer.name);
    log(`Review round ${attempt} of ${run.maxRounds} (${level}) by ${names.join(" and ")}.`);
    // One after the other, so two reviewers do not write into the run log at the same time.
    const replies: Array<{ reviewer: Reviewer; review: { summary: string; findings: ReviewFinding[]; criteria?: CriterionVerdict[] } }> = [];
    const known = criteriaOf(run.prompt.stories);
    for (const reviewer of run.reviewers) replies.push({ reviewer, review: await readReview(reviewer, prompt, known) });
    const verdictList = mergeVerdicts(replies.map(({ reviewer, review }) => (review.criteria ?? []).map((verdict) => ({ ...verdict, reviewer: reviewer.name }))));
    const findings = mergeFindings(replies.map(({ reviewer, review }) => review.findings.map((finding) => ({ ...finding, reviewer: reviewer.name }))));
    const blocking = blockingFindings(level, findings);
    last = {
      round: (state.rounds.at(-1)?.round ?? 0) + 1,
      level,
      reviewers: names,
      summary: replies.map(({ reviewer, review }) => (replies.length > 1 ? `${reviewer.name}: ${review.summary}` : review.summary)).filter(Boolean).join("\n"),
      findings,
      ...(verdictList.length ? { criteria: verdictList } : {}),
      blocking: blocking.length,
      passed: blocking.length === 0,
      at: new Date().toISOString(),
    };
    state.rounds.push(last);
    state.passed = last.passed;
    run.save(state);
    await run.comment(reviewMarkdown(last)).catch((error) => log(`Could not post the review: ${error instanceof Error ? error.message : String(error)}`));
    log(last.passed ? `Review passed${findings.length ? ` with ${findings.length} non-blocking finding${findings.length === 1 ? "" : "s"}` : ""}.` : `Review found ${blocking.length} blocking finding${blocking.length === 1 ? "" : "s"}.`);
    if (last.passed) return state;
    if (attempt === run.maxRounds) {
      if (!run.fixAfterLastRound) break;
      log("Last review round: sending the findings to the implementing agent, then going on without another review.");
      await run.fix(fixPrompt(level, run.prompt.branch, blocking));
      state.fixedAfterLastRound = true;
      run.save(state);
      return state;
    }
    log("Sending the findings to the implementing agent.");
    await run.fix(fixPrompt(level, run.prompt.branch, blocking));
    previous = blocking;
  }

  throw new Error(
    `Review (${level}) still has ${last?.blocking ?? 0} blocking finding${last?.blocking === 1 ? "" : "s"} after ${run.maxRounds} round${run.maxRounds === 1 ? "" : "s"}. The findings are on the pull requests and in the run log. Fix them and resume, or re-run with a milder --review level.`
  );
}
