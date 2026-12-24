import fs from "node:fs";
import path from "node:path";

export type ScheduleKind = "story" | "investigate" | "resolve" | "review";
export const scheduleKinds: ScheduleKind[] = ["story", "investigate", "resolve", "review"];

/**
 * A run, a bug investigation or a pull request review that was asked for now and is to start later: the same request a person would send to start it, and the
 * time. Kept in <state.dir>/schedules.json so a restart does not lose it.
 */
export interface Schedule {
  id: string;
  createdAt: string;
  /** When to start, as an ISO time in UTC. */
  runAt: string;
  /** What is scheduled: a story to build, a bug to investigate or to fix, or a pull request to review. Older schedules are stories. */
  kind?: ScheduleKind;
  /** The run request exactly as POST /api/runs takes it (for a review, the same as POST /api/pr-reviews). */
  body: Record<string, unknown>;
  /** What the request is for, as shown in lists. */
  keys: string[];
  /** Who scheduled it (their email). It runs as them, with their keys, and only they (and administrators) see it. */
  owner?: string;
  status: "scheduled" | "started" | "failed" | "cancelled";
  startedAt?: string;
  /** Ids of the runs it started. */
  runIds?: string[];
  error?: string;
}

const maxAhead = 90 * 24 * 3600 * 1000;
const grace = 60 * 1000;

export function schedulesFile(stateDir: string) {
  return path.join(stateDir, "schedules.json");
}

export function loadSchedules(stateDir: string): Schedule[] {
  const file = schedulesFile(stateDir);
  if (!fs.existsSync(file)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Schedule[];
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === "string" && typeof item.runAt === "string") : [];
  } catch {
    return [];
  }
}

export function saveSchedules(stateDir: string, schedules: Schedule[]) {
  const file = schedulesFile(stateDir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Written beside and renamed, so a crash never leaves half a file.
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(schedules, null, 2));
  fs.renameSync(temp, file);
}

export function newScheduleId(now = new Date()) {
  return `sch-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

/** The time a person asked for, checked: a real time, not in the past, and not more than 90 days away. */
export function parseRunAt(value: unknown, now = new Date()): string {
  const text = String(value ?? "").trim();
  const time = Date.parse(text);
  if (!text || Number.isNaN(time)) throw new Error("Pick a date and time to start the run.");
  if (time < now.getTime() - grace) throw new Error("That time has already passed. Pick a time in the future.");
  if (time > now.getTime() + maxAhead) throw new Error("A run can be scheduled up to 90 days ahead.");
  return new Date(time).toISOString();
}

export function addSchedule(stateDir: string, input: { runAt: string; body: Record<string, unknown>; keys: string[]; kind?: ScheduleKind; owner?: string }, now = new Date()): Schedule {
  const schedule: Schedule = { id: newScheduleId(now), createdAt: now.toISOString(), runAt: input.runAt, ...(input.owner ? { owner: input.owner.trim().toLowerCase() } : {}), ...(input.kind && input.kind !== "story" ? { kind: input.kind } : {}), body: input.body, keys: input.keys, status: "scheduled" };
  saveSchedules(stateDir, [...loadSchedules(stateDir), schedule]);
  return schedule;
}

export function cancelSchedule(stateDir: string, id: string): Schedule | undefined {
  const all = loadSchedules(stateDir);
  const found = all.find((item) => item.id === id);
  if (!found) return undefined;
  if (found.status !== "scheduled") throw new Error(`That run is ${found.status} and can no longer be cancelled.`);
  found.status = "cancelled";
  saveSchedules(stateDir, all);
  return found;
}

/** Upcoming first (soonest first), then what already happened, newest first. */
export function sortSchedules(schedules: Schedule[]) {
  const upcoming = schedules.filter((item) => item.status === "scheduled").sort((a, b) => a.runAt.localeCompare(b.runAt));
  const past = schedules.filter((item) => item.status !== "scheduled").sort((a, b) => b.runAt.localeCompare(a.runAt));
  return [...upcoming, ...past];
}

/** What a schedule may show to the browser: the request body can hold notes and file paths, which a list does not need. */
export function publicSchedule({ body, ...rest }: Schedule) {
  return { ...rest, kind: rest.kind ?? ("story" as ScheduleKind), notes: typeof body.notes === "string" ? body.notes.slice(0, 200) : "", deploy: body.delivery && typeof body.delivery === "object" ? String((body.delivery as { deployEnv?: unknown }).deployEnv ?? "") : "" };
}

export type StartScheduled = (body: Record<string, unknown>, schedule: Schedule) => Promise<string[]>;

/**
 * Starts the schedules that are due. A schedule is marked started before the run is asked for, so a slow start or a
 * second tick can never run it twice; a run that fails to start is marked failed with the reason. A schedule missed
 * while the server was down starts as soon as the server is back.
 */
export class Scheduler {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;

  constructor(
    private readonly stateDir: string,
    private readonly start: StartScheduled,
    private readonly log: (message: string) => void = () => {},
    private readonly intervalMs = 15_000
  ) {}

  begin() {
    void this.tick();
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick(now = new Date()) {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const all = loadSchedules(this.stateDir);
      const due = all.filter((item) => item.status === "scheduled" && Date.parse(item.runAt) <= now.getTime());
      if (due.length === 0) return;
      for (const item of due) {
        item.status = "started";
        item.startedAt = now.toISOString();
      }
      saveSchedules(this.stateDir, all);
      for (const item of due) {
        try {
          item.runIds = await this.start(item.body, item);
          this.log(`Scheduled ${item.kind && item.kind !== "story" ? item.kind : "run"} ${item.keys.join(", ")} started as ${item.runIds.join(", ")}.`);
        } catch (error) {
          item.status = "failed";
          item.error = error instanceof Error ? error.message : String(error);
          this.log(`Scheduled run ${item.keys.join(", ")} did not start: ${item.error}`);
        }
        // Saved after each, so a crash between two keeps the first one's result.
        const latest = loadSchedules(this.stateDir);
        const index = latest.findIndex((entry) => entry.id === item.id);
        if (index >= 0) latest[index] = item;
        saveSchedules(this.stateDir, latest);
      }
    } finally {
      this.ticking = false;
    }
  }
}
