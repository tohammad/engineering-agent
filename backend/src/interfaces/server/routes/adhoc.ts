import type http from "node:http";

import type { ServerContext } from "./context.js";
import { assertVisible, ownerFilter } from "../../../platform/auth/access.js";

/** Ad hoc requests from the console: a change to one branch of one repository, made by the agent, read by a person, then pushed. See features/adhoc. */
export async function adhocRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/adhoc")) return false;
  const { adhoc, send, readBody, principalOf } = ctx;
  if (!adhoc) return send(response, 503, { error: "Ad hoc requests are not set up on this server." }), true;
  const me = principalOf(request);
  try {
    if (request.method === "GET" && url.pathname === "/api/adhoc") {
      send(response, 200, { items: adhoc.list(30, ownerFilter(me)) });
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/adhoc/branches") {
      send(response, 200, await adhoc.branches(url.searchParams.get("app") ?? "", url.searchParams.get("repository") ?? ""));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/adhoc") {
      const body = await readBody(request);
      send(response, 202, await adhoc.start(me.id, { applicationId: String(body.application ?? ""), repository: String(body.repository ?? ""), branch: String(body.branch ?? ""), request: String(body.request ?? "") }));
      return true;
    }
    const match = /^\/api\/adhoc\/([0-9a-f]{12})(\/approve|\/discard)?$/.exec(url.pathname);
    if (match) {
      // A request belongs to whoever made it.
      const found = adhoc.get(match[1]);
      if (found) assertVisible(me, found.createdBy, "request");
      if (request.method === "GET" && !match[2]) {
        const record = adhoc.get(match[1]);
        return send(response, record ? 200 : 404, record ?? { error: "That request is not known." }), true;
      }
      if (request.method === "POST" && match[2] === "/approve") {
        send(response, 200, await adhoc.approve(match[1], me.id));
        return true;
      }
      if (request.method === "POST" && match[2] === "/discard") {
        send(response, 200, await adhoc.discard(match[1]));
        return true;
      }
    }
  } catch (error) {
    send(response, typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 400, { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
  return false;
}
