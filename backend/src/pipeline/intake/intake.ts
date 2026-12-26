import { applicationByProject } from "../../platform/config/index.js";
import { groomComment, GroomingReport } from "../grooming/groom.js";
import { planFieldNames } from "../grooming/field-plan.js";
import { writeFields } from "../grooming/fields.js";
import { alreadyOkComment, answersComment, applyRefinement, heldComment, isAgentComment, postComment, recordFormat, Refinement, refinedComment } from "../grooming/refine.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";
import { Application, CliOptions, Story } from "../../types.js";
import { argsWithAutoApprove, argsWithDeploy, argsWithDeployApproval, argsWithLabels, argsWithoutDeploy, deployApprovalChoice, deployFromLabels, wantsDeployApproval } from "./labels.js";
import { stampDate } from "../grooming/dates.js";
import { argsWithBase, targetBranchFromDescription, targetBranchFromField, TargetBranch } from "./target-branch.js";
import { RunOutcome } from "./outcome.js";
import { downloadStoryAttachments } from "../core/jira-attachments.js";
import { scanInput } from "../../platform/security/enforce.js";
import { describeFindings } from "../../platform/security/secrets.js";
import { refusesSecrets } from "../../platform/security/settings.js";
import { IntakeSettings } from "./settings.js";
import { IntakeEntry, IntakeState, IntakeStore } from "./store.js";
import { currentActor, isIsolated, runAs, type Actor } from "../../platform/usercredentials/actor.js";

export type IntakeTracker = Pick<IssueTracker, "getStory" | "getStatus" | "findByStatus" | "addComment" | "transitionTo"> & Partial<Pick<IssueTracker, "downloadAttachment" | "findByLabel" | "rewriteIssue" | "removeLabel" | "addLabel" | "setFields" | "addRichComment" | "fieldOptions" | "findByComment">>;

export interface StartedRun {
  id: string;
  /** Settles when the run ends or stops. Never rejects. */
  outcome: Promise<RunOutcome>;
}

export interface IntakeDeps {
  /** The branch a story starts from when it is stacked on another story of an epic run; its pull request still goes to its Target branch. */
  startFrom?: (key: string) => string | undefined;
  settings: IntakeSettings;
  /** Enabled applications. */
  applications: Application[];
  trackerFor: (app: Application) => IntakeTracker;
  /** Command-line flags to run options, such as parseArgs with the issue key pattern. */
  parseOptions: (args: string[]) => CliOptions;
  startRun: (options: CliOptions) => Promise<StartedRun>;
  /**
   * Runs the continuation of a story that was going when the server stopped as the person who started it. At startup nobody is signed in, and
   * with single sign-on the server's own identity has no keys, so without this the story cannot even be read and stays stopped.
   */
  recoverAs?: <T>(key: string, entry: IntakeEntry, work: () => Promise<T>) => Promise<T>;
  /** Where files attached to a story are saved for the run to read. Without it they are not downloaded. */
  attachmentsDir?: string;
  store: IntakeStore;
  log: (message: string) => void;
  productName: string;
  /** Checks a story for readiness. Called when intake.grooming is on, and the report is kept by the caller. */
  groom?: (app: Application, story: Story) => Promise<GroomingReport>;
  /** Rewrites a story in the application's format. Called for a story with the refine label (intake.refine). Changes nothing itself. */
  refine?: (app: Application, story: Story) => Promise<Refinement>;
  /** Told when a refine is done (or failed), so the console can show what happened on the tracker. Never throws into the intake. */
  recordRefine?: (entry: { app: Application; key: string; result?: Refinement; movedTo?: string; returnTo?: string; returnedTo?: string; epicKey?: string; error?: string }) => void;
  /** Stories whose last refine left questions open: the questions, when it was done, and how many rewrites they have had. Used to notice an answer left as a comment. */
  pendingAnswers?: () => Array<{ key: string; applicationId: string; at: string; rounds: number; toConfirm: string[] }>;
  /** The status a story was in before a refine moved it to the needs-info status. */
  returnStatus?: (key: string) => string | undefined;
  /** Ad hoc changes asked for in Jira, taken and followed once per poll for each application. */
  adhocSweep?: (app: Application) => Promise<void>;
  /** Data questions asked in Jira comments, taken and answered once per poll for each application. */
  dataSweep?: (app: Application) => Promise<void>;
  /** UI design audits asked for in Jira, taken and followed once per poll for each application. */
  uiAuditSweep?: (app: Application) => Promise<void>;
  /** Creates the stories of an epic from what is attached to it and written in it. Returns the comment to post on the epic. */
  createStories?: (app: Application, key: string, guidance: string) => Promise<{ comment: string }>;
  /** When an epic was last handled, and a way to record it, so a comment that asked for stories is not answered twice. */
  epicHandledAt?: (key: string) => string | undefined;
  markEpic?: (key: string) => void;
  /** Takes pictures of the screens a rewritten story touches and attaches them to it. Runs in the background, and its failure never fails a refine. */
  captureScreens?: (app: Application, key: string, ids: string[]) => Promise<unknown>;
}

