import type http from "node:http";

import { bugFromLogs } from "../../../features/log-bugs/index.js";
import { privacy } from "../../../platform/privacy/index.js";
import { securityFor } from "../../../platform/security/settings.js";
import type { ServerContext } from "./context.js";

/** Saves a failure found in the logs as a bug. The console then starts it with POST /api/runs, like any other written story. */
export async function logBugRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (request.method !== "POST" || url.pathname !== "/api/logs/bug") return false;
  const { config, send, readBody } = ctx;
  const body = await readBody(request);
  const app = config.applications.find((item) => item.enabled && item.id === body.application);
  if (!app) throw new Error("Choose an application.");
  const settings = { ...privacy.settings, extraPatterns: [...privacy.settings.extraPatterns, ...securityFor(config.applications, app.id).extraPatterns] };
  send(response, 201, bugFromLogs(config.paths, app, body, settings));
  return true;
}
