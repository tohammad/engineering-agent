import type { RoadmapIssue } from "../../connectors/trackers/types.js";

export type ItemState = "done" | "active" | "needs-info" | "blocked" | "todo";
export type Rag = "green" | "amber" | "red" | "grey";

export interface RoadmapItem {
  key: string;
  summary: string;
  type: string;
  status: string;
  state: ItemState;
  rag: Rag;
  /** 0 for what can start now, 1 for what waits for wave 0, and so on. */
  wave: number;
  blockedBy: string[];
  /** 0 to 100. */
  progress: number;
  subtasks: { done: number; total: number };
  /** Start and end as ISO times. Actual for what has happened, estimated for what has not. */
  start: string;
  end: string;
  /** true when start (and, for a finished item, end) are what happened and not an estimate. */
  actualStart: boolean;
  finished: boolean;
  /** Days it has been in progress, for an item that is. */
  runningDays?: number;
  onCriticalPath: boolean;
}

export interface Roadmap {
  epic: { key: string; summary: string; status: string };
  generatedAt: string;
  progress: number;
  counts: Record<ItemState, number>;
  total: number;
  start?: string;
  /** When the last unfinished story is expected to finish, or undefined when all are done. */
  eta?: string;
  /** Typical days for one story, from the finished ones (or the default when none is). */
  daysPerStory: number;
  /** How many stories were assumed to run at once. */
  concurrency: number;
  waves: number;
  items: RoadmapItem[];
  /** What needs a person, most urgent first. */
  attention: Array<{ key: string; why: string }>;
  /** What can start next. */
  next: string[];
  criticalPath: string[];
}

export interface RoadmapInput {
  epic: { key: string; summary: string; status: string };
  issues: RoadmapIssue[];
  now?: Date;
  /** Stories that can be worked on at once. */
  concurrency?: number;
  /** Days one story takes when none has finished yet. */
  defaultDays?: number;
  /** Also draw tasks and bugs. By default only stories are, unless the epic has none. */
  includeAll?: boolean;
}

const day = 86_400_000;
const waiting = /info|hold|wait|blocked/i;

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
};

/**
 * The roadmap of an epic: where each story is, what it waits for, and when it should be done. What has happened is read from the tracker; what
 * has not is estimated from the stories that finished (how long one takes) and from how many can run at once, never promised.
 */
