import { writingStyle } from "../../platform/writing/style.js";
import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";
import { Application, Story } from "../../types.js";

import { checkStory, ChecklistPolicy, defaultChecklistPolicy } from "./checklist.js";
import { writeFields } from "./fields.js";
import { IssueKind } from "./kinds.js";

/**
 * Refining a story: the story rewritten in the application's own format (title, user story, context, acceptance criteria,
 * why it matters, out of scope), from what the author wrote. Nothing is invented: what is unknown is marked TO CONFIRM.
 * Applying it replaces the title and description on the tracker, and the original is kept in a comment first.
 */
export interface Refined {
  summary: string;
  description: string;
  /** What was changed and why, one line each, so the author can see what the agent did. */
  changes: string[];
  /** Questions the author must answer, because the story did not say. Each also appears as a TO CONFIRM line in the description. */
  toConfirm: string[];
  /** For each question, what the evidence best supports, so the author can accept it with one word. Empty where there is no basis. Same length as toConfirm. */
  suggestions: string[];
  /** Questions the author handed over with "you decide": what was decided and why. They are written into the story as assumptions, for the author to review. */
  decisions: Array<{ question: string; decision: string; reason: string; default?: boolean }>;
  /** The agent's reading of the effort to build and test the story (XS to XL), its business value, and the product area it belongs to. Used to fill tracker fields. */
  size?: string;
  value?: string;
  vertical?: string;
  /** The ids of the known screens this story changes or shows, so a picture of each can be attached. Only ids the application offers. */
  screens: string[];
}

export interface FormatScore {
  passed: number;
  total: number;
  /** What the format still lacks, in the checklist's own words. */
  missing: string[];
  /** The checks that failed, by id, so a rewrite can be compared with the original. */
  failedIds: string[];
  /** How many failed checks stop the story. 0 means it passes the format check. */
  requiredFailed: number;
  /** Every check with its result, so a comment or a screen can show what is done and what is still pending. */
  checks: Array<{ id: string; label: string; passed: boolean; required: boolean }>;
}

/**
 * rewritten: the agent's rewrite is what the story should become. already_ok: the story already follows the format, so the agent was not
 * asked. held: the agent's rewrite fails a check the original passed, so it must not replace the story without a person reading it.
 */
export type RefineOutcome = "rewritten" | "already_ok" | "held";

export interface Refinement extends Refined {
  key: string;
  kind: IssueKind;
  outcome: RefineOutcome;
  before: { summary: string; description: string; score: FormatScore };
  after: FormatScore;
  /** What to put in the tracker's fields for this story, and why, when the application has a field plan. Only fields that are empty; see field-plan.ts. */
  fieldPlan?: { values: Record<string, string | number | string[]>; notes: string[] };
  /** How the story stands once this is done: the rewrite when it is applied, otherwise the story as it is. */
  final: FormatScore;
  /** Jira field values for the final text (readiness, score, what is missing), for the fields the installation named. Set by the caller. */
  fieldValues?: Record<string, string | number>;
}

export interface RefineDeps {
  agent: AgentRunners;
  app: Application;
  policy?: ChecklistPolicy;
  /** The application's format for this kind of ticket. Without one there is nothing to rewrite into. */
  template?: string;
  kind?: IssueKind;
  /** The application's own advice on writing a good ticket of this kind. */
  guide?: string[];
  /** A story that already follows the format is not sent to the agent. Default true. */
  skipIfConforming?: boolean;
  /** The most questions the author is asked in one round. Every other open point is decided by the agent as a stated assumption. Default 3. */
  maxQuestions?: number;
  /** Decisions already made for this epic or application (by the author or the agent), which are applied and never asked again. */
  settled?: Array<{ question: string; decision: string }>;
  /** The screens the application offers pictures of. The rewrite names the ones the story touches. */
  screens?: Array<{ id: string; name: string; about: string }>;
  /** The sizes and product areas the rewrite may choose from, so tracker fields can be filled. */
  sizing?: Array<{ size: string; about: string }>;
  verticals?: Array<{ name: string; about: string }>;
  log: (message: string) => void;
}

