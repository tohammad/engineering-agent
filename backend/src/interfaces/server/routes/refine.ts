import type http from "node:http";

import type { ServerContext } from "./context.js";
import { ownerFilter } from "../../../platform/auth/access.js";

/** Refine story from the console: start a rewrite, ask how it is going, and apply it. See pipeline/grooming/refine-jobs.ts. */
export async function refineRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/refine")) return false;
  const { refineJobs, send, readBody, principalOf } = ctx;
  if (!refineJobs) return send(response, 503, { error: "Refining stories is not set up on this server." }), true;
  const me = principalOf(request);
  try {
    if (request.method === "POST" && url.pathname === "/api/refine") {
      const body = await readBody(request);
      const key = String(body.key ?? "").trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return send(response, 400, { error: "Give an issue key such as PROJ-123." }), true;
      send(response, 202, refineJobs.start(me.id, key));
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/refine/history") {
      send(response, 200, { items: ctx.refineHistory?.latest(30, ownerFilter(me)) ?? [] });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/refine/answers") {
      const body = await readBody(request);
      const key = String(body.key ?? "").trim().toUpperCase();
      if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return send(response, 400, { error: "Give an issue key such as PROJ-123." }), true;
      const answers = Array.isArray(body.answers) ? (body.answers as Array<Record<string, unknown>>).map((item) => ({ question: String(item?.question ?? "").slice(0, 1000), answer: String(item?.answer ?? "").slice(0, 4000) })).slice(0, 30) : [];
      send(response, 202, await refineJobs.answer(me.id, key, answers));
      return true;
    }
    const match = /^\/api\/refine\/([0-9a-f-]{36})(\/apply)?$/.exec(url.pathname);
    if (match && request.method === "GET" && !match[2]) {
      const job = refineJobs.get(me.id, match[1]);
      return send(response, job ? 200 : 404, job ?? { error: "That refinement is not known." }), true;
    }
    if (match && request.method === "POST" && match[2]) {
      const body = await readBody(request);
      send(response, 200, await refineJobs.apply(me.id, match[1], { summary: typeof body.summary === "string" ? body.summary : undefined, description: typeof body.description === "string" ? body.description : undefined }));
      return true;
    }
  } catch (error) {
    send(response, 400, { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
  return false;
}
