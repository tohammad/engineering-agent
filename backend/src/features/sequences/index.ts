import fs from "node:fs";
import path from "node:path";

/** Stories a person asked to have built one after another, in their own order. Kept in <state.dir>/sequences.json. */
export interface Sequence {
  id: string;
  owner?: string;
  createdAt: string;
  /** Nothing starts before this time. */
  startAt?: string;
  keys: string[];
  /** Each story starts from the branch of the story before it, so they do not conflict. Off: each starts from the base. */
  stack: boolean;
  /** The run request each story is started with, as POST /api/runs takes it. */
  body: Record<string, unknown>;
  state: "active" | "paused" | "finished" | "stopped";
  /** The stories started so far, each with the branch it starts from ("" is the base). */
  started: Record<string, string>;
  /** Stories a person told the sequence to go on without. */
  skipped: string[];
  /** Why a story's last start ended badly. Kept because a run that fails early saves nothing itself. */
  failed: Record<string, { reason: string; at: string }>;
}

/** What a story's saved run says. */
export interface StoryRun {
  finished: boolean;
  /** Why it stopped: a gate, a pause, an error. */
  stoppedFor?: string;
  branch?: string;
  pullRequests: string[];
  updatedAt: string;
}

export interface SequenceDeps {
  stateDir: string;
  /** Starts one story as the person who made the sequence. `ended` gives the reason it did not finish, or nothing when it did. */
  start(sequence: Sequence, key: string, startFrom: string): Promise<{ ended: Promise<string | undefined> }>;
  isActive(key: string): boolean;
  runOf(key: string): StoryRun | undefined;
  /** Whether all of these pull requests are merged. */
  merged(sequence: Sequence, key: string, pullRequests: string[]): Promise<boolean>;
  log(line: string): void;
}

export type StepStatus = "waiting" | "running" | "stuck" | "done" | "skipped";

export interface SequenceStep {
  key: string;
  status: StepStatus;
  reason?: string;
  startedFrom?: string;
  pullRequests: string[];
}

export type SequenceAction = "pause" | "resume" | "stop" | "skip";

/**
 * Builds a list of stories one after another, with no epic and no tracker status involved: each story is an ordinary run. The next one starts
 * when the one before it has finished. One that fails or waits for a person holds the rest back until it is finished, or skipped.
 */