/**
 * Picks up stories the operator moved to the trigger status, by polling the tracker and by webhook, and runs each one
 * through the normal pipeline. It decides only which stories to start and what to tell the story's readers.
 */
/** Rewrites that may run at once, whatever the number of runs. */
const maxRefines = 2;

export class Intake {
  private readonly queue: Array<{ app: Application; key: string; mode?: "groom" | "refine" | "stories"; guidance?: string; actor?: Actor }> = [];
  private running = 0;
  /** Rewrites in progress. Counted apart from runs, because a rewrite does not touch the checkouts. */
  private refining = 0;
  /** Epics being turned into stories. One at a time, apart from the runs. */
  private planning = 0;
  /** Rounds already handed to the agent after a long silence, so each is done once. */
  private readonly nudged = new Set<string>();
  private timer: NodeJS.Timeout | undefined;
  private polling = false;

  constructor(private readonly deps: IntakeDeps) {}

  /** Starts polling, and resumes runs that were going when the server last stopped. */
  start() {
    const { pollSeconds } = this.deps.settings;
    void this.recover();
    // With single sign-on there is no shared Jira key to search with, and a search made with one person's key would start work as them for
    // everyone's stories. So nothing is polled: a story is picked up when Jira calls the webhook, as the person the event names.
    if (pollSeconds > 0 && isIsolated()) this.deps.log("Intake: polling Jira is off with single sign-on (there is no shared key). Stories are picked up when Jira calls POST /hooks/jira, as the person the event names.");
    else if (pollSeconds > 0) {
      void this.poll();
      this.timer = setInterval(() => void this.poll(), pollSeconds * 1000);
      this.timer.unref();
    }
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass over the tracker. Safe to call at any time. */
  async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      for (const app of this.deps.applications.filter((item) => item.projects.length > 0)) {
        try {
          const tracker = this.deps.trackerFor(app);
          if (this.deps.settings.uiAudit.enabled) await this.deps.uiAuditSweep?.(app).catch((error) => this.deps.log(`Intake: UI audits in ${app.name}: ${message(error)}`));
          if (this.deps.settings.data.enabled) await this.deps.dataSweep?.(app).catch((error) => this.deps.log(`Intake: data questions in ${app.name}: ${message(error)}`));
          if (this.deps.settings.adhoc.enabled) await this.deps.adhocSweep?.(app).catch((error) => this.deps.log(`Intake: ad hoc changes in ${app.name}: ${message(error)}`));
          const found = await tracker.findByStatus(app.projects, this.deps.settings.triggerStatus);
          const { grooming } = this.deps.settings;
          const asked = grooming.enabled && grooming.requestStatus && this.deps.groom ? await tracker.findByStatus(app.projects, grooming.requestStatus) : [];
          const { refine } = this.deps.settings;
          const refining = refine.enabled && this.deps.refine && tracker.findByLabel ? await tracker.findByLabel(app.projects, refine.label) : [];
          const wanted = await this.storiesAsked(app, tracker);
          const keys = new Set([...found, ...asked, ...refining, ...wanted].map((item) => item.key));
          // A story that left the trigger status can be picked up again when it returns.
          for (const [key, entry] of this.deps.store.entries()) {
            if (entry.applicationId === app.id && !keys.has(key) && entry.state !== "running") this.deps.store.delete(key);
          }
          // A story asked to be refined is rewritten first, and only then built: the label comes off when it is done.
          for (const { key } of refining) this.consider(app, key, "refine");
          // An epic someone asked to create stories for (a label, or a comment that says so).
          for (const item of wanted) this.consider(app, item.key, "stories", (item as { guidance?: string }).guidance);
          // A story waiting for answers that someone has now commented on is rewritten again, with no label to put back.
          for (const key of await this.answered(app, tracker)) this.consider(app, key, "refine");
          const holding = new Set(refining.map((item) => item.key));
          for (const { key } of found) if (!holding.has(key)) this.consider(app, key);
          for (const { key } of asked) if (!holding.has(key)) this.consider(app, key, "groom");
        } catch (error) {
          this.deps.log(`Intake: could not search ${app.name}: ${message(error)}`);
        }
      }
    } finally {
      this.polling = false;
    }
  }

  /**
   * Stories whose last refine left questions open and that have a comment from a person since: the author has answered. The story must still
   * be waiting in the needs-info status, the comment must not be the agent's own, and a story that has had too many rewrites without settling
   * is left for a person. Checks only the few stories that are waiting, so it costs a handful of tracker calls.
   */
  private async answered(app: Application, tracker: IntakeTracker) {
    const { refine, needsInfoStatus } = this.deps.settings;
    if (!refine.enabled || !refine.autoAnswer || !this.deps.pendingAnswers || !this.deps.refine) return [];
    const keys: string[] = [];
    for (const waiting of this.deps.pendingAnswers().filter((item) => item.applicationId === app.id && item.rounds < refine.maxRounds)) {
      try {
        if (needsInfoStatus && (await tracker.getStatus(waiting.key)).toLowerCase() !== needsInfoStatus.toLowerCase()) continue;
        const story = await tracker.getStory(waiting.key);
        const since = Date.parse(waiting.at);
        const replied = (story.commentInfo ?? []).some((comment) => Date.parse(comment.created) > since && !isAgentComment(comment.text, this.deps.productName));
        if (replied) {
          keys.push(waiting.key);
          continue;
        }
        // Nobody has answered for a long time: the story must not sit there. The agent hands the questions to itself, once for this round, and
        // says so on the story. What it may not decide (data access, permissions, payments, deletion) stays a question.
        const waited = Date.now() - since;
        const id = `${waiting.key}@${waiting.at}`;
        if (refine.assumeAfterHours > 0 && waited >= refine.assumeAfterHours * 3_600_000 && !this.nudged.has(id) && waiting.toConfirm.length > 0) {
          this.nudged.add(id);
          await postComment(tracker, waiting.key, answersComment(waiting.toConfirm.map((question) => ({ question, answer: `You decide (no reply in ${refine.assumeAfterHours} hours)` }))));
          this.deps.log(`Intake: ${waiting.key} waited ${refine.assumeAfterHours} hours for answers, so the agent decides the open questions.`);
          keys.push(waiting.key);
        }
      } catch (error) {
        this.deps.log(`Intake: could not look for answers on ${waiting.key}: ${message(error)}`);
      }
    }
    return keys;
  }

  /**
   * The epics someone asked to create stories for: those with the label, and those with a comment from a person that starts with the phrase
   * ("create stories", then anything after it is what they want focused on) made since the epic was last handled. The agent's own comments
   * do not count.
   */
  private async storiesAsked(app: Application, tracker: IntakeTracker): Promise<Array<{ key: string; status: string; guidance?: string }>> {
    const { stories } = this.deps.settings;
    if (!stories.enabled || !this.deps.createStories) return [];
    const found = new Map<string, { key: string; status: string; guidance?: string }>();
    try {
      for (const item of tracker.findByLabel ? await tracker.findByLabel(app.projects, stories.label) : []) found.set(item.key, item);
      if (stories.commentTrigger && tracker.findByComment) {
        for (const item of await tracker.findByComment(app.projects, stories.phrase)) {
          if (found.has(item.key)) continue;
          const epic = await tracker.getStory(item.key);
          const since = Date.parse(this.deps.epicHandledAt?.(item.key) ?? "") || 0;
          const asked = (epic.commentInfo ?? [])
            .filter((comment) => Date.parse(comment.created) > since && !isAgentComment(comment.text, this.deps.productName) && comment.text.trim().toLowerCase().startsWith(stories.phrase))
            .at(-1);
          if (asked) found.set(item.key, { ...item, guidance: asked.text.trim().slice(stories.phrase.length).replace(/^[\s:,.\-]+/, "").slice(0, 1000) });
        }
      }
    } catch (error) {
      this.deps.log(`Intake: could not look for epics to create stories for in ${app.name}: ${message(error)}`);
    }
    return [...found.values()];
  }

  /** Creates the stories of an epic and says what was made on the epic. The label comes off when it is done; a failure leaves it, and says so. */
  private async storiesOnly(app: Application, key: string, guidance: string) {
    const { settings, store, log } = this.deps;
    const tracker = this.deps.trackerFor(app);
    store.set(key, { state: "running", mode: "stories", applicationId: app.id, updatedAt: new Date().toISOString() });
    try {
      const outcome = await this.deps.createStories!(app, key, guidance);
      await postComment(tracker, key, outcome.comment);
      await tracker.removeLabel?.(key, settings.stories.label).catch((error: unknown) => log(`Intake: could not remove the ${settings.stories.label} label from ${key}: ${message(error)}`));
      this.deps.markEpic?.(key);
      store.delete(key);
    } catch (error) {
      store.set(key, { state: "failed", mode: "stories", applicationId: app.id, updatedAt: new Date().toISOString() });
      log(`Intake: could not create stories for ${key}: ${message(error)}`);
      this.deps.markEpic?.(key);
      await this.tell(tracker, key, `The agent could not create stories from this epic: ${message(error)} Take the ${settings.stories.label} label off and put it back to try again.`);
    }
  }

  /** The names of the tracker fields to read with a story, so what is already filled in is known. Empty when the application has no field plan. */
  private fieldNamesFor(app: Application) {
    const plan = this.deps.settings.fillFields ? app.policy?.fields : undefined;
    return plan ? [...planFieldNames(plan), this.deps.settings.targetBranchField].filter(Boolean) : [];
  }

  /** Puts the time now in a date field (the start when work begins, the end when it finishes) if the application names one and it is empty. Never fails the run. */
  private async stamp(app: Application, tracker: IntakeTracker, key: string, which: "devStart" | "endDate") {
    await stampDate({ app, tracker, fillFields: this.deps.settings.fillFields, log: (line) => this.deps.log(`Intake: ${line}`) }, { key }, which);
  }

  /** A webhook said this story changed. The tracker is asked for its status, so the payload is never trusted. */
  async receive(key: string) {
    const app = this.applicationFor(key);
    if (!app) {
      this.deps.log(`Intake: ${key} does not belong to an enabled application. Ignored.`);
      return { accepted: false, reason: "no application owns this project" };
    }
    const tracker = this.deps.trackerFor(app);
    const { refine } = this.deps.settings;
    if (refine.enabled && this.deps.refine && tracker.rewriteIssue) {
      const story = await tracker.getStory(key);
      if ((story.labels ?? []).some((label) => label.toLowerCase() === refine.label)) return this.consider(app, key, "refine") ? { accepted: true } : { accepted: false, reason: "already handled" };
    }
    const shown = await tracker.getStatus(key);
    const status = shown.toLowerCase();
    const { grooming } = this.deps.settings;
    const groomOnly = Boolean(grooming.enabled && this.deps.groom && grooming.requestStatus && status === grooming.requestStatus.toLowerCase());
    if (status !== this.deps.settings.triggerStatus.toLowerCase() && !groomOnly) {
      return { accepted: false, reason: `status is ${shown}, not ${this.deps.settings.triggerStatus}` };
    }
    return this.consider(app, key, groomOnly ? "groom" : undefined) ? { accepted: true } : { accepted: false, reason: "already handled" };
  }

  /** What the intake has done, for the console. */
  snapshot() {
    return { queued: this.queue.map((item) => item.key), running: this.running, handled: this.deps.store.entries().map(([key, entry]) => ({ key, ...entry })) };
  }

  private applicationFor(key: string) {
    try {
      return applicationByProject(this.deps.applications, key);
    } catch {
      return undefined;
    }
  }

  /** Queues a story that has not been handled. Returns false when it already was. */
  private consider(app: Application, key: string, mode?: "groom" | "refine" | "stories", guidance?: string) {
    if (this.deps.store.get(key) || this.queue.some((item) => item.key === key)) return false;
    // Pinned to who it was for: it may be started later by another story's finishing, which must not lend it that person's keys.
    const actor = currentActor();
    this.queue.push({ app, key, mode, ...(guidance ? { guidance } : {}), ...(actor ? { actor } : {}) });
    this.drain();
    return true;
  }

  private drain() {
    // A rewrite only reads the story and the code, so it never waits for a run to finish. It has a small limit of its own.
    while (this.refining < maxRefines) {
      const at = this.queue.findIndex((item) => item.mode === "refine");
      if (at < 0) break;
      const [next] = this.queue.splice(at, 1);
      this.refining += 1;
      void runAs(next.actor, () => this.refineOnly(next.app, next.key))
        .catch((error) => this.deps.log(`Intake: ${next.key}: ${message(error)}`))
        .finally(() => {
          this.refining -= 1;
          this.drain();
        });
    }
    // Planning the stories of an epic reads documents and writes issues, never code, so it also has a slot of its own: one at a time.
    while (this.planning < 1) {
      const at = this.queue.findIndex((item) => item.mode === "stories");
      if (at < 0) break;
      const [next] = this.queue.splice(at, 1);
      this.planning += 1;
      void runAs(next.actor, () => this.storiesOnly(next.app, next.key, next.guidance ?? ""))
        .catch((error) => this.deps.log(`Intake: ${next.key}: ${message(error)}`))
        .finally(() => {
          this.planning -= 1;
          this.drain();
        });
    }
    while (this.running < this.deps.settings.maxParallel && this.queue.some((item) => item.mode !== "refine" && item.mode !== "stories")) {
      const next = this.queue.splice(this.queue.findIndex((item) => item.mode !== "refine" && item.mode !== "stories"), 1)[0];
      this.running += 1;
      void runAs(next.actor, () => (next.mode === "groom" ? this.groomOnly(next.app, next.key) : next.mode === "refine" ? this.refineOnly(next.app, next.key) : this.begin(next.app, next.key, false)))
        .catch((error) => this.deps.log(`Intake: ${next.key}: ${message(error)}`))
        .finally(() => {
          this.running -= 1;
          this.drain();
        });
    }
  }

  /** Runs that were going when the server stopped continue from their saved stage. */
  private async recover() {
    for (const [key, entry] of this.deps.store.entries()) {
      const app = this.deps.applications.find((item) => item.id === entry.applicationId);
      if (entry.state !== "running" || !app) continue;
      this.deps.log(`Intake: resuming ${key}, which was running when the server stopped.`);
      const isRefine = entry.mode === "refine";
      const isStories = entry.mode === "stories";
      if (isRefine) this.refining += 1;
      else if (isStories) this.planning += 1;
      else this.running += 1;
      const work = () => (entry.mode === "groom" ? this.groomOnly(app, key) : isRefine ? this.refineOnly(app, key) : isStories ? this.storiesOnly(app, key, "") : this.begin(app, key, true));
      void (this.deps.recoverAs ? this.deps.recoverAs(key, entry, work) : work())
        .catch((error) => this.deps.log(`Intake: ${key}: ${message(error)}`))
        .finally(() => {
          if (isRefine) this.refining -= 1;
          else if (isStories) this.planning -= 1;
          else this.running -= 1;
          this.drain();
        });
    }
  }

  /**
   * The story carries the refine label: rewrite it in the application's format, then take the label off so it is not done twice. With
   * apply off the rewrite is only posted as a comment. The original is kept in a comment before anything is replaced.
   */
  private async refineOnly(app: Application, key: string) {
    const { settings, store, log } = this.deps;
    const tracker = this.deps.trackerFor(app);
    const mark = (state: IntakeState) => store.set(key, { state, mode: "refine", applicationId: app.id, updatedAt: new Date().toISOString() });
    mark("running");
    try {
      const story = await tracker.getStory(key, { fieldNames: this.fieldNamesFor(app) });
      const was = await tracker.getStatus(key).catch(() => "");
      const result = await this.deps.refine!(app, story);
      let movedTo: string | undefined;
      let returnedTo: string | undefined;
      if (result.outcome === "already_ok") {
        await postComment(tracker, key, alreadyOkComment(result, this.deps.productName));
      } else if (result.outcome === "held") {
        await postComment(tracker, key, heldComment(result, this.deps.productName));
      } else if (settings.refine.apply) {
        // The fields the team's conventions say can be filled, written before the comment so the comment can say what was filled.
        const plan = result.fieldPlan;
        if (plan && Object.keys(plan.values).length > 0) await writeFields(tracker as never, key, plan.values, log);
        const applied = await applyRefinement(tracker as never, story, { summary: result.summary, description: result.description }, result, this.deps.productName, {
          label: settings.refine.label,
          autoAnswer: settings.refine.autoAnswer,
          ...(plan?.notes.length ? { fieldNotes: plan.notes } : {}),
          ...(settings.refine.needsInfo && settings.needsInfoStatus ? { needsInfoStatus: settings.needsInfoStatus } : {}),
          log,
        });
        movedTo = applied.movedTo;
      } else {
        await tracker.addComment(key, [`${this.deps.productName} suggests this rewrite of the story (nothing was changed). Copy it over the title and description if you agree.`, "", `Title: ${result.summary}`, "", result.description, "", refinedComment(result, this.deps.productName)].join("\n"));
      }
      // The result is on the story itself: a passed label on a board, and the readiness fields.
      if (result.outcome !== "rewritten" || settings.refine.apply) await recordFormat(tracker, key, result, { passedLabel: settings.refine.passedLabel, log });
      await tracker.removeLabel?.(key, settings.refine.label).catch((error: unknown) => log(`Intake: could not remove the ${settings.refine.label} label from ${key}: ${message(error)}`));
      // A story that was waiting for answers and now passes goes back to the status it came from, so nobody has to move it out of Needs Info.
      const waitingStatus = settings.needsInfoStatus;
      if (!movedTo && result.final.requiredFailed === 0 && waitingStatus && was.toLowerCase() === waitingStatus.toLowerCase()) {
        const back = this.deps.returnStatus?.(key);
        if (back) {
          try {
            await tracker.transitionTo(key, back);
            returnedTo = back;
            await tracker.addComment(key, `Every open question is settled and the story passes the format check, so it went back to ${back}.`);
          } catch (error) {
            log(`Intake: could not move ${key} back to ${back}: ${message(error)}`);
          }
        }
      }
      try {
        this.deps.recordRefine?.({ app, key, result, movedTo, returnTo: movedTo && was && was.toLowerCase() !== (waitingStatus ?? "").toLowerCase() ? was : undefined, returnedTo, epicKey: story.epicKey });
      } catch (error) {
        log(`Intake: could not record the refine of ${key}: ${message(error)}`);
      }
      // A picture of each screen the story touches goes on the story. It takes a minute, so the refine does not wait for it.
      if (settings.refine.screenshots && result.outcome === "rewritten" && result.screens.length > 0 && this.deps.captureScreens) {
        void this.deps.captureScreens(app, key, result.screens).catch((error: unknown) => log(`Intake: could not attach screens to ${key}: ${message(error)}`));
      }
      // Forgotten at once, so the label put back after answering is seen on the next poll and not mistaken for work already done.
      store.delete(key);
    } catch (error) {
      mark("failed");
      log(`Intake: could not refine ${key}: ${message(error)}`);
      try {
        this.deps.recordRefine?.({ app, key, error: message(error) });
      } catch {
        // Recording is a convenience.
      }
      await this.tell(tracker, key, `The agent could not refine this story: ${message(error)} The ${settings.refine.label} label was left on it. Take it off and put it back to try again.`);
    }
  }

  /** An author asked for feedback: check the story, tell them what to fix or that it is ready, and start nothing. */
  private async groomOnly(app: Application, key: string) {
    const { settings, store, log } = this.deps;
    const tracker = this.deps.trackerFor(app);
    const mark = (state: IntakeState) => store.set(key, { state, mode: "groom", applicationId: app.id, updatedAt: new Date().toISOString() });
    mark("running");
    try {
      const story = await tracker.getStory(key);
      const report = await this.deps.groom!(app, story);
      if (report.ready) {
        mark("groomed");
        await this.tell(tracker, key, groomComment(report, this.deps.productName), settings.grooming.readyStatus);
      } else {
        mark("needs-info");
        await this.tell(tracker, key, groomComment(report, this.deps.productName), settings.needsInfoStatus);
      }
    } catch (error) {
      mark("failed");
      log(`Intake: could not groom ${key}: ${message(error)}`);
      await this.tell(tracker, key, `The agent could not check this story: ${message(error)}`);
    }
  }

  private async begin(app: Application, key: string, resumed: boolean) {
    const { settings, store, log } = this.deps;
    const tracker = this.deps.trackerFor(app);
    const mark = (state: IntakeState, runId?: string) => store.set(key, { state, runId, applicationId: app.id, updatedAt: new Date().toISOString() });
    // Recorded first, so a second poll or webhook for the same story cannot start it twice.
    mark("running");
    try {
      await this.run(app, key, resumed, tracker, mark);
    } catch (error) {
      if ((error as { status?: number }).status === 409) {
        // An operator already started this story by hand. That run is the one that counts.
        store.delete(key);
        log(`Intake: ${key} is already running. Left to that run.`);
        return;
      }
      mark("failed");
      await this.tell(tracker, key, `The agent could not start this story: ${message(error)}`, settings.failedStatus);
    }
  }

  private async run(app: Application, key: string, resumed: boolean, tracker: IntakeTracker, mark: (state: IntakeState, runId?: string) => void) {
    const { settings, log } = this.deps;
    // Read every time, so a run that continues after a restart is planned from the same labels as when it began.
    const story: Story = await tracker.getStory(key, { fieldNames: [settings.targetBranchField, settings.deployApprovalField].filter(Boolean) });
    if (!resumed && !story.description.trim()) {
      mark("needs-info");
      await this.tell(tracker, key, "The story has no description, so there is nothing to implement. Add the requirement and acceptance criteria, then move it back.", settings.needsInfoStatus);
      return;
    }

    // Where the story deploys comes from its labels. A story deploys to one environment, so two are sent back.
    const choice = deployFromLabels(story.labels, app.delivery.deploy.environments, settings.deployLabelPrefix);
    if (choice.conflict) {
      mark("needs-info");
      await this.tell(tracker, key, `This story has more than one deploy label (${choice.conflict.map((id) => settings.deployLabelPrefix + id).join(", ")}). A story deploys to one environment. Keep one, then move it back.`, settings.needsInfoStatus);
      return;
    }

    // The target branch is a field on the story. The description line is a fallback that can be turned off.
    // A run that only reads (investigating a bug, an analysis, a plan) opens no pull request, so it needs no branch to aim at.
    const reading = readsOnly(argsWithLabels(app.intake?.args ?? [], story.labels, settings.labelArgs).args);
    const target = this.targetBranchOf(story);
    if (!reading && (target.invalid || (!target.branch && app.intake?.requireTargetBranch))) {
      mark("needs-info");
      await this.tell(tracker, key, targetBranchProblem(target, story, settings), settings.needsInfoStatus);
      return;
    }

    // Readiness comes last of the cheap checks: it costs an agent session, so a story already refused above never pays for it.
    let readiness = "";
    if (!resumed && settings.grooming.enabled && this.deps.groom) {
      try {
        // Moving out of the trigger status shows the story is being looked at, and stops a second pick-up.
        if (settings.groomingStatus) await tracker.transitionTo(key, settings.groomingStatus).catch((error) => log(`Intake: could not move ${key} to ${settings.groomingStatus}: ${message(error)}`));
        const report = await this.deps.groom(app, story);
        if (!report.ready) {
          mark("needs-info");
          await this.tell(tracker, key, groomComment(report, this.deps.productName), settings.needsInfoStatus);
          return;
        }
        readiness = ` Ready to build (${report.score}/100).`;
        // In advisory mode the agent's questions are posted for the author to see, and the story goes on.
        if (settings.grooming.analysis === "advisory" && report.analysis && (report.analysis.ambiguities.length > 0 || report.analysis.edgeCases.length > 0)) {
          await this.tell(tracker, key, groomComment(report, this.deps.productName));
        }
      } catch (error) {
        // A grooming fault is not a reason to refuse a story that was asked for.
        log(`Intake: could not groom ${key}: ${message(error)}. Starting it anyway.`);
      }
    }

    // The application may deploy every story by default; a story opts out with its no-deploy label. A label that
    // names an environment and the opt-out label together contradict each other, so the story goes back.
    const optedOut = wantsDeployApproval(story.labels, settings.noDeployLabel);
    if (optedOut && choice.environment) {
      mark("needs-info");
      await this.tell(tracker, key, `This story has both "${settings.noDeployLabel}" and a deploy label (${settings.deployLabelPrefix}${choice.environment}). Keep one, then move it back.`, settings.needsInfoStatus);
      return;
    }
    const labelled = argsWithLabels(optedOut ? argsWithoutDeploy(app.intake?.args ?? []) : app.intake?.args ?? [], story.labels, settings.labelArgs);
    const baseArgs = labelled.args;
    const deploying = Boolean(choice.environment) || baseArgs.some((arg) => arg.startsWith("--deploy="));

    // Approval: asking for one always wins. Asking to skip it works only where the environment allows it.
    const runEnvironment = choice.environment ?? baseArgs.find((arg) => arg.startsWith("--deploy="))?.slice("--deploy=".length);
    const approval = deploying
      ? deployApprovalChoice(story.labels, settings.deployApprovalField ? story.fields?.[settings.deployApprovalField.toLowerCase()] : undefined, { requireLabel: settings.approveDeployLabel, autoLabel: settings.autoApproveDeployLabel })
      : undefined;
    const targetEnvironment = app.delivery.deploy.environments.find((item) => item.id === runEnvironment);
    const allowsAuto = targetEnvironment?.allowAutoApprove === true;
    const autoApprove = approval === "auto" && allowsAuto;
    const approvalNote = approval === "auto" && !allowsAuto && targetEnvironment?.requireApproval ? ` The request to skip the deploy approval was ignored: ${runEnvironment} does not allow it.` : autoApprove ? ` The deploy approval is skipped for ${runEnvironment}, as this story asked.` : "";

    let options: CliOptions;
    try {
      const startFrom = this.deps.startFrom?.(key);
      const stacked = startFrom && startFrom !== target.branch ? [`--start-from=${startFrom}`] : [];
      options = { ...this.deps.parseOptions([key, ...argsWithAutoApprove(argsWithDeployApproval(argsWithBase(argsWithDeploy(baseArgs, choice.environment), target.branch), approval === "required"), autoApprove), ...stacked]), source: "intake" };
    } catch (error) {
      mark("failed");
      await this.tell(tracker, key, `The intake settings for ${app.name} are not valid: ${message(error)}`, settings.failedStatus);
      return;
    }

    const known = app.delivery.deploy.environments.map((item) => item.id).join(", ") || "none";
    const notes = `${approvalNote}${labelled.applied.length ? ` Labels applied: ${labelled.applied.join(", ")}.` : ""}${choice.unknown.length ? ` ${choice.unknown.join(", ")} matches no environment (known: ${known}), so it was ignored.` : ""}`;
    if (!resumed) {
      await this.tell(tracker, key, `${this.deps.productName} picked up this story.${readiness} ${describePlan(options)}${notes}`, settings.claimStatus);
      await this.stamp(app, tracker, key, "devStart");
    }
    const attached = await downloadStoryAttachments(tracker, story, this.deps.attachmentsDir, log);
    // Everything in the story goes to the model provider. A secret in it is a reason to stop, not to send it and hope.
    const security = app.policy?.security;
    if (security && refusesSecrets(security.secrets)) {
      const findings = scanInput({ texts: [{ where: "the description", text: story.description }, ...story.comments.map((text, index) => ({ where: `comment ${index + 1}`, text }))], files: attached }, security.extraPatterns);
      if (findings.length > 0) {
        mark("needs-info");
        const where = [...new Set(findings.map((item) => item.where))].join(", ");
        await this.tell(
          tracker,
          key,
          `${this.deps.productName} did not start this story: it looks like it contains ${describeFindings(findings)} (in ${where}). Anything in a story is sent to the model provider. Remove it, rotate it if it was ever real, then move the story back.`,
          settings.needsInfoStatus
        );
        log(`Intake: ${key} held back, it looks like it contains ${describeFindings(findings)}.`);
        return;
      }
    }
    if (attached.length > 0) options = { ...options, attachments: [...(options.attachments ?? []), ...attached] };
    const started = await this.deps.startRun(options);
    mark("running", started.id);
    log(`Intake: ${key} started as ${started.id}.`);

    await this.conclude(tracker, key, app, started.id, await started.outcome);
  }

  /** Tells the story how a run ended, and remembers it. */
  private async conclude(tracker: IntakeTracker, key: string, app: Application, runId: string | undefined, outcome: RunOutcome) {
    const { settings, store } = this.deps;
    const mark = (state: IntakeState) => store.set(key, { state, runId, applicationId: app.id, updatedAt: new Date().toISOString() });
    if (outcome.kind === "completed") {
      mark("done");
      await this.tell(tracker, key, ["Finished.", ...outcome.lines].join("\n"), settings.doneStatus);
      await this.stamp(app, tracker, key, "endDate");
    } else if (outcome.kind === "waiting") {
      mark("waiting");
      await this.tell(tracker, key, `Stopped: ${outcome.reason}. Resume it from the console when it is ready.`, settings.waitingStatus);
    } else {
      mark("failed");
      await this.tell(tracker, key, `The run failed.\n${outcome.error.slice(0, 1500)}\nMove the story back to ${settings.triggerStatus} to try again.`, settings.failedStatus);
    }
  }

  /**
   * A run an operator started or resumed from the console, such as approving a gate. When its story is in one of the
   * statuses the intake manages, the story follows the run like any other: in progress while it goes, then done,
   * waiting, or failed. A story outside the AI flow is left alone.
   */
  async follow(keys: string[], outcome: Promise<RunOutcome>) {
    await Promise.all(keys.map((key) => this.followOne(key, outcome)));
  }

  private async followOne(key: string, outcome: Promise<RunOutcome>) {
    const { settings, store } = this.deps;
    const app = this.applicationFor(key);
    if (!app) return;
    const tracker = this.deps.trackerFor(app);
    let status: string;
    try {
      status = await tracker.getStatus(key);
    } catch (error) {
      this.deps.log(`Intake: could not read the status of ${key}: ${message(error)}`);
      return;
    }
    const managed = [settings.triggerStatus, settings.groomingStatus, settings.claimStatus, settings.waitingStatus, settings.failedStatus, settings.needsInfoStatus];
    if (!managed.some((name) => name && name.toLowerCase() === status.toLowerCase())) return;
    store.set(key, { state: "running", applicationId: app.id, updatedAt: new Date().toISOString() });
    if (!settings.claimStatus || status.toLowerCase() !== settings.claimStatus.toLowerCase()) {
      await this.tell(tracker, key, "Continuing this story from the console.", settings.claimStatus);
    }
    await this.conclude(tracker, key, app, undefined, await outcome);
  }

  private targetBranchOf(story: Story): TargetBranch {
    const { settings } = this.deps;
    const fromField = settings.targetBranchField ? targetBranchFromField(story.fields?.[settings.targetBranchField.toLowerCase()] ?? "") : {};
    if (fromField.branch || fromField.invalid) return fromField;
    return settings.targetBranchFromDescription ? targetBranchFromDescription(story.description) : {};
  }

  /** Comments and moves the story. A tracker problem is logged and never stops the run. */
  private async tell(tracker: IntakeTracker, key: string, text: string, status?: string) {
    const { settings, log } = this.deps;
    try {
      if (status) await tracker.transitionTo(key, status);
      if (settings.comments) await tracker.addComment(key, text);
    } catch (error) {
      log(`Intake: could not update ${key} in the tracker: ${message(error)}`);
    }
  }
}

