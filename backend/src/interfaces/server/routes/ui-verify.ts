import fs from "node:fs";
import type http from "node:http";

import type { ServerContext } from "./context.js";
import { assertVisible, ownerFilter } from "../../../platform/auth/access.js";

/**
 * Live UI tests from the console: say which page, where (which environment), and which account to sign in with; the agent tests, fixes and tests again,
 * then opens a pull request. The account is passed to the run and kept only in memory; it is never in a response, a record or a log.
 */
export async function uiVerifyRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/ui-verify")) return false;
  const { uiVerify, send, readBody, principalOf, config } = ctx;
  if (!uiVerify) return send(response, 503, { error: "UI verification is not set up on this server." }), true;
  const me = principalOf(request);
  try {
    if (request.method === "GET" && url.pathname === "/api/ui-verify") {
      const applications = await Promise.all(config.applications
        .filter((app) => app.enabled && app.policy?.uiVerify)
        .map(async (app) => {
          const policy = app.policy!.uiVerify!;
          return { id: app.id, name: app.name, baseBranches: policy.baseBranches, restrictBase: policy.restrictBase, environments: policy.environments.map(({ id, label, url: address, served }) => ({ id, label, url: address, served })), checkouts: await uiVerify.checkouts(app.id), targets: policy.targets.map((target) => ({ id: target.id, name: target.name, served: Boolean(target.serve) })), viewports: policy.viewports, themes: policy.themes.map((theme) => theme.name), fixRounds: policy.fixRounds };
        }));
      send(response, 200, { applications, items: uiVerify.list(30, ownerFilter(me)).map(({ log, ...rest }) => ({ ...rest, log: log.slice(-3) })) });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/ui-verify") {
      const body = await readBody(request);
      const targets = Array.isArray(body.targets) ? body.targets.map(String) : String(body.targets ?? "").split(/[,\s]+/).filter(Boolean);
      send(response, 202, await uiVerify.start(me.id, { applicationId: String(body.application ?? ""), environment: String(body.environment ?? ""), targets, base: String(body.base ?? ""), page: String(body.page ?? ""), story: String(body.story ?? ""), issueKey: String(body.issueKey ?? "").trim() || undefined, email: String(body.email ?? ""), password: String(body.password ?? ""), totpSecret: String(body.totpSecret ?? "").trim() || undefined, workspace: body.workspace === "checkout" ? "checkout" : "worktree", delivery: ["ask", "pull-request", "push", "commit", "leave"].includes(String(body.delivery)) ? (String(body.delivery) as "ask") : body.autoPullRequest === true ? "pull-request" : "ask", reportOnly: body.reportOnly === true }));
      return true;
    }
    const match = /^\/api\/ui-verify\/([0-9a-f]{12})(?:\/(report|diff|approve|discard|otp|events|picture\/(round-\d+|live)\/([a-z0-9-]+\.png)))?$/.exec(url.pathname);
    if (match) {
      const [, id, action, round, file] = match;
      if (request.method === "GET" && !action) {
        const record = uiVerify.get(id);
        return send(response, record ? 200 : 404, record ?? { error: "That run is not known." }), true;
      }
      if (request.method === "GET" && action === "report") {
        const text = uiVerify.report(id);
        return send(response, text ? 200 : 404, text ? { markdown: text } : { error: "There is no report yet." }), true;
      }
      if (request.method === "GET" && action === "events") return send(response, 200, uiVerify.events(id, Number(url.searchParams.get("after")) || 0)), true;
      if (request.method === "GET" && action === "diff") return send(response, 200, { diff: await uiVerify.diff(id) }), true;
      if (request.method === "GET" && round) {
        const picture = uiVerify.picture(id, round, file);
        if (!picture) return send(response, 404, { error: "No such picture." }), true;
        response.writeHead(200, { "content-type": "image/png", "cache-control": round === "live" ? "no-store" : "private, max-age=60" });
        response.end(fs.readFileSync(picture));
        return true;
      }
      if (request.method === "POST" && action === "approve") return send(response, 200, await uiVerify.publish(id, me.id)), true;
      if (request.method === "POST" && action === "otp") return send(response, 200, uiVerify.submitOtp(id, String((await readBody(request)).code ?? ""))), true;
      if (request.method === "POST" && action === "discard") return send(response, 200, await uiVerify.discard(id)), true;
    }
  } catch (error) {
    send(response, typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 400, { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
  return false;
}
