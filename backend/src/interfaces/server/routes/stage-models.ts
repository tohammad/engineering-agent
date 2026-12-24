import type http from "node:http";

import { efforts, knownModels, stageRouting, cleanChoices } from "../../../platform/engines/routing.js";
import { claudeEffort, claudeModel } from "../../../connectors/engines/claude.js";
import { buildAdvice } from "../../../features/model-advice/index.js";
import type { ServerContext } from "./context.js";

/** The model and effort of each stage that starts a Claude session: read them for the console's Models screen, and save what a person chose there. */
export async function stageModelRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== "/api/stage-models") return false;
  const describe = async () => {
    const stages = stageRouting.view();
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const events = ctx.usageEvents ? await ctx.usageEvents(monthStart).catch(() => []) : [];
    const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const advice = buildAdvice(events, stages, claudeModel(), now, now.getUTCDate(), daysInMonth);
    return { stages, models: knownModels, efforts, installation: { model: claudeModel(), effort: claudeEffort() }, advice };
  };
  if (request.method === "GET") {
    ctx.send(response, 200, await describe());
    return true;
  }
  if (request.method === "PUT") {
    const body = await ctx.readBody(request);
    stageRouting.save(cleanChoices(body.stages));
    ctx.send(response, 200, await describe());
    return true;
  }
  return false;
}