export function buildRoadmap(input: RoadmapInput): Roadmap {
  const now = input.now ?? new Date();
  const concurrency = Math.max(1, input.concurrency ?? 3);
  const direct = input.issues.filter((issue) => !/sub-?task/i.test(issue.type) && issue.parentKey === input.epic.key);
  const storiesOnly = direct.filter((issue) => /story/i.test(issue.type));
  const stories = input.includeAll || storiesOnly.length === 0 ? direct : storiesOnly;
  const keys = new Set(stories.map((story) => story.key));
  const subtasks = new Map<string, { done: number; total: number }>();
  for (const issue of input.issues) {
    if (!/sub-?task/i.test(issue.type)) continue;
    const entry = subtasks.get(issue.parentKey) ?? { done: 0, total: 0 };
    entry.total += 1;
    if (issue.statusCategory === "done") entry.done += 1;
    subtasks.set(issue.parentKey, entry);
  }
  const byKey = new Map(stories.map((story) => [story.key, story]));
  const blockers = (story: RoadmapIssue) => story.blockedBy.filter((key) => keys.has(key) && key !== story.key);

  // Wave: the longest chain of blockers behind a story. A cycle is cut, never followed.
  const waveOf = new Map<string, number>();
  const wave = (key: string, trail: Set<string>): number => {
    if (waveOf.has(key)) return waveOf.get(key)!;
    if (trail.has(key)) return 0;
    trail.add(key);
    const value = Math.max(-1, ...blockers(byKey.get(key)!).map((other) => wave(other, trail))) + 1;
    trail.delete(key);
    waveOf.set(key, value);
    return value;
  };
  for (const story of stories) wave(story.key, new Set());

  const stateOf = (story: RoadmapIssue): ItemState => {
    if (story.statusCategory === "done") return "done";
    if (waiting.test(story.status) && story.statusCategory !== "indeterminate") return "needs-info";
    // A story whose steps have started is in progress, even when nobody moved the story itself.
    if (story.statusCategory === "indeterminate" || (subtasks.get(story.key)?.done ?? 0) > 0) return "active";
    return blockers(story).some((key) => byKey.get(key)!.statusCategory !== "done") ? "blocked" : "todo";
  };

  const finishedDays = stories
    .filter((story) => story.statusCategory === "done" && story.startedAt && story.doneAt)
    .map((story) => (new Date(story.doneAt!).getTime() - new Date(story.startedAt!).getTime()) / day)
    .filter((days) => days > 0);
  const daysPerStory = Math.max(0.25, finishedDays.length ? median(finishedDays) : input.defaultDays ?? 1);
  const duration = daysPerStory * day;

  const progressOf = (story: RoadmapIssue, state: ItemState) => {
    const parts = subtasks.get(story.key);
    if (state === "done") return 100;
    if (state === "active") return parts && parts.total > 0 ? Math.min(90, Math.max(10, Math.round((parts.done / parts.total) * 100))) : 40;
    return 0;
  };

  const order = [...stories].sort((a, b) => waveOf.get(a.key)! - waveOf.get(b.key)! || a.key.localeCompare(b.key, undefined, { numeric: true }));
  const slots = Array.from({ length: concurrency }, () => now.getTime());
  const times = new Map<string, { start: number; end: number; actualStart: boolean }>();

  // What is already in progress holds a slot until it should finish.
  for (const story of order) {
    if (stateOf(story) !== "active") continue;
    const started = story.startedAt ? new Date(story.startedAt).getTime() : now.getTime();
    const left = Math.max(duration * (1 - progressOf(story, "active") / 100), duration * 0.15);
    const end = now.getTime() + left;
    times.set(story.key, { start: Math.min(started, now.getTime()), end, actualStart: Boolean(story.startedAt) });
    slots.sort((a, b) => a - b);
    slots[0] = Math.max(slots[0], end);
  }
  for (const story of order) {
    const state = stateOf(story);
    if (state === "done") {
      const valid = (iso: string | undefined, fallback: number) => { const time = iso ? new Date(iso).getTime() : NaN; return Number.isNaN(time) ? fallback : time; };
      const end = valid(story.doneAt, now.getTime());
      const start = valid(story.startedAt ?? story.created, end);
      times.set(story.key, { start: Math.min(start, end), end, actualStart: Boolean(story.startedAt) });
    } else if (state !== "active") {
      slots.sort((a, b) => a - b);
      const after = Math.max(now.getTime(), ...blockers(story).map((key) => times.get(key)?.end ?? now.getTime()));
      const start = Math.max(slots[0], after);
      times.set(story.key, { start, end: start + duration, actualStart: false });
      slots[0] = start + duration;
    }
  }

  const items: RoadmapItem[] = order.map((story) => {
    const state = stateOf(story);
    const time = times.get(story.key)!;
    const running = state === "active" && story.startedAt ? (now.getTime() - new Date(story.startedAt).getTime()) / day : undefined;
    const idle = (now.getTime() - (Number.isNaN(new Date(story.startedAt ?? story.created).getTime()) ? now.getTime() : new Date(story.startedAt ?? story.created).getTime())) / day;
    const rag: Rag =
      state === "done" ? "green"
      : state === "active" ? (running !== undefined && running > daysPerStory * 4 ? "red" : running !== undefined && running > daysPerStory * 2 ? "amber" : "green")
      : state === "needs-info" ? (idle > 1 ? "red" : "amber")
      : state === "blocked" ? "amber"
      : "grey";
    return {
      key: story.key,
      summary: story.summary,
      type: story.type,
      status: story.status,
      state,
      rag,
      wave: waveOf.get(story.key)!,
      blockedBy: blockers(story),
      progress: progressOf(story, state),
      subtasks: subtasks.get(story.key) ?? { done: 0, total: 0 },
      start: new Date(time.start).toISOString(),
      end: new Date(time.end).toISOString(),
      actualStart: time.actualStart,
      finished: state === "done",
      ...(running !== undefined ? { runningDays: Math.round(running * 10) / 10 } : {}),
      onCriticalPath: false,
    };
  });

  // The critical path: from the story that ends last, back through whichever blocker ends last.
  const open = items.filter((item) => !item.finished);
  const criticalPath: string[] = [];
  let tail: RoadmapItem | undefined = [...open].sort((a, b) => b.end.localeCompare(a.end))[0];
  while (tail && !criticalPath.includes(tail.key)) {
    criticalPath.unshift(tail.key);
    const current: RoadmapItem = tail;
    tail = items.filter((item) => current.blockedBy.includes(item.key) && !item.finished).sort((a, b) => b.end.localeCompare(a.end))[0];
  }
  for (const item of items) item.onCriticalPath = criticalPath.includes(item.key);

  const counts: Record<ItemState, number> = { done: 0, active: 0, "needs-info": 0, blocked: 0, todo: 0 };
  for (const item of items) counts[item.state] += 1;
  const progress = items.length ? Math.round(items.reduce((sum, item) => sum + item.progress, 0) / items.length) : 0;
  const attention = items
    .filter((item) => item.state === "needs-info" || item.rag === "red" || item.rag === "amber")
    .filter((item) => item.state !== "done" && item.state !== "blocked")
    .map((item) => ({ key: item.key, why: item.state === "needs-info" ? `${item.status}: it needs an answer before it can go on.` : `In progress for ${item.runningDays} days, typically ${Math.round(daysPerStory * 10) / 10}.` }));
  const next = items.filter((item) => item.state === "todo").slice(0, 3).map((item) => item.key);

  return {
    epic: input.epic,
    generatedAt: now.toISOString(),
    progress,
    counts,
    total: items.length,
    ...(items.length ? { start: items.map((item) => item.start).sort()[0] } : {}),
    ...(open.length ? { eta: open.map((item) => item.end).sort().at(-1)! } : {}),
    daysPerStory: Math.round(daysPerStory * 10) / 10,
    concurrency,
    waves: items.length ? Math.max(...items.map((item) => item.wave)) + 1 : 0,
    items,
    attention,
    next,
    criticalPath,
  };
}
