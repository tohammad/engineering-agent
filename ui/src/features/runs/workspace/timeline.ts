import { PlanItem, RunEvent, TestSummary, ToolKind } from "../../../api";

/** A tool call with its start and end merged. */
export interface ToolItem {
  type: "tool";
  id: string;
  seq: number;
  at: string;
  phase?: string;
  tool: string;
  kind: ToolKind;
  title: string;
  target?: string;
  command?: string;
  added?: number;
  removed?: number;
  status: "running" | "ok" | "failed";
  durationMs?: number;
  test?: TestSummary;
  output?: string;
}

type Of<T extends RunEvent["type"]> = Extract<RunEvent, { type: T }>;

export type FeedItem =
  | ToolItem
  | { type: "phase"; seq: number; at: string; phase: string; status: "running" | "done" | "failed"; durationMs?: number; message?: string }
  | Of<"message">
  | Of<"log">
  | Of<"subtask">
  | Of<"report">
  | Of<"integration">
  | Of<"gate">
  | Of<"run_start">
  | Of<"run_end">;

export interface PhaseTiming {
  startedAt: string;
  durationMs?: number;
  status: "running" | "done" | "failed";
}

export interface ChangedFile {
  path: string;
  repository: string;
  file: string;
  added: number;
  removed: number;
  edits: number;
  created: boolean;
  at: string;
}

export interface Timeline {
  attempts: Array<{ seq: number; attempt: number; at: string }>;
  start?: Of<"run_start">;
  end?: Of<"run_end">;
  phases: Record<string, PhaseTiming>;
  feed: FeedItem[];
  tools: ToolItem[];
  running?: ToolItem;
  lastMessage?: Of<"message">;
  plan: PlanItem[];
  files: ChangedFile[];
  testRuns: Array<ToolItem & { test: TestSummary }>;
  integration: Array<Of<"integration">>;
  reports: Array<Of<"report">>;
  subtasks: Array<Of<"subtask">>;
  counts: { reads: number; searches: number; commands: number; edits: number };
}

