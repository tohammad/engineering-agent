import { useCallback, useEffect, useState } from "react";

import { ScheduledRun, WorkItem, WorkKind, WorkSnapshot, loadWork } from "../api";
import { RunView, whenText } from "./lib";
import { RunFlavor, runType } from "./runType";

/** green: going well or done. amber: needs you, or taking longer than usual. red: failed, or probably stuck. idle: waiting its turn. */
export type Health = "green" | "amber" | "red" | "idle";

export interface TaskRow {
  id: string;
  kind: WorkKind;
  title: string;
  /** The key or name to show first. */
  label: string;
  status: "queued" | "running" | "waiting" | "done" | "failed";
  /** Set for something scheduled that has not started: when it is due. It joins the queue then. */
  scheduledFor?: string;
  /** What it is doing, or why it needs you. */
  stage: string;
  health: Health;
  /** A short reason for the colour, shown on hover. */
  why: string;
  /** 0 to 100. For a run it is the stages done; for anything else it is the time used against the usual time, so it is an estimate. */
  percent?: number;
  estimated: boolean;
  /** Seconds left, when there is a basis for saying. */
  etaSeconds?: number;
  elapsedSeconds?: number;
  queuePosition?: number;
  owner?: string;
  /** What kind of run it is, so a bug, a story and an analysis look different. */
  flavor?: RunFlavor;
  /** A run's kind in words, such as Bug fix or Impact analysis. */
  typeLabel?: string;
  /** The stages a run goes through and how far each is, so a picture can show where it is. Only runs have them. */
  stages?: Array<{ id: string; label: string; state: "done" | "active" | "failed" | "waiting" | "pending" }>;
  /** Where it opens: a run in the task list, or a screen. ref is the record that screen should show. */
  open: { run: string } | { view: string; ref?: string };
  /** Finished before now, newest first. */
  finishedAt?: string;
}

export const kindLabel: Record<WorkKind, string> = { run: "Story or bug", review: "PR review", refine: "Refine", epic: "Story plan", adhoc: "Ad hoc change", data: "Data question", audit: "UI audit", timesheet: "Timesheet" };

const seconds = (from?: string, now = Date.now()) => (from ? Math.max(0, Math.round((now - Date.parse(from)) / 1000)) : undefined);

/** Running longer than the usual time is amber, and much longer is red: it may be stuck. */
function pace(elapsed: number | undefined, typical: number | undefined): { health: Health; why: string } {
  if (elapsed === undefined || !typical) return { health: "green", why: "Going as expected." };
  if (elapsed > typical * 3) return { health: "red", why: `Running for ${duration(elapsed)}, much longer than the usual ${duration(typical)}. It may be stuck.` };
  if (elapsed > typical * 1.5) return { health: "amber", why: `Running for ${duration(elapsed)}, longer than the usual ${duration(typical)}.` };
  return { health: "green", why: "Going as expected." };
}

export function duration(total: number) {
  if (total < 90) return `${Math.max(1, Math.round(total))} s`;
  const minutes = Math.round(total / 60);
  if (minutes < 90) return `${minutes} min`;
  return `${Math.round(minutes / 6) / 10} h`;
}

export function etaText(row: Pick<TaskRow, "etaSeconds" | "status">) {
  if (row.status !== "running" || row.etaSeconds === undefined) return "";
  return row.etaSeconds < 30 ? "about to finish" : `about ${duration(row.etaSeconds)} left`;
}

