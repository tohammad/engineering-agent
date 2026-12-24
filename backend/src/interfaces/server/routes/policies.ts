import type http from "node:http";

import { buildPolicies, policiesMarkdown } from "../../../features/policies/index.js";
import type { ServerContext } from "./context.js";

/** The policies of an application, for the console's Policies screen, as JSON, or as a Markdown document to save (?format=md). Nothing secret is in them. */
export async function policyRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== "/api/policies") return false;
  const apps = ctx.config.applications.filter((item) => item.enabled);
  const app = apps.find((item) => item.id === url.searchParams.get("app")) ?? apps[0];
  if (!app) return ctx.send(response, 404, { error: "No application is enabled." }), true;
  const doc = buildPolicies(app, ctx.config);
  if (url.searchParams.get("format") === "md") {
    response.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8", "Content-Disposition": `attachment; filename="${app.id}-policies.md"` });
    response.end(policiesMarkdown(doc));
    return true;
  }
  ctx.send(response, 200, { ...doc, applications: apps.map((item) => ({ id: item.id, name: item.name })) });
  return true;
}
