import type http from "node:http";

import { ownerFilter, visibleTo } from "../../../platform/auth/access.js";
import { maxRecordingMinutes } from "../../../platform/traces/store.js";
import { probeRunner, traceProfiles, traceStore } from "../../../platform/traces/index.js";
import type { ServerContext } from "./context.js";

/** Flow traces in the console: which flows can be recorded and whether they are, the recorded runs, and one run step by step. */
export async function traceRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/traces")) return false;
  const { config, send, readBody, principalOf } = ctx;
  const me = principalOf(request);
  const store = traceStore(config);
  const profiles = traceProfiles(config);
  const profileOf = (flow: string) => profiles.find((item) => item.id === flow);

  if (request.method === "GET" && url.pathname === "/api/traces") {
    const flow = url.searchParams.get("flow") ?? profiles[0]?.id ?? "";
    return send(response, 200, {
      profiles: profiles.map((profile) => ({ ...profile, recording: store.recording(profile.id), probes: probeRunner(config).status(profile.id) })),
      flow,
      traces: profileOf(flow) ? store.list(flow, 30, ownerFilter(me)) : [],
      maxRecordingMinutes,
    }), true;
  }
  if (request.method === "GET" && url.pathname === "/api/traces/item") {
    const flow = url.searchParams.get("flow") ?? "";
    const found = profileOf(flow) ? store.get(flow, url.searchParams.get("id") ?? "") : undefined;
    // A trace belongs to whoever was recording; for anyone else it is "no such trace".
    const record = found && visibleTo(me, found.owner) ? found : undefined;
    return record ? send(response, 200, { trace: record, profile: profileOf(flow) }) : send(response, 404, { error: "No such trace." }), true;
  }
  if (request.method === "POST" && url.pathname === "/api/traces/recording") {
    const body = await readBody(request);
    const flow = String(body.flow ?? "");
    if (!profileOf(flow)) return send(response, 404, { error: "No such flow." }), true;
    const minutes = Number(body.minutes);
    if (!Number.isFinite(minutes) || minutes < 0) return send(response, 400, { error: "Give the minutes to record for, or 0 to stop." }), true;
    const recording = store.setRecording(flow, Math.min(minutes, maxRecordingMinutes), me.id, me.admin);
    // Attach (or let go) right away instead of at the next pass, so the page can show the probes' state in its answer.
    const runner = probeRunner(config);
    runner.start();
    await runner.reconcile();
    return send(response, 200, { recording, probes: runner.status(flow) }), true;
  }
  if (request.method === "DELETE" && url.pathname === "/api/traces") {
    const flow = url.searchParams.get("flow") ?? "";
    const target = profileOf(flow) ? store.get(flow, url.searchParams.get("id") ?? "") : undefined;
    const removed = target && visibleTo(me, target.owner) ? store.remove(flow, target.id) : false;
    return send(response, removed ? 200 : 404, removed ? { removed: true } : { error: "No such trace." }), true;
  }
  return false;
}