/** The runs and the other agent work as one list, with a colour, a progress figure and an estimate for each. */
export function taskRows(views: RunView[], work: WorkSnapshot | null, now = Date.now(), scheduled: ScheduledRun[] = []): TaskRow[] {
  const typical = work?.queue.typical ?? {};
  const slot = (id: string) => [...(work?.queue.running ?? []), ...(work?.queue.queued ?? [])].find((item) => item.id === id);
  const rows: TaskRow[] = [];

  for (const view of views) {
    const id = view.run.storyKey;
    const queued = work?.queue.queued.find((item) => item.id === id || item.id === view.id);
    const started = work?.queue.running.find((item) => item.id === id || item.id === view.id)?.startedAt;
    const elapsed = seconds(started, now);
    const base = { id, kind: "run" as const, title: view.run.summary || view.run.storyKeys.join(", "), label: view.run.storyKeys.join(", "), estimated: false, open: { run: id }, owner: undefined, flavor: runType(view.run).flavor, typeLabel: runType(view.run).label, stages: view.phases.map((phase) => ({ id: phase.id, label: phase.label, state: phase.state })) };
    if (queued) {
      rows.push({ ...base, status: "queued", stage: "Waiting for a free agent slot", health: "idle", why: `${queued.position - 1} ahead in the queue. It starts by itself.`, queuePosition: queued.position });
      continue;
    }
    const percent = Math.max(0, Math.min(100, view.percent));
    if (view.status === "running" || view.status === "starting") {
      const state = pace(elapsed, typical.run);
      // With a few stages done, the time so far gives a fair estimate of the rest. Before that, the usual time is the better guide.
      const etaSeconds = elapsed !== undefined && percent >= 15 ? Math.round((elapsed * (100 - percent)) / percent) : elapsed !== undefined && typical.run && elapsed < typical.run ? typical.run - elapsed : undefined;
      rows.push({ ...base, status: "running", stage: view.current || "Starting", ...state, percent, ...(etaSeconds !== undefined ? { etaSeconds } : {}), ...(elapsed !== undefined ? { elapsedSeconds: elapsed } : {}) });
    } else if (view.status === "awaiting") rows.push({ ...base, status: "waiting", stage: `Waiting for your approval${view.run.pendingGate ? `: ${view.run.pendingGate.replace(/_/g, " ")}` : ""}`, health: "amber", why: "It cannot go on until you approve.", percent });
    else if (view.status === "paused") rows.push({ ...base, status: "waiting", stage: "Paused", health: "amber", why: "You paused it. Resume to go on.", percent });
    else if (view.status === "stopped") rows.push({ ...base, status: "failed", stage: view.run.error ? view.run.error.slice(0, 140) : "Stopped", health: "red", why: view.run.error ?? "It stopped before finishing.", percent, finishedAt: view.run.updatedAt });
    else rows.push({ ...base, status: "done", stage: "Completed", health: "green", why: "Finished.", percent: 100, finishedAt: view.run.updatedAt });
  }

  // A run that has not saved anything yet (just started, or still waiting for its slot) has no view, but the queue knows it.
  for (const entry of [...(work?.queue.running ?? []), ...(work?.queue.queued ?? [])]) {
    if (entry.kind !== "run" || views.some((view) => view.run.storyKey === entry.id || view.id === entry.id)) continue;
    const position = "position" in entry ? (entry as { position: number }).position : 0;
    const base = { id: entry.id, kind: "run" as const, title: entry.title, label: entry.title, estimated: false, open: { run: entry.id }, ...(entry.owner ? { owner: entry.owner } : {}) };
    rows.push(position ? { ...base, status: "queued", stage: "Waiting for a free agent slot", health: "idle", why: `${position - 1} ahead in the queue. It starts by itself.`, queuePosition: position } : { ...base, status: "running", stage: "Starting", health: "green", why: "Starting.", elapsedSeconds: seconds(entry.startedAt, now) ?? 0 });
  }

  // What is scheduled is not in the queue yet: it joins when it is due, behind whatever is waiting then.
  for (const entry of scheduled) {
    if (entry.status !== "scheduled") continue;
    const review = entry.kind === "review";
    // Each story, bug or pull request in a schedule is its own task here, so three scheduled together count as three.
    for (const key of entry.keys) {
      rows.push({ id: `schedule:${entry.id}:${key}`, kind: review ? "review" : "run", flavor: entry.kind === "investigate" || entry.kind === "resolve" ? "bug" : "story", title: entry.kind === "investigate" ? "Investigate bug" : entry.kind === "resolve" ? "Resolve bug" : review ? "Review" : "Story run", label: key, status: "queued", stage: `Scheduled for ${whenText(entry.runAt)}`, health: "idle", why: "It joins the queue when it is due, and starts when a slot is free.", estimated: false, scheduledFor: entry.runAt, open: { view: "schedule" } });
    }
  }

  for (const item of work?.items ?? []) rows.push(rowFromItem(item, typical, slot(item.id)?.startedAt, now));
  return rows;
}