export function refinePrompt(app: Pick<Application, "name" | "instructions" | "repositories">, story: Pick<Story, "key" | "summary" | "description" | "comments">, template: string, kind: IssueKind = "story", guide: string[] = [], options: { maxQuestions?: number; settled?: Array<{ question: string; decision: string }>; screens?: Array<{ id: string; name: string; about: string }>; sizing?: Array<{ size: string; about: string }>; verticals?: Array<{ name: string; about: string }> } = {}) {
  const maxQuestions = options.maxQuestions ?? 3;
  const repos = app.repositories.map((repo) => `- ${repo.name} (${repo.stack}): ${repo.role}`).join("\n");
  return `You are a senior business analyst for ${app.name}. You rewrite one ${kind} so that it follows the team's format and a developer can build it without guessing. You change nothing in any system: you only return text.

${writingStyle("analyst")}

THE ${kind.toUpperCase()} ${story.key}
TITLE: ${story.summary}
DESCRIPTION:
${story.description || "(empty)"}

COMMENTS (decisions made after the description was written):
${story.comments.join("\n---\n") || "(none)"}

REPOSITORIES (read-only; read them only to name real screens, routes or modules, and only when it helps):
${repos}
${app.instructions?.trim() ? `\nRULES OF THIS APPLICATION:\n${app.instructions.trim()}\n` : ""}${guide.length ? `\nHOW THIS TEAM WRITES A GOOD ${kind.toUpperCase()}:\n${guide.map((line) => `- ${line}`).join("\n")}\n` : ""}
${options.settled?.length ? `SETTLED ALREADY for this work (apply these where they fit, and never ask them again):\n${options.settled.map((item) => `- ${item.question} -> ${item.decision}`).join("\n")}\n\n` : ""}${options.sizing?.length ? `SIZES (the effort for a developer to build and test the story, not to write it):\n${options.sizing.map((item) => `- ${item.size}${item.about ? `: ${item.about}` : ""}`).join("\n")}\n\n` : ""}${options.verticals?.length ? `PRODUCT AREAS (the tracker's own list):\n${options.verticals.map((item) => `- ${item.name}${item.about ? `: ${item.about}` : ""}`).join("\n")}\n\n` : ""}${options.screens?.length ? `KNOWN SCREENS (a picture of the current screen is attached to the story, so a reader sees which screen it changes):\n${options.screens.map((item) => `- ${item.id}: ${item.name}${item.about ? `. ${item.about}` : ""}`).join("\n")}\n\n` : ""}THE FORMAT (keep these headings, in this order):
<story_format>
${template}
</story_format>

RULES:
1. The title is one line that says what changes and for whom. Follow the title rule in the team's guidance above. If there is none, start it with the person it is for, for example "Customer sees ...". No ticket numbers, no "As a".
2. "User story" is one sentence: "As a <role>, I want <capability>, so that <outcome>." The role must be one that exists in the product.
3. Acceptance criteria are one observable outcome each, which a tester can see pass or fail, with the exact text, value or number where it matters. Add the unhappy case and the role rule only when the author's text or a comment supports them. Do not write "etc.", "appropriately", "user friendly" or "fast".
4. Use only what the author wrote, what the comments settled, and code you read. Never fill a gap with a guess. Where something is unknown, write "TO CONFIRM: <the question>" in its place, and list the same question in toConfirm. If a comment answers an earlier "TO CONFIRM" question, use the answer in the right place and leave that line out. Only questions that are still open stay in the description and in toConfirm. An answer may be numbered ("1. ...", "Answer: ...") to match the numbered questions in an earlier comment; match them by the number and by the question's words. A reply such as "ok", "yes" or "agreed" accepts the suggestion given for a question: for the number it follows ("1 ok"), or for every question when it has no number. "1 ok, 2 Profile" accepts the first suggestion and answers the second.
9. The author may hand a question to you: "you decide", "your call", "up to you", "decide" or "Answer: you decide". With a number ("2 you decide") it is that question. With no number it is every question that is still open (together with "ok", it means: accept the suggestions where there are any, and decide the rest). Decide it yourself: use your own suggestion where you gave one, otherwise the safest choice that fits how the product already behaves and the code you read. Write the decision into the story as if it were settled, and list it under an extra heading "## Assumptions" after "Out of scope", one bullet per decision in the form "Decided: <what>. Reason: <why>.", so the author can see it and change it. List each one in decisions too, and remove it from toConfirm. Never decide a question about who may see or change data, permissions, payments, or deleting data: keep that one as a TO CONFIRM question even when told to decide, and say in changes that it was kept for a person.
${options.sizing?.length ? `12. Fill size with one of the SIZES for this story, value with your reading of its business value from what the story says (high, medium or low; unclear when it does not say who benefits or why), and vertical with the name of the one PRODUCT AREA the story clearly belongs to, or an empty string when it is not clear. Never invent a size or an area.\n` : ""}${options.screens?.length ? "11. If the story changes or shows one of the KNOWN SCREENS, list its id in screens (at most 3). Use only ids from that list, never invent one, and leave screens empty when the story has no screen (a backend, API or data change).\n" : ""}10. Ask as little as you can. Ask only what blocks a correct build: a wrong guess would mean doing the work again, or it concerns who may see or change data, permissions, payments, or deleting data. Everything else, decide yourself using the safest choice that fits how the product already behaves and the code you read: write it into the story as settled, list it under "## Assumptions" as "Decided: <what>. Reason: <why>.", and put it in decisions with "default": true. Ask at most ${maxQuestions} questions, and order toConfirm by how much each blocks the build, most first. Never ask what a comment, an earlier answer or the settled list already answers, and never reword and ask again a question that was answered or decided. In a later round ask only about what is still open or is newly raised by an answer.
8. For each open question give a suggestion only when something supports it: code you read, how the product already behaves, or a comment. Say the reason in a few words. A suggestion is a proposal for the author to accept or change, never a decision: the description keeps the question as TO CONFIRM. Write each suggestion as the answer itself, short and ready to be used word for word if the author says "ok" ("Use #5, the next free hash number"), never as advice ("Consider...", "Maybe...", "You could...").
5. Keep the author's wording and meaning. Do not widen the scope, and do not drop anything the author asked for.
6. Keep a "Target branch:" line only if the author wrote one, with the same branch. Never add one.
7. Plain markdown: the headings above, "-" lists, backticks for code names. No tables, no emoji.
13. Make the story readable by a business person. Put the business reason under "Why it matters" only from what the author or a comment wrote (if the format has that section and nothing says why, leave it out and list the missing reason in toConfirm). Take repositories, code names (routes, collections, files, functions, queues) and any branch, pull request or deploy instruction out of the story: say the same thing in business words (what the person sees or what the business gets), keep every fact, and write no text in code format at all: not a field name, a value such as HIGH or an API term, but the label a person sees (\"risk level: High\"), and list in changes each instruction you took out so the author can use the matching label or field. Drop ticket numbers, edit history and dates of past edits from the text, and explain abbreviations. Keep every fact: moving or shortening is allowed, deleting a requirement is not.

REPLY with one fenced json block and nothing after it:
\`\`\`json
{
  "summary": "the title",
  "description": "the whole description in the format above, as markdown",
  "changes": ["what you changed and why, one line each"],
  "toConfirm": [{ "question": "each question the author must answer", "suggestion": "what the evidence best supports, in one short sentence with the reason, or an empty string when nothing supports an answer" }],
  "decisions": [{ "question": "a question the author handed to you", "decision": "what you decided", "reason": "why, in a few words" }]${options.screens?.length ? `,
  "screens": ["the id of each known screen this story changes or shows"]` : ""}${options.sizing?.length ? `,
  "size": "one of the SIZES", "value": "high, medium, low or unclear", "vertical": "a PRODUCT AREA or an empty string"` : ""}
}
\`\`\``;
}

function list(value: unknown) {
  return Array.isArray(value) ? value.map((item) => String(item ?? "").trim()).filter(Boolean) : [];
}

/** The refiner's json block, or null when it has none that can be read or the rewrite is empty. */
export function parseRefined(reply: string): Refined | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  const candidates = blocks.length ? blocks.reverse() : [reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)];
  for (const text of candidates) {
    try {
      const body = JSON.parse(text) as Record<string, unknown>;
      const summary = String(body?.summary ?? "").replace(/\s+/g, " ").trim();
      const description = String(body?.description ?? "").trim();
      if (!summary || !description) continue;
      // A question is a string, or an object with the question and a suggested answer.
      const asked = (Array.isArray(body.toConfirm) ? body.toConfirm : []).map((item) => (typeof item === "string" ? { question: item, suggestion: "" } : { question: String((item as Record<string, unknown>)?.question ?? ""), suggestion: String((item as Record<string, unknown>)?.suggestion ?? "") })).map((item) => ({ question: item.question.trim(), suggestion: item.suggestion.trim() })).filter((item) => item.question);
      const decisions = (Array.isArray(body.decisions) ? body.decisions : [])
        .map((item) => ({ question: String((item as Record<string, unknown>)?.question ?? "").trim(), decision: String((item as Record<string, unknown>)?.decision ?? "").trim(), reason: String((item as Record<string, unknown>)?.reason ?? "").trim(), ...((item as Record<string, unknown>)?.default === true ? { default: true } : {}) }))
        .filter((item) => item.question && item.decision);
      return { summary, description, changes: list(body.changes), toConfirm: asked.map((item) => item.question), suggestions: asked.map((item) => item.suggestion), decisions, screens: list(body.screens).map((item) => item.toLowerCase()), ...(/^(XS|S|M|L|XL)$/i.test(String(body.size ?? "").trim()) ? { size: String(body.size).trim().toUpperCase() } : {}), ...(/^(high|medium|low|unclear)$/i.test(String(body.value ?? "").trim()) ? { value: String(body.value).trim().toLowerCase() } : {}), ...(String(body.vertical ?? "").trim() ? { vertical: String(body.vertical).trim() } : {}) };
    } catch {
      continue;
    }
  }
  return null;
}