export class Sequences {
  private readonly items: Sequence[];
  private readonly file: string;
  /** Stories started by this process. One started before a restart, and left unfinished by it, is started again. */
  private readonly launched = new Set<string>();
  private ticking = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly deps: SequenceDeps) {
    this.file = path.join(deps.stateDir, "sequences.json");
    this.items = fs.existsSync(this.file) ? (JSON.parse(fs.readFileSync(this.file, "utf8")) as Sequence[]) : [];
  }

  begin(intervalMs = 15_000) {
    this.timer = setInterval(() => void this.tick(), intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Newest first. */
  list(): Sequence[] {
    return [...this.items].reverse();
  }

  get(id: string) {
    return this.items.find((item) => item.id === id);
  }

  add(input: Pick<Sequence, "owner" | "startAt" | "keys" | "stack" | "body">): Sequence {
    const keys = [...new Set(input.keys)];
    if (keys.length === 0) throw new Error("Name at least one story.");
    const taken = keys.find((key) => this.items.some((item) => (item.state === "active" || item.state === "paused") && this.steps(item).some((step) => step.key === key && step.status !== "done" && step.status !== "skipped")));
    if (taken) throw new Error(`${taken} is already in a sequence that is not finished.`);
    const now = new Date();
    const sequence: Sequence = { ...input, keys, id: `seq-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, createdAt: now.toISOString(), state: "active", started: {}, skipped: [], failed: {} };
    this.items.push(sequence);
    this.save();
    this.deps.log(`Sequence ${sequence.id}: ${keys.join(", ")}.`);
    void this.tick();
    return sequence;
  }

  act(id: string, action: SequenceAction, key = ""): Sequence {
    const sequence = this.get(id);
    if (!sequence) throw new Error("No such sequence.");
    if (sequence.state === "finished" || sequence.state === "stopped") throw new Error(`This sequence is ${sequence.state}.`);
    if (action === "skip") {
      const step = this.steps(sequence).find((item) => item.key === key);
      if (!step || step.status === "running" || step.status === "done") throw new Error(`${key || "That story"} cannot be skipped now.`);
      if (!sequence.skipped.includes(key)) sequence.skipped.push(key);
    } else sequence.state = action === "pause" ? "paused" : action === "resume" ? "active" : "stopped";
    this.save();
    void this.tick();
    return sequence;
  }

  /** Where each story stands now. */
  steps(sequence: Sequence): SequenceStep[] {
    return sequence.keys.map((key) => {
      const run = this.deps.runOf(key);
      const started = key in sequence.started;
      const step = (status: StepStatus, reason?: string): SequenceStep => ({ key, status, ...(reason ? { reason } : {}), ...(started ? { startedFrom: sequence.started[key] } : {}), pullRequests: started ? run?.pullRequests ?? [] : [] });
      if (this.deps.isActive(key)) return step("running");
      if (sequence.skipped.includes(key)) return step("skipped");
      if (!started) return step("waiting");
      const failed = sequence.failed[key];
      // A run that went on after the failure, because a person resumed it, says more than the failure does.
      if (failed && (!run || run.updatedAt <= failed.at)) return step("stuck", failed.reason);
      if (run?.finished) return step("done");
      return step("stuck", run?.stoppedFor ?? "stopped before it finished");
    });
  }

  /** Starts what is due. A failure in one sequence never stops the others. */
  async tick(now = new Date()) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const sequence of this.items) {
        if (sequence.state !== "active" || (sequence.startAt && Date.parse(sequence.startAt) > now.getTime())) continue;
        await this.advance(sequence).catch((error) => this.deps.log(`Sequence ${sequence.id}: ${error instanceof Error ? error.message : String(error)}`));
      }
    } finally {
      this.ticking = false;
    }
  }

  private async advance(sequence: Sequence) {
    const steps = this.steps(sequence);
    const index = steps.findIndex((step) => step.status !== "done" && step.status !== "skipped");
    if (index < 0) {
      sequence.state = "finished";
      this.save();
      return;
    }
    const { key, status } = steps[index];
    const interrupted = status === "stuck" && !sequence.failed[key] && !this.launched.has(key) && !this.deps.runOf(key)?.stoppedFor;
    if (status !== "waiting" && !interrupted) return;
    const from = interrupted ? sequence.started[key] : await this.startFrom(sequence, steps.slice(0, index));
    // A person may have paused, stopped or skipped while the pull requests were being looked up.
    if (sequence.state !== "active" || sequence.skipped.includes(key)) return;
    sequence.started[key] = from;
    delete sequence.failed[key];
    this.launched.add(key);
    this.save();
    const fail = (reason: string) => {
      sequence.failed[key] = { reason, at: new Date().toISOString() };
      this.save();
    };
    try {
      const { ended } = await this.deps.start(sequence, key, from);
      this.deps.log(`Sequence ${sequence.id}: started ${key}${from ? ` from ${from}` : ""}.`);
      void ended.then((reason) => {
        if (reason) fail(reason);
        return this.tick();
      });
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }

  /** The branch of the last story that opened a pull request, unless that is merged and so already in the base. */
  private async startFrom(sequence: Sequence, before: SequenceStep[]): Promise<string> {
    const first = String(sequence.body.startFrom ?? "");
    if (!sequence.stack) return first;
    const last = before.filter((step) => step.status === "done" && step.pullRequests.length > 0).pop();
    if (!last) return first;
    return (await this.deps.merged(sequence, last.key, last.pullRequests)) ? "" : this.deps.runOf(last.key)?.branch ?? "";
  }

  private save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(this.items, null, 2));
    fs.renameSync(temp, this.file);
  }
}

/** What a list shows: not the request, which can hold notes and file paths. */
export function publicSequence(sequences: Sequences, sequence: Sequence) {
  const { id, createdAt, startAt, stack, state, body } = sequence;
  return { id, createdAt, startAt, stack, state, only: String(body.only || "full"), base: String(body.base ?? ""), steps: sequences.steps(sequence) };
}
