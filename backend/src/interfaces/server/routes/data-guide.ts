import type http from "node:http";

import type { ServerContext } from "./context.js";

/** Data questions from the console: ask, follow a thread, read an answer, and keep or remove a note about what a field means. See features/data-guide. */
export async function dataGuideRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/data-guide")) return false;
  const { dataGuide, send, readBody, principalOf, config } = ctx;
  if (!dataGuide) return send(response, 503, { error: "Data questions are not set up on this server." }), true;
  const me = principalOf(request);
  try {
    if (request.method === "GET" && url.pathname === "/api/data-guide") {
      const apps = config.applications.filter((app) => app.enabled).map((app) => ({ id: app.id, name: app.name, live: Boolean(app.policy?.data && process.env[app.policy.data.urlEnv]), collections: (app.policy?.data?.collections ?? []).map((item) => ({ name: item.name, about: item.about })) }));
      send(response, 200, { applications: apps, items: dataGuide.list(40, me.id), notes: dataGuide.notes() });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/data-guide") {
      const body = await readBody(request);
      send(response, 202, await dataGuide.ask(me.id, { applicationId: typeof body.application === "string" && body.application ? body.application : undefined, question: String(body.question ?? ""), threadId: typeof body.threadId === "string" ? body.threadId : undefined }));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/data-guide/notes") {
      const body = await readBody(request);
      send(response, 200, dataGuide.saveNote(me.id, typeof body.application === "string" && body.application ? body.application : undefined, String(body.text ?? "")));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/data-guide/notes/delete") {
      dataGuide.deleteNote(String((await readBody(request)).id ?? ""));
      send(response, 200, { deleted: true });
      return true;
    }
    const thread = /^\/api\/data-guide\/thread\/([0-9a-f]{12})$/.exec(url.pathname);
    if (thread && request.method === "GET") {
      send(response, 200, { items: dataGuide.thread(thread[1]).filter((item) => item.createdBy === me.id) });
      return true;
    }
    const one = /^\/api\/data-guide\/([0-9a-f]{12})$/.exec(url.pathname);
    if (one && request.method === "GET") {
      const record = dataGuide.get(one[1]);
      return send(response, record && record.createdBy === me.id ? 200 : 404, record && record.createdBy === me.id ? record : { error: "That question is not known." }), true;
    }
  } catch (error) {
    send(response, 400, { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
  return false;
}
