import type { ScmProvider } from "../../connectors/scm/types.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";
import type { IntakeSettings } from "../../pipeline/intake/settings.js";
import type { Application } from "../../types.js";
import { classify, nextActions, orderChain, type ChainStory, type NextActions } from "./model.js";
import { EpicRunStore, type EpicRun } from "./store.js";

export interface EpicRunDeps {
  stateDir: string;
  applications: () => Application[];
  trackerFor: (app: Application) => IssueTracker;
  scmFor: (app: Application) => ScmProvider;
  /** The intake builds each story. Absent when it is off, and then no epic run can start. */
  intake?: {
    receive(key: string): Promise<{ accepted: boolean; reason?: string }>;
    /** queued, running, or the intake's saved state of the story. */
    stateOf(key: string): string | undefined;
  };
  settings: Pick<IntakeSettings, "triggerStatus" | "claimStatus" | "groomingStatus" | "waitingStatus" | "failedStatus" | "needsInfoStatus" | "doneStatus" | "targetBranchField" | "noDeployLabel">;
  /** Runs the work as the person who started the epic run, with their keys. */
  runAsOwner: <T>(owner: string | undefined, work: () => Promise<T>) => Promise<T>;
  /** The branch and pull requests the story's saved run has. */
  runState: (key: string) => { branch?: string; pullRequests: Array<{ url?: string; branch?: string }> } | null;
  log: (line: string) => void;
}

export interface EpicRunView {
  run: EpicRun;
  chain: ChainStory[];
  leftOut: Array<{ key: string; reason: string }>;
  next: NextActions;
}

const issueKey = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/**
 * Delivers an epic's stories as a stack of pull requests. It never builds anything itself: it picks the next story, sets the branch the
 * story starts from in the tracker, and hands the story to the intake, which builds it as it builds any story. Each pass reads the tracker,
 * the intake and the saved runs again, so a restart loses nothing.
 */