/** Whether the arguments make a run that changes no code and opens no pull request. */
export function readsOnly(args: string[]) {
  return args.some((arg) => arg === "--plan-only" || arg === "--only=investigate-bug" || arg === "--only=analysis");
}

/** What to tell the story's author when its target branch is missing or unusable. */
function targetBranchProblem(target: TargetBranch, story: Story, settings: IntakeSettings) {
  const field = settings.targetBranchField;
  const how = field
    ? `Fill in the "${field}" field, for example feature/customer-collaboration, then move the story back.`
    : `Write the branch on its own line in the description, for example "Target branch: feature/customer-collaboration", then move the story back.`;
  if (target.invalid) return `"${target.invalid}" is not a branch name I can use. ${how}`;
  if (field && story.missingFields?.includes(field)) {
    return `The Jira field "${field}" is not on this story. Add it to the screens of this issue type, or ask a Jira admin to. ${how}`;
  }
  return `This story does not say which branch its pull request goes into. ${how}`;
}

function describePlan(options: CliOptions) {
  const delivery = options.delivery;
  const steps = ["implement", "test"];
  if (delivery && delivery.review !== "off") steps.push(`review (${delivery.review}${delivery.reviewAccount ? `, second opinion from ${delivery.reviewAccount}` : ""})`);
  steps.push(`open a pull request into ${options.base ?? "the default branch"}`);
  if (delivery && delivery.merge !== "off") steps.push(delivery.merge === "auto" ? "merge" : "merge after approval");
  if (delivery?.deployEnv) steps.push(`deploy to ${delivery.deployEnv}${delivery.deployApproval ? " after your approval" : delivery.autoApproveDeploy ? " without waiting for approval" : ""}`);
  return `It will ${steps.join(", then ")}.`;
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
