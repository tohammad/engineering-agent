import fs from "node:fs";
import path from "node:path";

/** One thing that was settled for a piece of work: asked of the author and answered, or decided by the agent. */
export interface SettledDecision {
  applicationId: string;
  /** The epic the story belongs to, when it has one. A decision made for one story of an epic applies to the others. */
  epicKey?: string;
  key: string;
  question: string;
  decision: string;
  how: "author" | "agent";
  at: string;
}

/**
 * What has been settled, kept so the same question is not asked twice: a decision made for one story of an epic is applied to the next
 * story of that epic, and is told to the rewrite as settled. Kept in a file in the run-state folder.
 */
export class DecisionMemory {
  private readonly file: string;

  constructor(stateDir: string, private readonly keep = 300) {
    this.file = path.join(stateDir, "settled-decisions.json");
  }

  private read(): SettledDecision[] {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return Array.isArray(parsed) ? (parsed as SettledDecision[]) : [];
    } catch {
      return [];
    }
  }

  add(items: Array<Omit<SettledDecision, "at">>) {
    const clean = items.filter((item) => item.question.trim() && item.decision.trim() && !/^you decide/i.test(item.decision.trim()));
    if (clean.length === 0) return;
    const at = new Date().toISOString();
    const all = [...this.read(), ...clean.map((item) => ({ ...item, at }))].slice(-this.keep);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(all, null, 1));
    } catch {
      // A convenience: a refine never fails because this could not be written.
    }
  }

  /** The newest decision for each question, for this epic, or for this application when the story has no epic. */
  settledFor(applicationId: string, epicKey?: string, limit = 15): Array<{ question: string; decision: string }> {
    const seen = new Set<string>();
    const out: Array<{ question: string; decision: string }> = [];
    for (const item of this.read().reverse()) {
      if (item.applicationId !== applicationId) continue;
      if (epicKey ? item.epicKey !== epicKey : Boolean(item.epicKey)) continue;
      const id = item.question.trim().toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ question: item.question.trim(), decision: item.decision.trim() });
      if (out.length >= limit) break;
    }
    return out;
  }
}
