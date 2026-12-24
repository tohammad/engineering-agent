import { FindingSeverity } from "../../types.js";

import type { PrIssue, PrReport, Verdict } from "./report.js";

/** Who gave an opinion, as a person would call them: the engine ("Claude", "Cursor"), or the account when both are the same engine. */
export interface Reviewer {
  account: string;
  engine: string;
  label: string;
}

export function reviewerLabels(first: { id: string; engine: string }, second: { id: string; engine: string }) {
  const name = (engine: string) => (engine === "claude" ? "Claude" : engine === "cursor" ? "Cursor" : engine);
  const same = first.engine === second.engine;
  return { first: same ? first.id : name(first.engine), second: same ? second.id : name(second.engine) };
}

const stop = new Set(["the", "and", "for", "with", "that", "this", "from", "when", "are", "not", "its", "has", "have", "can", "will", "should", "into", "than", "then", "they", "also", "but", "was", "were", "does", "did", "any", "all", "one", "out", "use", "used", "using"]);
const words = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9_]{3,}/g) ?? []).filter((word) => !stop.has(word)));

/** How alike two sets of words are, from 0 to 1. */
export function overlap(a: string, b: string) {
  const left = words(a);
  const right = words(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

/**
 * Whether two findings are the same problem. On the same file they must be close (within five lines) or describe the same
 * thing in their words; with no file to go by, they must be in the same area and describe it alike.
 */
export function sameIssue(a: PrIssue, b: PrIssue): number {
  const alike = overlap(`${a.title} ${a.detail}`, `${b.title} ${b.detail}`);
  if (a.file && b.file) {
    if (a.file !== b.file) return 0;
    const near = a.line !== undefined && b.line !== undefined && Math.abs(a.line - b.line) <= 5;
    return near ? Math.max(0.5, alike) + 0.5 : alike >= 0.3 ? alike : 0;
  }
  return a.category === b.category && alike >= 0.45 ? alike : 0;
}

const rank: Record<FindingSeverity, number> = { blocker: 3, major: 2, minor: 1, nit: 0 };
const verdictRank: Record<Verdict, number> = { approve: 0, approve_with_comments: 1, request_changes: 2 };

export interface Comparison {
  /** Found by both, with where each is in its own report. */
  agreed: Array<{ first: number; second: number; firstSeverity: FindingSeverity; secondSeverity: FindingSeverity }>;
  onlyFirst: number[];
  onlySecond: number[];
  /** Pairs where the two disagree about how serious it is, by more than one step. */
  severityGaps: Array<{ first: number; second: number }>;
  verdicts: { first: Verdict; second: Verdict; same: boolean; stricter: Verdict };
  /** Per dimension, how far apart the two scores are (second minus first), for those both gave. */
  scoreGaps: Partial<Record<string, number>>;
}

/** What the two reviewers found in common and apart. One finding of one is matched with at most one of the other. */
export function compareReports(first: PrReport, second: PrReport): Comparison {
  const candidates: Array<{ i: number; j: number; score: number }> = [];
  first.issues.forEach((a, i) => second.issues.forEach((b, j) => {
    const score = sameIssue(a, b);
    if (score > 0) candidates.push({ i, j, score });
  }));
  candidates.sort((x, y) => y.score - x.score);
  const usedFirst = new Set<number>();
  const usedSecond = new Set<number>();
  const agreed: Comparison["agreed"] = [];
  for (const { i, j } of candidates) {
    if (usedFirst.has(i) || usedSecond.has(j)) continue;
    usedFirst.add(i);
    usedSecond.add(j);
    agreed.push({ first: i, second: j, firstSeverity: first.issues[i].severity, secondSeverity: second.issues[j].severity });
  }
  agreed.sort((a, b) => a.first - b.first);
  const scoreGaps: Comparison["scoreGaps"] = {};
  for (const [dimension, value] of Object.entries(first.scores)) {
    const other = (second.scores as Record<string, number | undefined>)[dimension];
    if (other !== undefined && other !== value) scoreGaps[dimension] = other - value;
  }
  return {
    agreed,
    onlyFirst: first.issues.map((_, i) => i).filter((i) => !usedFirst.has(i)),
    onlySecond: second.issues.map((_, j) => j).filter((j) => !usedSecond.has(j)),
    severityGaps: agreed.filter((pair) => Math.abs(rank[pair.firstSeverity] - rank[pair.secondSeverity]) > 1).map(({ first: f, second: s }) => ({ first: f, second: s })),
    verdicts: { first: first.verdict, second: second.verdict, same: first.verdict === second.verdict, stricter: verdictRank[first.verdict] >= verdictRank[second.verdict] ? first.verdict : second.verdict },
    scoreGaps,
  };
}

/** A finding with who reported it, and (when both did) how serious the other thought it. */
export interface OpinionIssue extends PrIssue {
  by: string[];
  /** The severity the other reviewer gave it, when they raised it too and differed. */
  otherSeverity?: FindingSeverity;
}

const normalize = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/**
 * One list of findings from two reviewers: the first's, each marked with who agreed, then what only the second found. The
 * first reviewer's own report is not changed, so its rating stays what it was; this list is for reading and for choosing
 * what to post.
 */
export function mergeOpinions(first: PrReport, second: PrReport, labels: { first: string; second: string }) {
  const comparison = compareReports(first, second);
  const partner = new Map(comparison.agreed.map((pair) => [pair.first, pair.second]));
  const issues: OpinionIssue[] = first.issues.map((issue, index) => {
    const other = partner.get(index);
    const otherSeverity = other === undefined ? undefined : second.issues[other].severity;
    return { ...issue, by: other === undefined ? [labels.first] : [labels.first, labels.second], ...(otherSeverity && otherSeverity !== issue.severity ? { otherSeverity } : {}) };
  });
  for (const index of comparison.onlySecond) issues.push({ ...second.issues[index], by: [labels.second] });
  const seen = new Set(first.questions.map(normalize));
  const questions = [...first.questions, ...second.questions.filter((question) => !seen.has(normalize(question)))];
  return { comparison, issues, questions };
}

/** The agreement in a sentence a person can read at a glance. */
export function agreementSummary(comparison: Comparison, labels: { first: string; second: string }) {
  const { agreed, onlyFirst, onlySecond, verdicts } = comparison;
  const parts = [`${agreed.length} found by both`];
  if (onlyFirst.length) parts.push(`${onlyFirst.length} only by ${labels.first}`);
  if (onlySecond.length) parts.push(`${onlySecond.length} only by ${labels.second}`);
  const verdict = verdicts.same ? `Both would ${verdicts.first.replace(/_/g, " ")}.` : `${labels.first} would ${verdicts.first.replace(/_/g, " ")}; ${labels.second} would ${verdicts.second.replace(/_/g, " ")}.`;
  return `${parts.join(", ")}. ${verdict}`;
}

export interface AccountLike {
  id: string;
  engine: string;
}

/**
 * Who gives the second opinion. "off" is nobody. "auto" is the first account on a different engine from the first reviewer
 * (so a second opinion is a different agent, not the same one twice), or nobody when there is none. An account id names one;
 * it may not be the first reviewer's own account. Nothing here chooses silently: a mistake is an error.
 */
export function resolveSecondAccount(accounts: AccountLike[], primary: AccountLike, choice: string | undefined, fallback: string): { account: AccountLike | null; note?: string } {
  const wanted = (choice ?? "").trim().toLowerCase() || (fallback ?? "off").trim().toLowerCase() || "off";
  if (wanted === "off" || wanted === "none") return { account: null };
  if (wanted === "auto") {
    const other = accounts.find((account) => account.engine !== primary.engine);
    return other ? { account: other } : { account: null, note: `No account on a different engine from ${primary.id} (${primary.engine}) is set up, so there is no second opinion. Add one in accounts.yaml.` };
  }
  const named = accounts.find((account) => account.id.toLowerCase() === wanted);
  if (!named) throw new Error(`There is no account "${wanted}" for a second opinion. Use off, auto, or one of: ${accounts.map((account) => account.id).join(", ")}.`);
  if (named.id === primary.id) throw new Error(`${named.id} is already the first reviewer. Choose a different account for the second opinion.`);
  return { account: named, ...(named.engine === primary.engine ? { note: `${named.id} runs on the same engine as ${primary.id} (${primary.engine}), so it is less independent than a different agent.` } : {}) };
}
