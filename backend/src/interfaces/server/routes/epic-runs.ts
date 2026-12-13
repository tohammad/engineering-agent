import type http from "node:http";

import { visibleTo } from "../../../platform/auth/access.js";
import type { ServerContext } from "./context.js";

/** Epic runs in the console: start one, see its stories in order with where each stands, pause and resume it. */
export async function epicRunRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/epic-runs")) return false;
  const { send, readBody, failureStatus, principalOf, config, epicRuns } = ctx;
  if (!epicRuns) return send(response, 404, { error: "Epic runs are not available." }), true;
  const me = principalOf(request);
  // A run belongs to whoever started it; for anyone else it does not exist.
  const mine = (key: string) => {
    const run = epicRuns.store.get(key);
    if (!run || !visibleTo(me, run.owner)) throw Object.assign(new Error(`There is no epic run for ${key}.`), { status: 404 });
    return run;
  };
  try {
    if (request.method === "GET" && url.pathname === "/api/epic-runs") {
      return send(response, 200, { runs: epicRuns.store.list().filter((run) => visibleTo(me, run.owner)) }), true;
    }
    if (request.method === "POST" && url.pathname === "/api/epic-runs") {
      const body = await readBody(request);
      const apps = config.applications.filter((app) => app.enabled);
      const app = apps.find((item) => item.id === String(body.application ?? "")) ?? apps.find((item) => item.id === me.applicationId) ?? apps[0];
      if (!app) throw new Error("No application is enabled.");
      const exclude = Array.isArray(body.exclude) ? body.exclude.map(String) : String(body.exclude ?? "").split(/[\s,]+/);
      const view = await epicRuns.start({ applicationId: app.id, epicKey: String(body.epic ?? ""), base: String(body.base ?? "master"), exclude, deploy: body.deploy === true, prInto: body.prInto === "previous" ? "previous" : "base", owner: me.id });
      return send(response, 200, view), true;
    }
    const match = /^\/api\/epic-runs\/([A-Za-z][A-Za-z0-9_]*-\d+)(?:\/(pause|resume))?$/.exec(url.pathname);
    if (!match) return false;
    const [, key, action] = match;
    mine(key);
    if (request.method === "GET" && !action) return send(response, 200, await epicRuns.get(key)), true;
    if (request.method === "POST" && action === "pause") return send(response, 200, { run: epicRuns.pause(key) }), true;
    if (request.method === "POST" && action === "resume") return send(response, 200, { run: await epicRuns.resume(key) }), true;
    return false;
  } catch (error) {
    send(response, failureStatus(error), { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
}
