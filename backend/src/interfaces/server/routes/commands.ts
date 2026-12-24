import type http from "node:http";

import { ownerFilter, visibleTo } from "../../../platform/auth/access.js";
import { commandsFor } from "../../../platform/commands/index.js";
import type { ServerContext } from "./context.js";

const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/**
 * Commands an application lets people run from the console, in a repository, against an environment (for example seeding prompts into a
 * database). Only commands listed in the application's commands.yaml run. Running or stopping one changes the machine and other systems, so
 * it needs the same sign-in as other actions and is refused unless the console is used from this machine's own loopback address.
 */
export async function commandRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/commands")) return false;
  const { config, send, readBody, principalOf } = ctx;
  let runs;
  try { runs = commandsFor(config, url.searchParams.get("application")?.trim() || principalOf(request).applicationId || undefined); } catch (error) { return send(response, 404, { error: (error as Error).message }), true; }
  const fail = (error: unknown) => send(response, typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 400, { error: (error as Error).message });

  if (request.method === "GET" && url.pathname === "/api/commands") return send(response, 200, { ...runs.overview(), runs: runs.list(30, ownerFilter(principalOf(request))) }), true;
  if (request.method === "GET" && url.pathname === "/api/commands/run") {
    const record = runs.get(url.searchParams.get("id") ?? "");
    // A run belongs to whoever started it; for anyone else it is "no such run".
    if (!record || !visibleTo(principalOf(request), record.startedBy)) return send(response, 404, { error: "No such run." }), true;
    return send(response, 200, { run: record, ...runs.output(record.id, Number(url.searchParams.get("after")) || 0) }), true;
  }

  // Clears the history: one run the caller may see, or every finished run the caller started. Clearing everything never touches other people's runs, an administrator's included. A run still going stays.
  if (request.method === "DELETE" && /^\/api\/commands\/runs?$/.test(url.pathname)) {
    if (!loopback.includes(request.socket.remoteAddress ?? "")) return send(response, 403, { error: "Commands history can be changed only from the machine the commands run on." }), true;
    const me = principalOf(request);
    const id = url.pathname.endsWith("/run") ? (url.searchParams.get("id") ?? "") : undefined;
    if (url.pathname.endsWith("/run")) {
      const target = runs.get(id ?? "");
      if (!target || !visibleTo(me, target.startedBy)) return send(response, 404, { error: "No such run." }), true;
      if (target.status === "running") return send(response, 409, { error: "That run is still going. Cancel it first." }), true;
    }
    const removed = runs.remove(id ? { id } : { owner: me.id });
    console.log(`${me.id} cleared ${removed} command run${removed === 1 ? "" : "s"} from the history.`);
    return send(response, 200, { removed }), true;
  }

  if (request.method === "POST" && /^\/api\/commands\/(run|cancel)$/.test(url.pathname)) {
    const remote = request.socket.remoteAddress ?? "";
    if (!loopback.includes(remote)) return send(response, 403, { error: "Commands can be run only from the machine they run on." }), true;
    const body = await readBody(request);
    try {
      if (url.pathname.endsWith("/cancel")) {
        const target = runs.get(String(body.id ?? ""));
        if (target && !visibleTo(principalOf(request), target.startedBy)) return send(response, 404, { error: "No such run." }), true;
        runs.cancel(String(body.id ?? ""));
        return send(response, 202, { cancelled: true }), true;
      }
      const values = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? (body.values as Record<string, unknown>) : {};
      const run = runs.start({ commandId: String(body.command ?? ""), environmentId: String(body.environment ?? ""), values, confirm: typeof body.confirm === "string" ? body.confirm : undefined, by: principalOf(request).id });
      return send(response, 202, { run }), true;
    } catch (error) {
      return fail(error), true;
    }
  }
  return false;
}