function rowFromItem(item: WorkItem, typical: WorkSnapshot["queue"]["typical"], slotStarted: string | undefined, now: number): TaskRow {
  const base = { id: item.id, kind: item.kind, title: item.title, label: kindLabel[item.kind], estimated: true, ...(item.owner ? { owner: item.owner } : {}), open: { view: item.view, ...(item.ref ? { ref: item.ref } : {}) } as TaskRow["open"], stage: item.stage ?? "", ...(item.finishedAt ? { finishedAt: item.finishedAt } : {}) };
  const elapsed = seconds(slotStarted ?? item.startedAt, now);
  if (item.status === "queued") return { ...base, status: "queued", health: "idle", why: `${Math.max(0, (item.queuePosition ?? 1) - 1)} ahead in the queue. It starts by itself.`, ...(item.queuePosition ? { queuePosition: item.queuePosition } : {}), estimated: false };
  if (item.status === "waiting") return { ...base, status: "waiting", health: "amber", why: "It needs you.", estimated: false };
  if (item.status === "failed") return { ...base, status: "failed", health: "red", why: item.stage || "It failed.", estimated: false };
  if (item.status === "done") return { ...base, status: "done", health: "green", why: "Finished.", percent: 100, estimated: false };
  const usual = typical[item.kind];
  const state = pace(elapsed, usual);
  // Without a usual time yet there is nothing honest to say about how far along it is, so no figure is shown.
  return { ...base, status: "running", ...state, ...(usual && elapsed !== undefined ? { percent: Math.min(95, Math.round((elapsed / usual) * 100)), ...(elapsed < usual ? { etaSeconds: usual - elapsed } : {}) } : {}), ...(elapsed !== undefined ? { elapsedSeconds: elapsed } : {}) };
}

/** Reads the queue now and again every few seconds, faster while something is going, so the board is live. */
export function useWork(token: string, enabled: boolean) {
  const [work, setWork] = useState<WorkSnapshot | null>(null);
  const read = useCallback(() => loadWork(token).then(setWork, () => undefined), [token]);
  const busy = Boolean(work && (work.queue.running.length || work.queue.queued.length));
  useEffect(() => {
    if (!enabled) return;
    void read();
    const timer = window.setInterval(() => void read(), busy ? 3000 : 12000);
    return () => window.clearInterval(timer);
  }, [enabled, read, busy]);
  return { work, refresh: read };
}

/** A clock that ticks, so "5 min left" and the elapsed time move between reads. */
export function useClock(active: boolean, everyMs = 1000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [active, everyMs]);
  return now;
}

export const healthDot: Record<Health, string> = { green: "bg-emerald-500", amber: "bg-amber-500", red: "bg-red-500", idle: "bg-slate-400" };
export const healthTone: Record<Health, string> = {
  green: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900",
  amber: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900",
  red: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900",
  idle: "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800/60 dark:text-slate-300 dark:ring-slate-700",
};
export const healthBar: Record<Health, string> = { green: "bg-emerald-500", amber: "bg-amber-500", red: "bg-red-500", idle: "bg-slate-400" };
export const healthWord: Record<Health, string> = { green: "On track", amber: "Needs attention", red: "Problem", idle: "Queued" };
