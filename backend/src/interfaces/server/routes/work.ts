import type http from "node:http";

import { assertVisible, visibleTo } from "../../../platform/auth/access.js";
import { timesheetJobs } from "../../../features/timesheet/jobs.js";
import { agentQueue, type WorkKind } from "../../../platform/work/queue.js";
import type { ServerContext } from "./context.js";

/** One piece of agent work that is not a run, in the shape the console's task list shows. Runs are listed by the console from their own state. */
export interface WorkItem {
  id: string;
  kind: WorkKind;
  title: string;
  status: "queued" | "running" | "waiting" | "done" | "failed";
  /** What it is doing now, or how it ended. */
  stage?: string;
  startedAt?: string;
  finishedAt?: string;
  queuePosition?: number;
  owner?: string;
  /** The console screen to open it in. */
  view: string;
  /** The id that screen asks for. */
  ref?: string;
}

const day = 24 * 3_600_000;

/**
 * The agent's work queue and everything that is not a run: what is running, what waits and in what order, the usual time each kind takes (for
 * the estimates), and the recent reviews, ad hoc changes, refines and story plans. The console adds the runs and shows one list.
 */
export async function workRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/work")) return false;
  const { send, reviews, adhoc } = ctx;
  if (request.method === "GET" && url.pathname === "/api/work") {
    const queue = agentQueue.snapshot();
    const items: WorkItem[] = [];
    const now = Date.now();
    for (const record of reviews.list(20)) {
      const queued = agentQueue.position(record.id);
      if (record.status !== "running" && now - Date.parse(record.finishedAt ?? record.createdAt) > day) continue;
      items.push({
        id: record.id,
        kind: "review",
        title: `Review ${record.target.repository} #${record.target.id}${record.pr?.title ? `: ${record.pr.title}` : ""}`,
        status: record.status === "running" ? (queued ? "queued" : "running") : record.status === "failed" ? "failed" : "done",
        stage: record.status === "failed" ? record.error ?? "Failed" : record.stage,
        startedAt: record.createdAt,
        ...(record.finishedAt ? { finishedAt: record.finishedAt } : {}),
        ...(queued ? { queuePosition: queued } : {}),
        ...(record.requestedBy ? { owner: record.requestedBy } : {}),
        view: "review",
        ref: record.id,
      });
    }
    for (const record of adhoc?.list(20) ?? []) {
      if (record.status === "discarded") continue;
      const queued = agentQueue.position(`adhoc:${record.id}`);
      const deploying = record.deployment?.state === "running";
      const finished = record.status === "pushed" ? !deploying : record.status === "nothing" || record.status === "failed";
      if (finished && now - Date.parse(record.updatedAt) > day) continue;
      items.push({
        id: `adhoc:${record.id}`,
        kind: "adhoc",
        title: `Ad hoc: ${record.request.split("\n")[0].slice(0, 90)}`,
        status: queued ? "queued" : record.status === "running" || deploying ? "running" : record.status === "ready" ? "waiting" : record.status === "failed" || record.deployment?.state === "failed" ? "failed" : "done",
        stage: record.status === "ready" ? `Waiting for your approval to push to ${record.branch}` : deploying ? `Deploying to ${record.deployment?.environment}` : record.status === "running" ? record.log.at(-1) ?? "Making the change" : record.status === "failed" ? record.error : record.status === "pushed" ? `Pushed to ${record.branch}` : "No change was made",
        startedAt: record.createdAt,
        ...(finished ? { finishedAt: record.updatedAt } : {}),
        ...(queued ? { queuePosition: queued } : {}),
        owner: record.createdBy,
        view: "adhoc",
        ref: record.id,
      });
    }
    for (const job of timesheetJobs.list(20)) {
      const queued = agentQueue.position(job.id);
      const running = queue.running.some((slot) => slot.id === job.id);
      const finished = job.status === "done" || job.status === "failed";
      if (finished && job.finishedAt && now - Date.parse(job.finishedAt) > day) continue;
      items.push({
        id: job.id,
        kind: "timesheet",
        title: job.title,
        status: job.status === "failed" ? "failed" : job.status === "done" ? "done" : queued ? "queued" : running ? "running" : job.status,
        stage: queued ? "Waiting for a free agent slot" : job.stage,
        startedAt: job.createdAt,
        ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
        ...(queued ? { queuePosition: queued } : {}),
        ...(job.owner ? { owner: job.owner } : {}),
        view: "timesheet",
        ref: job.id,
      });
    }
    // Refines and story plans have their own screens for the result, so only what is going or waiting is listed here.
    for (const slot of [...queue.running, ...queue.queued]) {
      if (slot.kind !== "refine" && slot.kind !== "epic" && slot.kind !== "data" && slot.kind !== "audit") continue;
      const position = (slot as { position?: number }).position ?? 0;
      items.push({ id: slot.id, kind: slot.kind, title: slot.title, status: position ? "queued" : "running", startedAt: slot.startedAt ?? slot.queuedAt, ...(position ? { queuePosition: position } : {}), ...(slot.owner ? { owner: slot.owner } : {}), view: slot.kind === "refine" ? "refine" : slot.kind === "data" ? "data" : slot.kind === "audit" ? "uiaudit" : "epics", stage: position ? "Waiting for a free agent slot" : "Working" });
    }
    // Everyone shares one queue, but each person sees only their own work in it. An administrator sees all, and the totals stay true for the estimates.
    const me = ctx.principalOf(request);
    const mine = <T extends { owner?: string }>(list: T[]) => list.filter((entry) => visibleTo(me, entry.owner));
    send(response, 200, { queue: me.admin ? queue : { ...queue, running: mine(queue.running), queued: mine(queue.queued) }, items: mine(items) });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/work/cancel") {
    const id = String((await ctx.readBody(request)).id ?? "").trim();
    // Only the person who queued a job (or an administrator) can take it out of the line.
    const slot = [...agentQueue.snapshot().running, ...agentQueue.snapshot().queued].find((entry) => entry.id === id);
    if (slot) assertVisible(ctx.principalOf(request), slot.owner, "job");
    send(response, 200, { cancelled: Boolean(id) && agentQueue.cancel(id) });
    return true;
  }
  return false;
}