/** How well a title and description follow the application's format, by the same checks grooming uses. Free: no agent is involved. */
export function formatScore(story: Pick<Story, "summary" | "description">, policy: ChecklistPolicy, kind: IssueKind): FormatScore {
  const checks = checkStory(story, policy, kind);
  const failed = checks.filter((check) => !check.passed);
  return {
    passed: checks.length - failed.length,
    total: checks.length,
    missing: failed.map((check) => check.detail || check.label),
    failedIds: failed.map((check) => check.id),
    requiredFailed: failed.filter((check) => check.required).length,
    checks: checks.map((check) => ({ id: check.id, label: check.label, passed: check.passed, required: check.required })),
  };
}

/** Whether the rewrite fails a check the original passed. Questions left open (placeholders) are expected in a rewrite and do not count. */
export function regressed(before: FormatScore, after: FormatScore) {
  return after.failedIds.some((id) => id !== "placeholders" && !before.failedIds.includes(id));
}

async function ask(deps: RefineDeps, prompt: string) {
  const launched = await deps.agent.launch(deps.app, prompt, "grooming");
  const snapshot = await deps.agent.waitForRun(launched.agentId, launched.runId);
  if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
  return snapshot.result ?? "";
}

/** Rewrites one story in the application's format. Changes nothing on the tracker. Throws when the agent gives nothing usable twice. */
export async function refineStory(deps: RefineDeps, story: Story): Promise<Refinement> {
  if (!deps.template) throw new Error(`${deps.app.name} has no story format (templates/jira-story.md), so there is nothing to refine the story into.`);
  const kind = deps.kind ?? "story";
  const policy = deps.policy ?? defaultChecklistPolicy;
  const before = { summary: story.summary, description: story.description, score: formatScore(story, policy, kind) };
  // Nothing to fix: no agent session, no tokens, and the author's own text stays exactly as it is.
  if (deps.skipIfConforming !== false && before.score.failedIds.length === 0) {
    deps.log(`Refined ${story.key}: it already follows the format, so the agent was not asked.`);
    return { key: story.key, kind, outcome: "already_ok", summary: story.summary, description: story.description, changes: [], toConfirm: [], suggestions: [], decisions: [], screens: [], before, after: before.score, final: before.score };
  }
  const maxQuestions = Math.max(1, deps.maxQuestions ?? 3);
  const prompt = refinePrompt(deps.app, story, deps.template, kind, deps.guide, { maxQuestions, settled: deps.settled, screens: deps.screens, sizing: deps.sizing, verticals: deps.verticals });
  let refined = parseRefined(await ask(deps, prompt));
  if (!refined) refined = parseRefined(await ask(deps, `${prompt}\n\nYour last reply had no readable json block with a title and a description. Reply again with only the json block.`));
  if (!refined) throw new Error("The agent did not return a rewritten story twice.");
  // Too many questions is what makes people give up on a story. Once, the agent is asked to keep the ones that really block and decide the rest.
  if (refined.toConfirm.length > maxQuestions) {
    deps.log(`Refined ${story.key}: ${refined.toConfirm.length} questions is more than ${maxQuestions}. Asking the agent to decide the less important ones.`);
    const fewer = parseRefined(await ask(deps, `${prompt}\n\nYour last reply asked ${refined.toConfirm.length} questions. The author is asked at most ${maxQuestions}. Keep only the ${maxQuestions} that most block a correct build, or that concern who may see or change data, permissions, payments or deleting data. Decide every other one yourself: write it into the story under "## Assumptions" and list it in decisions with "default": true. Reply with the whole json block again.`));
    if (fewer && fewer.toConfirm.length < refined.toConfirm.length) refined = fewer;
  }
  deps.log(`Refined ${story.key}: ${refined.changes.length} change${refined.changes.length === 1 ? "" : "s"}, ${refined.toConfirm.length} to confirm.`);
  const after = formatScore({ summary: refined.summary, description: refined.description }, policy, kind);
  const outcome: RefineOutcome = regressed(before.score, after) ? "held" : "rewritten";
  if (outcome === "held") deps.log(`Refined ${story.key}: the rewrite fails a check the original passed (${after.failedIds.filter((id) => !before.score.failedIds.includes(id)).join(", ")}), so it is not applied.`);
  // Only screens the application offers: an id the agent made up is dropped.
  const known = new Set((deps.screens ?? []).map((item) => item.id));
  return { key: story.key, kind, outcome, ...refined, screens: [...new Set(refined.screens.filter((id) => known.has(id)))].slice(0, 3), before, after, final: outcome === "rewritten" ? after : before.score };
}

