import fs from "node:fs";
import path from "node:path";

import type { FormatScore, Refinement } from "./refine.js";

/**
 * Where a story stands after a refine, in a word the console can show.
 * needs-answers: questions are still open. passed: it passes the format check. not-yet: it does not, and no question is open (something else is missing).
 * held: the agent's rewrite was not applied because it was worse. failed: the refine did not run.
 */
export type RefineStanding = "needs-answers" | "passed" | "not-yet" | "held" | "failed";

export interface RefineRecord {
  id: string;
  key: string;
  applicationId: string;
  /** The story's title as it stands after this refine. */
  summary: string;
  at: string;
  /** Where it came from: the label on the story in the tracker, or the console. */
  source: "label" | "console";
  standing: RefineStanding;
  outcome?: Refinement["outcome"];
  /** The format score before and after. The same when nothing was applied. */
  before?: FormatScore;
  after?: FormatScore;
  toConfirm: string[];
  /** What the evidence supports for each question, in the same order. Empty where there is no basis. */
  suggestions?: string[];
  /** Questions the author handed over with "you decide": what the agent decided, and why. Written into the story under Assumptions. */
  decisions?: Array<{ question: string; decision: string; reason: string; default?: boolean }>;
  changes: string[];
  /** The status the story was moved to, when it was. */
  movedTo?: string;
  /** The status the story was in before it was moved to the needs-info status, so it can go back there once it passes. */
  returnTo?: string;
  /** Set when the story went back to its earlier status because it passed. */
  returnedTo?: string;
  /** The epic the story belongs to, when it has one. */
  epicKey?: string;
  error?: string;
  /** Who refined it (their email), when a person did it from the console. */
  by?: string;
}

export function standingOf(result: Pick<Refinement, "outcome" | "final" | "toConfirm">): RefineStanding {
  if (result.outcome === "held") return "held";
  if (result.final.requiredFailed === 0) return "passed";
  return result.toConfirm.length > 0 ? "needs-answers" : "not-yet";
}

/** Every refine that was done, kept in a file so the console shows the ones started from the tracker too. */
export class RefineHistory {
  private readonly file: string;

  constructor(stateDir: string, private readonly keep = 200) {
    this.file = path.join(stateDir, "refinements.json");
  }

  private read(): RefineRecord[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as RefineRecord[]) : [];
    } catch {
      return [];
    }
  }

  add(record: Omit<RefineRecord, "id" | "at"> & Partial<Pick<RefineRecord, "id" | "at">>) {
    const full: RefineRecord = { id: record.id ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, at: record.at ?? new Date().toISOString(), ...record } as RefineRecord;
    const all = [...this.read(), full].slice(-this.keep);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(all, null, 1));
    } catch {
      // The history is a convenience: a refine never fails because it could not be written.
    }
    return full;
  }

  /** The latest refine of each story, newest first. */
  latest(limit = 30, owner?: string): RefineRecord[] {
    const seen = new Set<string>();
    const out: RefineRecord[] = [];
    for (const record of this.read().reverse()) {
      // A person's list is theirs alone, and is cut before the limit.
      if (owner && (record.by ?? "") !== owner.trim().toLowerCase()) continue;
      if (seen.has(record.key)) continue;
      seen.add(record.key);
      out.push(record);
      if (out.length >= limit) break;
    }
    return out;
  }

  /** The status a story was in before it was last moved to the needs-info status. */
  lastReturnTo(key: string): string | undefined {
    for (const record of this.read().reverse()) if (record.key === key && record.returnTo) return record.returnTo;
    return undefined;
  }

  count(key: string) {
    return this.read().filter((record) => record.key === key).length;
  }
}
