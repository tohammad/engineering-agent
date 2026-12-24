import type http from "node:http";

import type { ServerContext } from "./context.js";

const issueKey = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** The roadmap of an epic, for the console's Roadmap screen, and the button that puts it on the epic in the tracker. */
export async function roadmapRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/roadmap")) return false;
  const { send, config, roadmaps, readBody, failureStatus, principalOf } = ctx;
  if (!roadmaps) return send(response, 404, { error: "The roadmap is not available." }), true;
  try {
    const apps = config.applications.filter((app) => app.enabled);
    // The application named in the request, else the one the person is working in, else the first. Each application can have its own Jira site,
    // so falling back to the first one would send this person's key to another site.
    const chosen = principalOf(request).applicationId;
    const pick = (id: unknown) => apps.find((item) => item.id === id) ?? apps.find((item) => item.id === chosen) ?? apps[0];
    if (request.method === "GET" && url.pathname === "/api/roadmap/epics") {
      const app = pick(url.searchParams.get("app"));
      send(response, 200, { application: app?.id ?? "", applications: apps.map((item) => ({ id: item.id, name: item.name })), ...(app ? await roadmaps.epics(app.id, url.searchParams.get("q") ?? "") : { supported: false, epics: [] }) });
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/roadmap") {
      const app = pick(url.searchParams.get("app"));
      const epic = String(url.searchParams.get("epic") ?? "");
      if (!app || !issueKey.test(epic)) throw new Error("Choose an epic.");
      send(response, 200, await roadmaps.get(app.id, epic, { includeAll: url.searchParams.get("all") === "1" }));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/roadmap/publish") {
      const body = await readBody(request);
      const app = pick(String(body.application ?? ""));
      const epic = String(body.epic ?? "");
      if (!app || !issueKey.test(epic)) throw new Error("Choose an epic.");
      const done = await roadmaps.publish(app.id, epic, { force: body.force === true });
      send(response, 200, { commentId: done.commentId, changed: done.changed });
      return true;
    }
    return false;
  } catch (error) {
    send(response, failureStatus(error), { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
}