/** The comment that keeps the story as it was, so applying a refinement never loses the author's own words. */
export function originalComment(story: Pick<Story, "key" | "summary" | "description">, productName: string) {
  return [`${productName} is about to rewrite this story in the team's format. This is the story as it was, kept here so nothing is lost.`, "", `**Title:** ${story.summary}`, "", "**Description:**", "", literal(story.description)].join("\n");
}

/** The comment that says what the refinement did and what the author still has to answer. */
/** One square per check, green for done and white for pending, so what is left can be counted at a glance. Emoji, because a comment cannot draw a bar. */
export function progressBar(passed: number, total: number) {
  const width = Math.max(1, Math.min(12, total));
  const filled = total > 0 ? Math.max(0, Math.min(width, Math.round((passed / total) * width))) : 0;
  return "🟩".repeat(filled) + "⬜".repeat(width - filled);
}

/** What a check that is not done means to the author, in words. The open-questions check says how many are left. */
function pendingText(check: FormatScore["checks"][number], openQuestions?: number) {
  if (check.id === "placeholders") return `Answer the open questions${openQuestions ? ` (${openQuestions} left, marked TO CONFIRM)` : " (marked TO CONFIRM)"}`;
  return check.label;
}

/** What is still to do, and what is done, as markdown a tracker comment shows as a list. */
export function checklistMarkdown(score: FormatScore, options: { openQuestions?: number } = {}) {
  const pending = score.checks.filter((check) => !check.passed);
  const done = score.checks.filter((check) => check.passed);
  const lines: string[] = [];
  if (pending.length) lines.push("**Still to do**", ...pending.map((check) => `- ${check.required ? "❌" : "⚠️"} ${pendingText(check, options.openQuestions)}${check.required ? "" : " (advisory)"}`));
  if (done.length) lines.push(...(lines.length ? [""] : []), `**Done:** ${done.map((check) => `✅ ${check.label}`).join("  ·  ")}`);
  return lines.join("\n");
}

