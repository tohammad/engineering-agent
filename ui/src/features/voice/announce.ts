// What to say when a run changes, and how to describe the runs as a whole. Pure, so it can be tested.

export interface RunLike {
  id: string;
  /** Issue key or keys, for speaking. */
  label: string;
  status: "starting" | "running" | "awaiting" | "stopped" | "completed" | "paused";
}

/**
 * What changed since the last look, in words. A run seen for the first time is not announced, so opening the console does
 * not read out last week's history. Only the changes a person would want to know about are spoken.
 */
export function announcements(previous: Map<string, RunLike["status"]>, runs: RunLike[]) {
  const messages: string[] = [];
  const next = new Map<string, RunLike["status"]>();
  for (const run of runs) {
    next.set(run.id, run.status);
    const before = previous.get(run.id);
    if (before === undefined || before === run.status) continue;
    if (run.status === "awaiting") messages.push(`${run.label} needs your approval.`);
    else if (run.status === "completed" && before !== "completed") messages.push(`${run.label} finished.`);
    else if (run.status === "stopped") messages.push(`${run.label} stopped. Open it to see why.`);
  }
  return { messages, next };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** One breath about all the runs: what is going, what needs the person, what stopped. */
export function describeRuns(runs: RunLike[]) {
  if (runs.length === 0) return "Nothing has been run yet. Say start story, and a story key, to begin.";
  const running = runs.filter((run) => run.status === "running" || run.status === "starting");
  const waiting = runs.filter((run) => run.status === "awaiting");
  const stopped = runs.filter((run) => run.status === "stopped");
  const parts: string[] = [];
  if (running.length) parts.push(`${plural(running.length, "run is", "runs are")} going: ${running.slice(0, 3).map((run) => run.label).join(", ")}`);
  if (waiting.length) parts.push(`${plural(waiting.length, "needs", "need")} your approval: ${waiting.slice(0, 3).map((run) => run.label).join(", ")}`);
  if (stopped.length) parts.push(`${plural(stopped.length, "has", "have")} stopped: ${stopped.slice(0, 3).map((run) => run.label).join(", ")}`);
  if (parts.length === 0) return `Nothing is running. The most recent was ${runs[0].label}, ${runs[0].status}.`;
  return `${parts.join(". ")}.`;
}
