import type { ScmProvider } from "../../connectors/scm/types.js";

import { PostRecord, PrIssue, PrReviewRecord, verdictLabel } from "./report.js";
import type { PrReviewStore } from "./store.js";

/** What a person chose to post from a finished review. Anything not named is not posted. */
export interface PostSelection {
  /** Positions in the report's issue list. */
  issues?: number[];
  /** Positions in its questions for the author. */
  questions?: number[];
  /** Include the rating line and the summary, as the first comment. */
  summary?: boolean;
  /** The person's own words, at the top. */
  note?: string;
  /** single: one comment holding everything chosen. separate (the default): a comment for each finding, on its line where the host can. */
  mode?: "single" | "separate";
  /** Replacement text for an item (keyed issue:2 or question:0), so a finding can be reworded before it is posted. */
  edits?: Record<string, string>;
  /** Post an item again that was posted before. */
  repost?: boolean;
}

export interface PlannedComment {
  /** The items it carries, such as issue:2. */
  items: string[];
  markdown: string;
  /** Where on the diff it goes, when it is about one line. */
  anchor?: { path: string; line: number };
}

export const maxEditLength = 4000;

/** The words of one finding, as they would be posted unless the person changes them: what is wrong and what to do, as a reviewer writes it. */
export function issueText(issue: PrIssue) {
  return `${issue.detail || issue.title}${issue.suggestion ? `\n\n${issue.suggestion}` : ""}`;
}

/** Default text for everything that can be chosen, for the console to show and let a person edit. */
export function defaultTexts(record: PrReviewRecord): Record<string, string> {
  const out: Record<string, string> = {};
  (record.report?.issues ?? []).forEach((issue, index) => (out[`issue:${index}`] = issueText(issue)));
  (record.report?.questions ?? []).forEach((question, index) => (out[`question:${index}`] = question));
  return out;
}

/** Items already posted by an earlier, successful post. */
export function postedItems(record: PrReviewRecord): string[] {
  return [...new Set((record.posts ?? []).filter((post) => post.ok).flatMap((post) => post.items))];
}

const where = (issue: PrIssue) => (issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ""}` : "");

/**
 * The comments a selection would make. It posts nothing, so the console can show exactly what will go out. A mistake in the
 * selection is an error: an empty choice, a position that does not exist, or a finding that was already posted.
 */
export function planComments(record: PrReviewRecord, selection: PostSelection): PlannedComment[] {
  const report = record.report;
  if (!report || !record.rating) throw new Error("This review has no report to post from.");
  const issues = [...new Set(selection.issues ?? [])];
  const questions = [...new Set(selection.questions ?? [])];
  for (const index of issues) if (!Number.isInteger(index) || index < 0 || index >= report.issues.length) throw new Error(`The review has no issue number ${index + 1}.`);
  for (const index of questions) if (!Number.isInteger(index) || index < 0 || index >= report.questions.length) throw new Error(`The review has no question number ${index + 1}.`);
  const note = (selection.note ?? "").trim().slice(0, 2000);
  if (issues.length + questions.length === 0 && !selection.summary && !note) throw new Error("Choose at least one finding, question, or the summary to post.");

  const ids = [...issues.map((index) => `issue:${index}`), ...questions.map((index) => `question:${index}`)];
  const already = new Set(postedItems(record));
  const repeated = ids.filter((id) => already.has(id));
  if (repeated.length && !selection.repost) throw new Error(`Already posted: ${repeated.map((id) => (id.startsWith("issue:") ? `issue ${Number(id.slice(6)) + 1}` : `question ${Number(id.slice(9)) + 1}`)).join(", ")}. Choose repost to post them again.`);

  const defaults = defaultTexts(record);
  const text = (id: string) => {
    const edited = selection.edits?.[id]?.trim();
    if (edited !== undefined && edited !== "") return edited.slice(0, maxEditLength);
    return defaults[id];
  };

  const rating = record.rating;
  const head: string[] = [];
  if (note) head.push(note);
  if (selection.summary) {
    head.push(`**Rating: ${rating.score}/100 (${rating.label})** · **${verdictLabel(rating.verdict)}**${rating.profile ? ` · reviewed as ${rating.profile.label}` : ""}`, "", report.summary);
  }

  // Comments are addressed to the author, so they are notified.
  const tag = record.pr?.mention ? `${record.pr.mention} ` : "";
  const mode = selection.mode ?? "separate";
  const comments: PlannedComment[] = [];
  if (mode === "single") {
    const body: string[] = [];
    if (tag) body.push(tag.trim());
    if (head.length) body.push(head.join("\n"));
    if (issues.length) {
      body.push(`### Findings (${issues.length})`);
      for (const index of issues) {
        const place = where(report.issues[index]);
        body.push(`${place ? `**${place}**\n` : ""}${text(`issue:${index}`)}`);
      }
    }
    if (questions.length) body.push(`### Questions`, ...questions.map((index) => `- ${text(`question:${index}`).replace(/\n+/g, " ")}`));
    comments.push({ items: [...(selection.summary ? ["summary"] : []), ...ids], markdown: body.join("\n\n") });
  } else {
    if (head.length) comments.push({ items: selection.summary ? ["summary"] : [], markdown: `${tag}${head.join("\n")}` });
    for (const index of issues) {
      const issue = report.issues[index];
      const anchor = issue.file && issue.line ? { path: issue.file, line: issue.line } : undefined;
      // Without a line the place is part of the words; with one, the host puts the comment there (or says where, if it cannot).
      const place = issue.file && !issue.line ? `**${where(issue)}**\n\n` : "";
      comments.push({ items: [`issue:${index}`], markdown: `${place}${tag}${text(`issue:${index}`)}`, ...(anchor ? { anchor } : {}) });
    }
    if (questions.length) comments.push({ items: questions.map((index) => `question:${index}`), markdown: `${tag}${questions.length === 1 ? text(`question:${questions[0]}`) : questions.map((index) => `- ${text(`question:${index}`).replace(/\n+/g, " ")}`).join("\n")}` });
  }
  return comments;
}