/**
 * The top of every refine comment: whether the story passes the format check, a bar with one square per check, and what is still to do.
 * With a "before" it says how far the story came.
 */
export function verdictLine(score: FormatScore, before?: FormatScore, options: { openQuestions?: number } = {}) {
  const passed = score.requiredFailed === 0;
  const was = before && before.passed !== score.passed ? ` (was ${before.passed})` : "";
  return [
    `**Format check: ${passed ? "PASSED" : "NOT YET"}** · ${score.passed} of ${score.total} done${was}`,
    progressBar(score.passed, score.total),
    ...(passed ? [] : [`${score.requiredFailed} required ${score.requiredFailed === 1 ? "check is" : "checks are"} still open, so the story is not ready to build.`]),
    ...(score.checks?.length ? ["", checklistMarkdown(score, options)] : []),
  ].join("\n");
}

/** Posts a comment written in markdown, shown with headings, lists and bold where the tracker can; otherwise as the plain text. */
export async function postComment(tracker: Partial<Pick<IssueTracker, "addComment" | "addRichComment">>, key: string, markdown: string) {
  if (tracker.addRichComment) return tracker.addRichComment(key, markdown);
  if (!tracker.addComment) throw new Error("This tracker cannot add a comment.");
  return tracker.addComment(key, markdown);
}

