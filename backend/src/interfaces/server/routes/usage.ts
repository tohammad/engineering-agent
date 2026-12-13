import type http from "node:http";
import { visibleTo } from "../../../platform/auth/access.js";
import { buildUsageReport, usageStoreFor, usageSummary } from "../../../platform/usage/service.js";
import { accountBilling } from "../../../platform/config/accounts.js";
import { costByStory } from "../../../platform/usage/by-story.js";
import type { ServerContext } from "./context.js";

/** Token use and the limits declared for each account. */
export async function usageRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const { send, usageReport } = ctx;
  const me = ctx.principalOf(request);
  // Everyone sees the usage of their own keys, and an administrator sees the whole installation's.
  const reportFor = async (fresh = false) => (me.admin || !ctx.usageStore ? usageReport(fresh) : buildUsageReport(usageStoreFor(ctx.usageStore, me.id), ctx.config));
  // Token use and the limits declared for each account, with warnings before a day's or a month's quota is used up.
  if (request.method === "GET" && url.pathname === "/api/usage") {
    send(response, 200, await reportFor(url.searchParams.get("fresh") === "1"));
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/usage/status") {
    send(response, 200, usageSummary(await reportFor()));
    return true;
  }
  // What the agent used on stories, for a run's sidebar and the roadmap: ?keys=A-1,A-2. Cost is an estimate.
  if (request.method === "GET" && url.pathname === "/api/usage/stories") {
    const keys = (url.searchParams.get("keys") ?? "").split(",").map((key) => key.trim().toUpperCase()).filter((key) => /^[A-Z][A-Z0-9_]*-\d+$/.test(key)).slice(0, 300);
    const events = (ctx.usageEvents ? await ctx.usageEvents(new Date(Date.now() - 180 * 24 * 3600_000)).catch(() => []) : []).filter((event) => visibleTo(me, event.owner));
    send(response, 200, { stories: costByStory(events, keys, (accountId) => { const account = ctx.config.accounts.find((item) => item.id === accountId); return account ? accountBilling(account).mode : "none"; }), since: "the last 6 months" });
    return true;
  }
  return false;
}