export interface PostDeps {
  scm: ScmProvider;
  store: PrReviewStore;
  /** Who is posting: a sign-in email, "token" or "console". */
  by: string;
  log?: (message: string) => void;
}

/**
 * Posts the chosen comments and records what happened. A comment that fails does not stop the others; the record says
 * which went through, so only those items count as posted and the rest can be tried again.
 */
export async function postComments(deps: PostDeps, record: PrReviewRecord, selection: PostSelection): Promise<PostRecord> {
  if (!deps.scm.commentOnPullRequest) throw new Error(`Commenting is not supported for ${deps.scm.label} yet.`);
  const planned = planComments(record, selection);
  const done: string[] = [];
  let inline = 0;
  let made = 0;
  const failures: string[] = [];
  for (const comment of planned) {
    try {
      const result = await deps.scm.commentOnPullRequest(record.target.url, comment.markdown, comment.anchor);
      made += 1;
      if (result && result.inline) inline += 1;
      done.push(...comment.items);
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  const post: PostRecord = {
    at: new Date().toISOString(),
    by: deps.by,
    items: done,
    comments: made,
    inline,
    failed: failures.length,
    ok: made > 0,
    message: failures.length ? `${made} of ${planned.length} posted. ${failures[0]}` : `Posted ${made} comment${made === 1 ? "" : "s"} on ${record.target.url}${inline ? ` (${inline} on a line of the diff)` : ""}.`,
  };
  // A partly failed post still records what went through, so those items are not posted again by mistake.
  record.posts = [...(record.posts ?? []), post];
  deps.store.save(record);
  deps.log?.(`${record.target.repository} #${record.target.id}: ${post.message} (by ${deps.by})`);
  return post;
}

const numbers = (value: unknown, what: string) => {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.some((item) => !Number.isInteger(item))) throw new Error(`${what} must be a list of positions, such as [0, 2].`);
  return value as number[];
};

/** A selection from a request body, checked for shape. Which positions exist is checked when the comments are planned. */
export function selectionFrom(body: Record<string, unknown>): PostSelection {
  const mode = body.mode === undefined ? "separate" : String(body.mode);
  if (mode !== "single" && mode !== "separate") throw new Error('mode must be "single" or "separate".');
  const edits: Record<string, string> = {};
  if (body.edits !== undefined) {
    if (!body.edits || typeof body.edits !== "object" || Array.isArray(body.edits)) throw new Error("edits must be an object such as { \"issue:0\": \"new text\" }.");
    for (const [key, value] of Object.entries(body.edits as Record<string, unknown>)) {
      if (!/^(issue|question):\d+$/.test(key)) throw new Error(`"${key}" is not something that can be edited. Use issue:<n> or question:<n>.`);
      edits[key] = String(value ?? "");
    }
  }
  return { issues: numbers(body.issues, "issues"), questions: numbers(body.questions, "questions"), summary: body.summary === true, note: String(body.note ?? ""), mode, edits, repost: body.repost === true };
}
