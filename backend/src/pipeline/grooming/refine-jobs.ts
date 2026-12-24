import crypto from "node:crypto";

import type { IssueTracker } from "../../connectors/trackers/types.js";
import type { Application, Story } from "../../types.js";

import { answersComment, applyRefinement, postComment, recordFormat, Refinement } from "./refine.js";
import { stillEmpty } from "./field-plan.js";
import { writeFields } from "./fields.js";
import type { FieldPlan } from "../../platform/policy/fields.js";

export interface RefineJobView {
  id: string;
  userId: string;
  key: string;
  applicationId: string;
  status: "running" | "ready" | "applied" | "failed";
  startedAt: string;
  /** The rewrite, once the agent has made it. */
  result?: Refinement;
  /** Why it failed. */
  error?: string;
  /** Apply the rewrite as soon as it is ready, without waiting for a person (used when the person has just answered the open questions). */
  autoApply?: boolean;
  /** The status the story was moved to when it was applied, if it was moved. */
  movedTo?: string;
}

export interface RefineJobDeps {
  /** The application that owns this story, or undefined when none does. */
  applicationFor: (key: string) => Application | undefined;
  trackerFor: (app: Application) => Pick<IssueTracker, "getStory" | "addComment" | "rewriteIssue" | "removeLabel" | "addRichComment"> & Partial<Pick<IssueTracker, "transitionTo" | "addLabel" | "setFields">>;
  refine: (app: Application, story: Story) => Promise<Refinement>;
  productName: string;
  /** The label that asked for a refinement. It is taken off when the story is rewritten. */
  label: string;
  /** Where a story with questions left goes. Empty leaves it where it is. */
  needsInfoStatus?: string;
  /** The label that shows on a board that a story passes the format check. Empty turns it off. */
  passedLabel?: string;
  /** Whether the tracker comment tells the author to just reply, rather than to put the label back. */
  autoAnswer?: boolean;
  /** Scores a title and description and gives its Jira field values, for text the person edited. */
  assess?: (app: Application, kind: Refinement["kind"], text: { summary: string; description: string }) => { score: Refinement["final"]; fieldValues: Record<string, string | number> };
  /** Told when a refine is applied or fails, so the console can list it. */
  record?: (entry: { app: Application; key: string; result?: Refinement; movedTo?: string; epicKey?: string; error?: string }) => void;
  /** The tracker fields to read with a story and the application's field plan, so only empty fields are filled. Absent when filling is off. */
  fieldNames?: (app: Application) => string[];
  fieldPlanFor?: (app: Application) => FieldPlan | undefined;
  /** Takes pictures of the screens a rewritten story touches and attaches them. In the background; its failure never fails an apply. */
  captureScreens?: (app: Application, key: string, ids: string[]) => Promise<unknown>;
  /** Told what the author answered, so the same question is not asked again for this epic. */
  remember?: (entry: { app: Application; key: string; epicKey?: string; answers: Array<{ question: string; answer: string }> }) => void;
  log?: (line: string) => void;
}

/**
 * Refining a story from the console: the agent's rewrite takes a minute or two, so it runs as a job the page asks about. A person sees
 * the rewrite first, may edit it, and only then applies it. Jobs are kept in memory, for the person who started them.
 */
export class RefineJobs {
  private readonly jobs = new Map<string, RefineJobView>();

  constructor(private readonly deps: RefineJobDeps) {}

  start(userId: string, key: string, options: { autoApply?: boolean } = {}): RefineJobView {
    const app = this.deps.applicationFor(key);
    if (!app) throw new Error(`${key} does not belong to an application this agent works on.`);
    // One refinement per story at a time, so two clicks do not make two agent sessions.
    const running = [...this.jobs.values()].find((job) => job.userId === userId && job.key === key && job.status === "running");
    if (running) return running;
    const job: RefineJobView = { id: crypto.randomUUID(), userId, key, applicationId: app.id, status: "running", startedAt: new Date().toISOString(), ...(options.autoApply ? { autoApply: true } : {}) };
    this.jobs.set(job.id, job);
    void this.run(job, app);
    // Only the last few jobs are kept.
    for (const id of [...this.jobs.keys()].slice(0, Math.max(0, this.jobs.size - 30))) this.jobs.delete(id);
    return job;
  }

  private async run(job: RefineJobView, app: Application) {
    try {
      const story = await this.deps.trackerFor(app).getStory(job.key, { fieldNames: this.deps.fieldNames?.(app) ?? [] });
      job.result = await this.deps.refine(app, story);
      job.status = "ready";
      // The person just answered the questions, so the rewrite that uses their answers is applied at once. A rewrite that is worse than the
      // story, or a story that needs nothing, is left for them to read.
      if (job.autoApply && job.result.outcome === "rewritten") await this.apply(job.userId, job.id);
    } catch (error) {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : String(error);
      this.deps.log?.(`Refine ${job.key}: ${job.error}`);
      this.deps.record?.({ app, key: job.key, error: job.error });
    }
  }