/** The answers a person gave to the open questions, as one comment the next rewrite reads. The question is repeated with each answer, so none can be mixed up. */
export function answersComment(answers: Array<{ question: string; answer: string }>) {
  const given = answers.map((item) => ({ question: item.question.trim(), answer: item.answer.trim() })).filter((item) => item.question && item.answer);
  return ["Answers to the open questions:", "", ...given.flatMap((item, index) => [`**${index + 1}. ${item.question}**`, `Answer: ${item.answer}`, ""])].join("\n").trim();
}

/** What to post when the story already follows the format and nothing was changed. */
export function alreadyOkComment(result: Refinement, productName: string) {
  return [verdictLine(result.final), "", `${productName} checked this story against the team's format. It already follows it, so nothing was changed and the agent was not asked to rewrite it.`].join("\n");
}

/** A description in a code block, kept exactly as it is: nothing in it is turned into formatting. */
function literal(text: string) {
  return ["```", (text || "(empty)").replace(/```/g, "'''"), "```"].join("\n");
}

/** What to post when the agent's rewrite was not applied because it scored worse than the original. The rewrite is shown so a person can use what is good in it. */
export function heldComment(result: Refinement, productName: string) {
  const worse = result.after.failedIds.filter((id) => !result.before.score.failedIds.includes(id));
  return [
    verdictLine(result.final, undefined, { openQuestions: result.toConfirm.length }),
    "",
    `${productName} wrote a new version of this story but did not apply it: it fails ${worse.length === 1 ? "a check" : "checks"} the current story passes (${worse.join(", ")}). The story was not changed. Here is the version, for you to read and copy from if it helps.`,
    "",
    `**Title:** ${result.summary}`,
    "",
    literal(result.description),
  ].join("\n");
}

export function refinedComment(result: Refinement, productName: string, options: { label?: string; movedTo?: string; autoAnswer?: boolean; fieldNotes?: string[] } = {}) {
  const lines = [verdictLine(result.final, result.before.score, { openQuestions: result.toConfirm.length }), "", `${productName} rewrote this story in the team's format. The title and description above are the new ones; the original is in the comment before this one.`];
  if (result.changes.length) lines.push("", "### What changed", ...result.changes.map((item) => `- ${item}`));
  if (result.decisions.length) lines.push("", `### Decided for you (${result.decisions.length})`, "These are written into the story under Assumptions. Change any that are wrong.", ...result.decisions.map((item) => `- **${item.question}** Decided: ${item.decision}${item.reason ? ` Reason: ${item.reason}` : ""}${item.default ? " (not asked: it does not block the build)" : ""}`));
  if (options.fieldNotes?.length) lines.push("", "### Fields filled", "Only empty fields are filled. Change any that are wrong.", ...options.fieldNotes.map((item) => `- ${item}`));
  if (result.toConfirm.length) {
    const suggested = result.suggestions.some(Boolean);
    lines.push("", `### ${result.toConfirm.length} ${result.toConfirm.length === 1 ? "question is" : "questions are"} still open`);
    result.toConfirm.forEach((item, index) => lines.push(`${index + 1}. **${item}**${result.suggestions[index] ? ` Suggested: ${result.suggestions[index]}` : ""}`));
    if (options.movedTo) lines.push("", `The story was moved to ${options.movedTo} until they are answered.`);
    lines.push("", "### How to answer", "Reply to this comment. You do not have to answer them all:", ...(suggested ? ["- **ok** accepts every suggestion"] : []), "- **you decide** leaves every open question to the agent", `- or one line per question, such as ${suggested ? "1 ok, " : ""}2 you decide, 3 your own answer`);
    lines.push("", options.autoAnswer ? "The agent picks up your reply within about a minute and rewrites the story with your answers. You can also answer in the agent console under Refine story. Questions about who may see or change data always stay with you." : `Then put the label ${options.label ?? "refine-story"} back on the story and the agent rewrites it with your answers. You can also answer in the agent console under Refine story. Questions about who may see or change data always stay with you.`);
  } else lines.push("", "Nothing was left open. Move the story to AI Implementation when you want it built.");
  return lines.join("\n");
}

/**
 * Writes the refinement to the tracker: the original first (as a comment), then the new title and description, then what changed.
 * If the original cannot be saved, the story is not touched.
 */
export async function applyRefinement(
  tracker: Pick<IssueTracker, "addComment" | "rewriteIssue" | "addRichComment"> & Partial<Pick<IssueTracker, "transitionTo">>,
  original: Pick<Story, "key" | "summary" | "description">,
  text: { summary: string; description: string },
  result: Refinement,
  productName: string,
  options: { label?: string; needsInfoStatus?: string; autoAnswer?: boolean; fieldNotes?: string[]; log?: (message: string) => void } = {}
) {
  if (!tracker.rewriteIssue) throw new Error("This tracker cannot rewrite a story.");
  await postComment(tracker, original.key, originalComment(original, productName));
  await tracker.rewriteIssue(original.key, { summary: text.summary, markdown: text.description });
  // A story with questions left is not ready to build: it goes to the status that asks its author for information. A workflow that does
  // not allow the move leaves the story where it was, and the comment then does not claim it moved.
  let movedTo: string | undefined;
  if (result.toConfirm.length > 0 && options.needsInfoStatus && tracker.transitionTo) {
    try {
      await tracker.transitionTo(original.key, options.needsInfoStatus);
      movedTo = options.needsInfoStatus;
    } catch (error) {
      options.log?.(`Refine ${original.key}: could not move it to ${options.needsInfoStatus}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await postComment(tracker, original.key, refinedComment(result, productName, { label: options.label, movedTo, autoAnswer: options.autoAnswer, fieldNotes: options.fieldNotes }));
  return { movedTo };
}

/**
 * Makes the result visible on the story itself: the passed label goes on a story that passes the format check and comes off one that does not,
 * and the readiness fields hold the final result. A tracker that cannot do one of these is skipped; nothing here ever fails a refinement.
 */
export async function recordFormat(
  tracker: Partial<Pick<IssueTracker, "addLabel" | "removeLabel" | "setFields">>,
  key: string,
  result: Pick<Refinement, "final" | "fieldValues">,
  options: { passedLabel?: string; log?: (message: string) => void } = {}
) {
  const log = options.log ?? (() => {});
  if (options.passedLabel) {
    try {
      if (result.final.requiredFailed === 0) await tracker.addLabel?.(key, options.passedLabel);
      else await tracker.removeLabel?.(key, options.passedLabel);
    } catch (error) {
      log(`Refine ${key}: could not update the ${options.passedLabel} label: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  await writeFields(tracker, key, result.fieldValues ?? {}, log);
}

/** Whether a comment is one the agent wrote itself (its refine notes and the answers the console posts), as opposed to something a person wrote. */
export function isAgentComment(text: string, productName: string) {
  // A comment shown with formatting may still carry its marks (#, *, _) in front of the first words.
  const first = (text.trim().split("\n")[0] ?? "").replace(/^[#*_>\s-]+/, "");
  return first.startsWith(productName) || first.startsWith("Format check:") || first.startsWith("Answers to the open questions");
}
