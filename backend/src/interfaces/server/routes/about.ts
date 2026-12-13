import path from "node:path";
import type http from "node:http";

import { buildAbout } from "../../../features/about/index.js";
import type { ServerContext } from "./context.js";

/** What the engineering agent is made of, for the console's How it works screen. Nothing here is secret: it is the code's own description and the package.json files. */
export async function aboutRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== "/api/about") return false;
  const backend = ctx.config.paths.backendRoot;
  ctx.send(response, 200, buildAbout({ backend, ui: path.resolve(backend, "..", "ui") }));
  return true;
}