// Stage start and end are shown as phase markers, so these log lines would only repeat them.
const quietLogs = /^(Starting|Resuming|Finished) [a-z_]+(\.| \()|^Approval accepted/;

/** Builds the views of one attempt from the run's events. attemptSeq picks the attempt; by default the latest. */
export function buildTimeline(all: RunEvent[], attemptSeq?: number): Timeline {
  const attempts = all.filter((event): event is Of<"run_start"> => event.type === "run_start").map((event) => ({ seq: event.seq, attempt: event.attempt, at: event.at }));
  const from = attemptSeq ?? attempts.at(-1)?.seq ?? 0;
  const next = attempts.find((item) => item.seq > from)?.seq ?? Number.POSITIVE_INFINITY;
  const events = all.filter((event) => event.seq >= from && event.seq < next);

  const timeline: Timeline = {
    attempts,
    phases: {},
    feed: [],
    tools: [],
    plan: [],
    files: [],
    testRuns: [],
    integration: [],
    reports: [],
    subtasks: [],
    counts: { reads: 0, searches: 0, commands: 0, edits: 0 },
  };
  const tools = new Map<string, ToolItem>();
  const files = new Map<string, ChangedFile>();
  const phaseItems = new Map<string, Extract<FeedItem, { type: "phase" }>>();

  for (const event of events) {
    switch (event.type) {
      case "run_start":
        timeline.start = event;
        timeline.feed.push(event);
        break;
      case "run_end":
        timeline.end = event;
        timeline.feed.push(event);
        break;
      case "phase_start": {
        if (!event.phase) break;
        timeline.phases[event.phase] = { startedAt: event.at, status: "running" };
        const item = { type: "phase" as const, seq: event.seq, at: event.at, phase: event.phase, status: "running" as const };
        phaseItems.set(event.phase, item);
        timeline.feed.push(item);
        break;
      }
      case "phase_end": {
        if (!event.phase) break;
        const timing = timeline.phases[event.phase] ?? { startedAt: event.at, status: "running" };
        timeline.phases[event.phase] = { ...timing, durationMs: event.durationMs, status: event.status };
        const item = phaseItems.get(event.phase);
        if (item) Object.assign(item, { status: event.status, durationMs: event.durationMs, message: event.message });
        break;
      }
      case "tool_start": {
        const item: ToolItem = {
          type: "tool",
          id: event.id,
          seq: event.seq,
          at: event.at,
          phase: event.phase,
          tool: event.tool,
          kind: event.kind,
          title: event.title,
          target: event.target,
          command: event.command,
          added: event.added,
          removed: event.removed,
          status: "running",
        };
        tools.set(event.id, item);
        timeline.tools.push(item);
        // The plan has its own tab; its tool calls would only clutter the feed.
        if (event.kind !== "plan") timeline.feed.push(item);
        if (event.kind === "read") timeline.counts.reads += 1;
        if (event.kind === "search") timeline.counts.searches += 1;
        if (event.kind === "command" || event.kind === "test") timeline.counts.commands += 1;
        if ((event.kind === "edit" || event.kind === "write") && event.target) {
          timeline.counts.edits += 1;
          const slash = event.target.indexOf("/");
          const current = files.get(event.target) ?? {
            path: event.target,
            repository: slash > 0 ? event.target.slice(0, slash) : "",
            file: slash > 0 ? event.target.slice(slash + 1) : event.target,
            added: 0,
            removed: 0,
            edits: 0,
            created: event.kind === "write",
            at: event.at,
          };
          current.added += event.added ?? 0;
          current.removed += event.removed ?? 0;
          current.edits += 1;
          current.at = event.at;
          files.set(event.target, current);
        }
        break;
      }
      case "tool_end": {
        const item = tools.get(event.id);
        if (!item) break;
        item.status = event.ok ? "ok" : "failed";
        item.durationMs = event.durationMs;
        item.output = event.output;
        if (event.test) {
          item.test = event.test;
          timeline.testRuns.push(item as ToolItem & { test: TestSummary });
        }
        break;
      }
      case "plan":
        timeline.plan = event.items;
        break;
      case "message":
        timeline.lastMessage = event;
        timeline.feed.push(event);
        break;
      case "log":
        if (!quietLogs.test(event.text)) timeline.feed.push(event);
        break;
      case "subtask":
        timeline.subtasks.push(event);
        timeline.feed.push(event);
        break;
      case "report":
        timeline.reports.push(event);
        timeline.feed.push(event);
        break;
      case "integration":
        timeline.integration.push(event);
        timeline.feed.push(event);
        break;
      case "gate":
        timeline.feed.push(event);
        break;
    }
  }

  // A run that ended mid-call leaves tools "running"; only the newest can still be in flight.
  const live = !timeline.end;
  for (const item of timeline.tools) {
    if (item.status === "running" && (!live || item !== timeline.tools.at(-1))) item.status = "failed";
  }
  timeline.running = live ? timeline.tools.filter((item) => item.status === "running" && item.kind !== "plan").at(-1) : undefined;
  timeline.files = [...files.values()].sort((left, right) => left.path.localeCompare(right.path));
  return timeline;
}

export function formatDuration(ms: number) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const seconds = Math.floor(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function since(iso: string | undefined, now: number) {
  return iso ? Math.max(0, now - new Date(iso).getTime()) : 0;
}

/**
 * The test commands of a scope, each with its latest result, and the headline figures from the most recent run.
 * Summing every command would count the same tests twice when the agent runs a suite both narrowly and in full.
 */
export function latestTests(runs: Timeline["testRuns"], scope: "unit" | "integration") {
  const byCommand = new Map<string, ToolItem & { test: TestSummary }>();
  for (const run of runs) if (run.test.scope === scope) byCommand.set(run.test.command, run);
  const last = runs.filter((run) => run.test.scope === scope).at(-1);
  return {
    runs: [...byCommand.values()],
    last,
    passed: last?.test.passed ?? 0,
    failed: last?.test.failed ?? 0,
    skipped: last?.test.skipped ?? 0,
    /** The command exited with an error although no test failed, such as a suite that could not load. */
    errored: Boolean(last && last.status === "failed" && !last.test.failed),
  };
}

/** Where a test command that is still running will count, before its summary says so. */
export function runningScope(item: ToolItem | undefined): "unit" | "integration" | undefined {
  if (!item || item.kind !== "test") return undefined;
  return item.phase === "integration_testing" || /playwright|cypress|e2e|integration/i.test(item.command ?? "") ? "integration" : "unit";
}