  /**
   * The person answers the open questions of a story. The answers go into the story as one comment (each with its question), and the story is
   * refined again, which reads them. The rewrite is applied at once.
   */
  async answer(userId: string, key: string, answers: Array<{ question: string; answer: string }>): Promise<RefineJobView> {
    const app = this.deps.applicationFor(key);
    if (!app) throw new Error(`${key} does not belong to an application this agent works on.`);
    const comment = answersComment(answers);
    if (!comment.includes("Answer:")) throw new Error("Write at least one answer.");
    const tracker = this.deps.trackerFor(app);
    await postComment(tracker, key, comment);
    try {
      this.deps.remember?.({ app, key, epicKey: (await tracker.getStory(key)).epicKey, answers });
    } catch {
      // Remembering is a convenience.
    }
    return this.start(userId, key, { autoApply: true });
  }

  get(userId: string, id: string): RefineJobView | undefined {
    const job = this.jobs.get(id);
    return job && job.userId === userId ? job : undefined;
  }

  /**
   * Writes the rewrite to the story. The title and description may be the person's edits of it. The original is read from the tracker
   * again, not taken from the page, so the copy kept in the comment is what the story really held.
   */
  async apply(userId: string, id: string, edited?: { summary?: string; description?: string }): Promise<RefineJobView> {
    const job = this.get(userId, id);
    if (!job) throw new Error("That refinement is not known (it may be from before the server restarted). Refine the story again.");
    if (job.result?.outcome === "already_ok") throw new Error("This story already follows the format, so there is nothing to apply.");
    if (job.status !== "ready" || !job.result) throw new Error(job.status === "applied" ? "This rewrite was already applied." : "This rewrite is not ready to apply.");
    const app = this.deps.applicationFor(job.key);
    if (!app) throw new Error(`${job.key} does not belong to an application this agent works on.`);
    const text = { summary: (edited?.summary ?? job.result.summary).replace(/\s+/g, " ").trim(), description: (edited?.description ?? job.result.description).trim() };
    if (!text.summary) throw new Error("The title cannot be empty.");
    if (text.description.length < 20) throw new Error("The description is too short to apply.");
    const tracker = this.deps.trackerFor(app);
    const original = await tracker.getStory(job.key, { fieldNames: this.deps.fieldNames?.(app) ?? [] });
    // The text may be the person's edit of the rewrite, so how it stands is worked out again from what is written.
    const assessed = this.deps.assess?.(app, job.result.kind, text);
    const result: Refinement = assessed ? { ...job.result, outcome: "rewritten", toConfirm: job.result.toConfirm, after: assessed.score, final: assessed.score, fieldValues: assessed.fieldValues } : { ...job.result, outcome: "rewritten", final: job.result.after };
    // The fields the conventions say can be filled, read again against the story as it is now: a value a person has put in since wins.
    const plan = this.deps.fieldPlanFor?.(app);
    const values = plan && result.fieldPlan ? stillEmpty(plan, original, result.fieldPlan.values) : {};
    if (Object.keys(values).length > 0) await writeFields(tracker as never, job.key, values, (line) => this.deps.log?.(line));
    const notes = result.fieldPlan ? result.fieldPlan.notes.filter((line) => line.startsWith("Left as they were") || Object.keys(values).some((name) => line.startsWith(`${name}:`)) || /left empty/.test(line)) : [];
    const applied = await applyRefinement(tracker, original, text, result, this.deps.productName, { label: this.deps.label, autoAnswer: this.deps.autoAnswer, ...(notes.length ? { fieldNotes: notes } : {}), ...(this.deps.needsInfoStatus ? { needsInfoStatus: this.deps.needsInfoStatus } : {}), log: this.deps.log });
    await recordFormat(tracker as never, job.key, result, { passedLabel: this.deps.passedLabel, log: this.deps.log });
    job.movedTo = applied.movedTo;
    if (result.screens.length > 0 && this.deps.captureScreens) void this.deps.captureScreens(app, job.key, result.screens).catch((error: unknown) => this.deps.log?.(`Refine ${job.key}: could not attach screens: ${error instanceof Error ? error.message : String(error)}`));
    this.deps.record?.({ app, key: job.key, result: { ...result, summary: text.summary }, movedTo: applied.movedTo, epicKey: original.epicKey });
    if ((original.labels ?? []).some((label) => label.toLowerCase() === this.deps.label)) await tracker.removeLabel?.(job.key, this.deps.label).catch(() => undefined);
    job.status = "applied";
    return job;
  }
}