export class EpicRuns {
  readonly store: EpicRunStore;
  private readonly busy = new Set<string>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: EpicRunDeps) {
    this.store = new EpicRunStore(deps.stateDir);
  }

  /** Checks every active epic run now and then every minute. */
  begin(intervalMs = 60_000) {
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
    setTimeout(() => void this.tick(), 15_000).unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async start(input: { applicationId: string; epicKey: string; base: string; exclude: string[]; deploy?: boolean; prInto?: "base" | "previous"; owner?: string }): Promise<EpicRunView> {
    if (!this.deps.intake) throw new Error("An epic run hands its stories to the intake, and the intake is off (intake.enabled).");
    const epicKey = input.epicKey.trim().toUpperCase();
    if (!issueKey.test(epicKey)) throw new Error("Choose an epic.");
    const before = this.store.get(epicKey);
    if (before?.state === "active") throw new Error(`${epicKey} is already running.`);
    const now = new Date().toISOString();
    // A run started again keeps what it knew: which branch each story was handed over with, and what was merged or moved.
    const run: EpicRun = {
      released: {},
      retargeted: [],
      merged: [],
      ...before,
      epicKey,
      applicationId: input.applicationId,
      owner: input.owner,
      base: input.base.trim() || "master",
      exclude: input.exclude.map((key) => key.trim().toUpperCase()).filter(Boolean),
      deploy: input.deploy === true,
      prInto: input.prInto ?? "base",
      state: "active",
      message: "Started.",
      startedAt: now,
      updatedAt: now,
    };
    // The chain is read once before saving, so a cycle or an unknown epic is refused straight away.
    const view = await this.view(run);
    this.store.save(run);
    this.deps.log(`Epic run ${epicKey}: started, ${view.chain.length} stories from ${run.base}.`);
    await this.tickOne(epicKey);
    return this.get(epicKey);
  }

  pause(key: string) {
    return this.setState(key, "paused", "Paused. Stories already handed over carry on; no new one is started.");
  }

  async resume(key: string) {
    const run = this.setState(key, "active", "Resumed.");
    await this.tickOne(run.epicKey);
    return this.store.get(run.epicKey);
  }

  private setState(key: string, state: EpicRun["state"], message: string) {
    const run = this.store.get(key);
    if (!run) throw new Error(`There is no epic run for ${key}.`);
    const next = { ...run, state, message };
    this.store.save(next);
    return next;
  }

  /** The run with its chain as it is now. Reads the tracker as the run's owner. */
  async get(key: string): Promise<EpicRunView> {
    const run = this.store.get(key);
    if (!run) throw new Error(`There is no epic run for ${key}.`);
    return this.view(run);
  }

  private application(id: string) {
    const app = this.deps.applications().find((item) => item.id === id && item.enabled);
    if (!app) throw new Error(`Application ${id} is not enabled.`);
    return app;
  }

  private view(run: EpicRun): Promise<EpicRunView> {
    return this.deps.runAsOwner(run.owner, () => this.gather(run));
  }

  /** Reads the epic's stories and works out where each stands and what comes next. */
  private async gather(run: EpicRun): Promise<EpicRunView> {
    const app = this.application(run.applicationId);
    const tracker = this.deps.trackerFor(app);
    if (!tracker.listRoadmap) throw new Error(`${tracker.label} cannot list an epic's stories with their links.`);
    const issues = await tracker.listRoadmap(run.epicKey);
    const { keys, leftOut } = orderChain(issues, run.epicKey, run.exclude);
    const byKey = new Map(issues.map((issue) => [issue.key, issue]));
    const { settings } = this.deps;
    const names = { active: [settings.triggerStatus, settings.claimStatus ?? "", settings.groomingStatus ?? ""], stuck: [settings.waitingStatus ?? "", settings.failedStatus ?? "", settings.needsInfoStatus ?? ""], delivered: [settings.doneStatus ?? ""] };
    const scm = this.deps.scmFor(app);
    const chain: ChainStory[] = [];
    for (const key of keys) {
      const issue = byKey.get(key)!;
      const saved = this.deps.runState(key);
      const pullRequests = (saved?.pullRequests ?? []).map((item) => item.url ?? "").filter(Boolean);
      const facts = {
        key,
        summary: issue.summary,
        jiraStatus: issue.status,
        category: issue.statusCategory,
        intake: this.deps.intake?.stateOf(key),
        branch: saved?.branch ?? saved?.pullRequests.find((item) => item.branch)?.branch,
        pullRequests,
        released: run.released[key],
        merged: run.merged.includes(key),
        retargeted: run.retargeted.includes(key),
      };
      const story: ChainStory = { ...facts, ...classify(facts, names) };
      // Merged never changes back, so Bitbucket is asked only for a built story that is not known to be merged yet.
      if (!story.merged && pullRequests.length > 0 && (story.status === "delivered" || story.status === "done") && scm.pullRequestStatus) {
        const states = await Promise.all(pullRequests.map((url) => scm.pullRequestStatus!(url).then((found) => found.state).catch(() => "")));
        if (states.every((state) => state === "MERGED")) {
          story.merged = true;
          run.merged = [...run.merged, key];
        }
      }
      chain.push(story);
    }
    return { run, chain, leftOut, next: nextActions(chain, run.base, run.prInto === "base") };
  }

  /**
   * The branch a story starts from when an epic run stacked it on the story before it while its pull request goes to the base. The intake
   * asks this when it builds the story's run. Undefined for a story no such run handed over, or one that starts from the base itself.
   */
  startFrom(key: string): string | undefined {
    for (const run of this.store.list()) {
      const from = run.prInto === "base" ? run.released[key] : undefined;
      if (from && from !== run.base) return from;
    }
    return undefined;
  }

  /** One pass over every active epic run. A failure in one never stops the others. */
  async tick() {
    for (const run of this.store.list()) if (run.state === "active") await this.tickOne(run.epicKey);
  }

  private async tickOne(key: string) {
    if (this.busy.has(key)) return;
    this.busy.add(key);
    const run = this.store.get(key);
    try {
      if (!run || run.state !== "active") return;
      await this.deps.runAsOwner(run.owner, async () => {
        const { next } = await this.gather(run);
        const app = this.application(run.applicationId);
        for (const item of next.retarget) await this.retarget(app, run, item);
        if (next.release) await this.handOver(app, run, next.release.key, next.release.from);
        // Nothing to start and nothing to wait for: once the last pull requests are moved to the base, every story is delivered into it.
        const finished = !next.release && !next.waitingOn;
        if (finished) run.state = "finished";
        run.message = next.release
          ? `Handed over ${next.release.key}, starting from ${next.release.from}.`
          : next.waitingOn
            ? `Waiting on ${next.waitingOn.key}: ${next.waitingOn.reason}.`
            : `Finished: every story is delivered into ${run.base}.`;
      });
    } catch (error) {
      if (run) run.message = error instanceof Error ? error.message : String(error);
      this.deps.log(`Epic run ${key}: ${run?.message ?? error}`);
    } finally {
      if (run) this.store.save(run);
      this.busy.delete(key);
    }
  }

  /**
   * Sets the branch the story starts from, labels it to skip its deploy (unless the run deploys each story), moves it to the intake's trigger
   * status, and asks the intake to take it.
   */
  private async handOver(app: Application, run: EpicRun, key: string, from: string) {
    const tracker = this.deps.trackerFor(app);
    const { targetBranchField, triggerStatus, noDeployLabel } = this.deps.settings;
    // The Target branch is where the pull request goes: the base, or (in a run that stacks pull requests) the branch it starts from.
    const target = run.prInto === "base" ? run.base : from;
    if (!tracker.setFields || !targetBranchField) throw new Error(`Cannot set where ${key}'s pull request goes: no "Target branch" field is configured.`);
    const { skipped } = await tracker.setFields(key, { [targetBranchField]: target });
    if (skipped.length > 0) throw new Error(`${key} has no "${targetBranchField}" field, so its pull request cannot be pointed at ${target}.`);
    if (!run.deploy) {
      if (!tracker.addLabel || !noDeployLabel) throw new Error(`Cannot label ${key} to skip its deploy, so it is not handed over. Start the run with "Deploy each story" to deploy it.`);
      await tracker.addLabel(key, noDeployLabel);
    }
    await tracker.transitionTo(key, triggerStatus);
    run.released = { ...run.released, [key]: from };
    const taken = await this.deps.intake!.receive(key);
    if (!taken.accepted) throw new Error(`The intake did not take ${key}: ${taken.reason ?? "no reason given"}.`);
    this.deps.log(`Epic run ${run.epicKey}: handed over ${key}, starting from ${from}, pull request into ${target}.`);
  }

  /** Points a stacked story's pull requests at the base, now that the story it was stacked on is merged. */
  private async retarget(app: Application, run: EpicRun, item: NextActions["retarget"][number]) {
    const scm = this.deps.scmFor(app);
    if (!scm.updatePullRequestDestination) throw new Error(`${scm.label} cannot move a pull request to another branch; move ${item.key}'s by hand to ${item.to}.`);
    for (const url of item.urls) await scm.updatePullRequestDestination(url, item.to);
    run.retargeted = [...run.retargeted, item.key];
    this.deps.log(`Epic run ${run.epicKey}: ${item.key}'s pull request now goes into ${item.to}.`);
  }
}
