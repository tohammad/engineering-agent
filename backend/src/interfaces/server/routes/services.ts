import type http from "node:http";

import { servicesFor } from "../../../platform/services/index.js";
import type { ServerContext } from "./context.js";

/**
 * Local services of an application: what is running, start, stop, restart, and a process's log.
 * Starting and stopping change the machine the console runs on, so they need the same sign-in as other actions and are refused when the
 * console is not served from this machine's own loopback address.
 */
export async function serviceRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/services")) return false;
  const { config, send, readBody } = ctx;
  const appId = url.searchParams.get("application")?.trim() || ctx.principalOf(request).applicationId || undefined;
  let services;
  try { services = servicesFor(config, appId); } catch (error) { return send(response, 404, { error: (error as Error).message }), true; }

  if (request.method === "GET" && url.pathname === "/api/services") {
    const statuses = await services.status(url.searchParams.get("target") ?? undefined);
    return send(response, 200, { groups: services.groups(), services: statuses, ...(services.debugLaunchFile() ? { debugFile: services.debugLaunchFile() } : {}) }), true;
  }
  if (request.method === "GET" && url.pathname === "/api/services/logs") {
    const id = url.searchParams.get("service") ?? "";
    try { return send(response, 200, { log: services.logs(id, Number(url.searchParams.get("lines") ?? 100)) }), true; } catch (error) { return send(response, 404, { error: (error as Error).message }), true; }
  }
  if (request.method === "GET" && url.pathname === "/api/services/branches") {
    try { return send(response, 200, { branches: await services.branches(url.searchParams.get("service") ?? "") }), true; } catch (error) { return send(response, 404, { error: (error as Error).message }), true; }
  }
  if (request.method === "POST" && /^\/api\/services\/(start|stop|restart|free|branch)$/.test(url.pathname)) {
    const remote = request.socket.remoteAddress ?? "";
    if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)) return send(response, 403, { error: "Services can be started and stopped only from the machine they run on." }), true;
    const body = await readBody(request);
    const target = typeof body.target === "string" && body.target ? body.target : undefined;
    const action = url.pathname.split("/").pop() as "start" | "stop" | "restart" | "free" | "branch";
    if (action === "branch") {
      try { return send(response, 200, { results: [await services.switchBranch(target ?? "", typeof body.branch === "string" ? body.branch.trim() : "")] }), true; } catch (error) { return send(response, 400, { error: (error as Error).message }), true; }
    }
    const options = { ...(typeof body.debug === "boolean" ? { debug: body.debug } : {}), ...(typeof body.stage === "string" ? { stage: body.stage.trim() } : {}) };
    try {
      const results = action === "stop" ? await services.stop(target) : action === "free" ? await services.freePort(target) : await services[action](target, options);
      return send(response, 200, { results }), true;
    } catch (error) { return send(response, 400, { error: (error as Error).message }), true; }
  }
  return false;
}
