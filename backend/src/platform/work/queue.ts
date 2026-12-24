import fs from "node:fs";
import path from "node:path";

import { currentActor, runAs } from "../usercredentials/actor.js";

/** What kind of agent work a job is. The console groups, colours and estimates by it. */
export type WorkKind = "run" | "review" | "refine" | "epic" | "adhoc" | "data" | "audit" | "timesheet";

export interface WorkJob {
  /** What the console calls it: a run's id, a review's id, a draft id. Unique among what is waiting or running. */
  id: string;
  kind: WorkKind;
  title: string;
  /** Who asked, so the list can show whose it is. */
  owner?: string;
}

export interface WorkSlot extends WorkJob {
  queuedAt: string;
  startedAt?: string;
}

export interface QueueSnapshot {
  limit: number;
  running: WorkSlot[];
  queued: Array<WorkSlot & { position: number }>;
  /** The usual time one job of each kind takes, in seconds: the middle of the last ones. Absent for a kind with fewer than three finished. */
  typical: Partial<Record<WorkKind, number>>;
}

/** What waiting jobs are told when someone takes them out of the line. */
export class QueueCancelled extends Error {
  constructor(id: string) {
    super(`${id} was taken out of the queue before it started.`);
    this.name = "QueueCancelled";
  }
}

interface Waiting {
  slot: WorkSlot;
  start: () => void;
  cancel: () => void;
}

const kept = 30;

/**
 * Every job that starts an agent session goes through here, so a few can run at once and the rest wait their turn instead of all starting
 * together and slowing the machine and the quota. First come, first served. A job that finishes or fails frees its slot at once. Nothing in a
 * job may wait on another queued job (it would hold its slot while it waits), so only the top of a piece of work goes through the queue.
 * It also remembers how long jobs of each kind took, for the estimates.
 */
export class WorkQueue {
  private limit = 3;
  private readonly running = new Map<string, WorkSlot>();
  private readonly waiting: Waiting[] = [];
  private durations: Partial<Record<WorkKind, number[]>> = {};
  private file: string | undefined;

  configure(options: { limit?: number; stateDir?: string }) {
    if (options.limit !== undefined) this.limit = Math.max(1, Math.floor(options.limit));
    if (options.stateDir) {
      this.file = path.join(options.stateDir, "work-durations.json");
      try {
        this.durations = JSON.parse(fs.readFileSync(this.file, "utf8"));
      } catch {
        this.durations = {};
      }
    }
    this.pump();
  }

  /** Runs fn when a slot is free. `onWait` is told the position while it waits, so the job can say so. */
  run<T>(job: WorkJob, fn: () => Promise<T>, onWait?: (position: number) => void): Promise<T> {
    if (this.running.has(job.id) || this.waiting.some((item) => item.slot.id === job.id)) return Promise.reject(new Error(`${job.id} is already running or waiting.`));
    const slot: WorkSlot = { ...job, queuedAt: new Date().toISOString() };
    // A waiting job is started by whichever job finishes before it, so it would run with that other person's keys. It is pinned to the
    // person who queued it instead.
    const actor = currentActor();
    return new Promise<T>((resolve, reject) => {
      const go = () => {
        slot.startedAt = new Date().toISOString();
        this.running.set(slot.id, slot);
        const began = Date.now();
        runAs(actor, fn).then(
          (value) => {
            this.finish(slot, began, true);
            resolve(value);
          },
          (error) => {
            this.finish(slot, began, false);
            reject(error);
          }
        );
      };
      if (this.running.size < this.limit && this.waiting.length === 0) return go();
      this.waiting.push({ slot, start: go, cancel: () => reject(new QueueCancelled(slot.id)) });
      onWait?.(this.waiting.length);
    });
  }

  private finish(slot: WorkSlot, began: number, ok: boolean) {
    this.running.delete(slot.id);
    // A failure says little about how long the work takes, so only the jobs that finished count.
    if (ok) this.remember(slot.kind, (Date.now() - began) / 1000);
    this.pump();
  }

  private pump() {
    while (this.waiting.length && this.running.size < this.limit) this.waiting.shift()!.start();
  }

  /** Takes a job that has not started out of the line. A running job is not touched. */
  cancel(id: string): boolean {
    const at = this.waiting.findIndex((item) => item.slot.id === id);
    if (at < 0) return false;
    const [item] = this.waiting.splice(at, 1);
    item.cancel();
    return true;
  }

  isQueued(id: string) {
    return this.waiting.some((item) => item.slot.id === id);
  }

  isRunning(id: string) {
    return this.running.has(id);
  }

  /** 1 for the next to start, or 0 when it is not waiting. */
  position(id: string) {
    return this.waiting.findIndex((item) => item.slot.id === id) + 1;
  }

  private remember(kind: WorkKind, seconds: number) {
    if (!Number.isFinite(seconds) || seconds < 1) return;
    this.durations[kind] = [...(this.durations[kind] ?? []), Math.round(seconds)].slice(-kept);
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.durations));
    } catch {
      // Estimates only: nothing fails because they could not be saved.
    }
  }

  typical(): QueueSnapshot["typical"] {
    const out: QueueSnapshot["typical"] = {};
    for (const [kind, values] of Object.entries(this.durations) as Array<[WorkKind, number[]]>) {
      if (values.length < 3) continue;
      const sorted = [...values].sort((a, b) => a - b);
      out[kind] = sorted[Math.floor(sorted.length / 2)];
    }
    return out;
  }

  snapshot(): QueueSnapshot {
    return {
      limit: this.limit,
      running: [...this.running.values()],
      queued: this.waiting.map((item, index) => ({ ...item.slot, position: index + 1 })),
      typical: this.typical(),
    };
  }
}

/** The one queue of this server. */
export const agentQueue = new WorkQueue();
