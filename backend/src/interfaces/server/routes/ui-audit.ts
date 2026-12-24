import fs from "node:fs";
import type http from "node:http";

import { designOverview, designRoot } from "../../../features/design-system/index.js";
import type { ServerContext } from "./context.js";
import { assertVisible, ownerFilter } from "../../../platform/auth/access.js";

/** UI design audits from the console: start one, follow it, read its report, diff and pictures, then approve or discard. See features/ui-audit. */
export async function uiAuditRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/ui-audit")) return false;
  const { uiAudit, send, readBody, principalOf, config } = ctx;
  if (!uiAudit) return send(response, 503, { error: "UI audits are not set up on this server." }), true;
  const me = principalOf(request);
  try {
    if (request.method === "GET" && url.pathname === "/api/ui-audit") {
      const apps = config.applications
        .filter((app) => app.enabled && app.policy?.uiAudit)
        .map((app) => {
          const policy = app.policy!.uiAudit!;
          return { id: app.id, name: app.name, repository: policy.repository, uiRoot: policy.uiRoot, baseBranches: policy.baseBranches, scopes: policy.scopes, allowRelax: policy.allowRelax, maxFiles: policy.maxFiles, hasChecks: policy.checks.map((check) => check.label), hasPictures: Boolean(policy.capture?.screens.length), fixRounds: policy.fixRounds, tests: [...policy.tests.map((test) => test.label), ...policy.e2eSuites], designSystem: designRoot(app) ? designOverview(designRoot(app)!).name : "" };
        });
      send(response, 200, { applications: apps, items: uiAudit.list(30, ownerFilter(me)).map(({ log, ...rest }) => ({ ...rest, log: log.slice(-3) })) });
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/ui-audit/bases") {
      send(response, 200, await uiAudit.bases(url.searchParams.get("app") ?? ""));
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/ui-audit") {
      const body = await readBody(request);
      send(response, 202, await uiAudit.start(me.id, { applicationId: String(body.application ?? ""), base: String(body.base ?? ""), scope: Array.isArray(body.scope) ? body.scope.map(String) : String(body.scope ?? "").split(/[,\n]/), mode: body.mode === "report" ? "report" : "fix", markup: body.markup === true, relax: Array.isArray(body.relax) ? body.relax.map(String) : [], issueKey: String(body.issueKey ?? "").trim() || undefined }));
      return true;
    }
    const match = /^\/api\/ui-audit\/([0-9a-f]{12})(?:\/(report|diff|approve|discard|picture\/(before|after)\/([a-z][a-z0-9-]*)))?$/.exec(url.pathname);
    if (match) {
      const [, id, action, which, screen] = match;
      const found = uiAudit.get(id);
      if (found) assertVisible(me, found.createdBy, "audit");
      if (request.method === "GET" && !action) {
        const record = uiAudit.get(id);
        return send(response, record ? 200 : 404, record ?? { error: "That audit is not known." }), true;
      }
      if (request.method === "GET" && action === "report") {
        const text = uiAudit.report(id);
        return send(response, text ? 200 : 404, text ? { markdown: text } : { error: "There is no report yet." }), true;
      }
      if (request.method === "GET" && action === "diff") {
        send(response, 200, { diff: await uiAudit.diff(id) });
        return true;
      }
      if (request.method === "GET" && which) {
        const file = uiAudit.picture(id, which as "before" | "after", screen);
        if (!file) return send(response, 404, { error: "No such picture." }), true;
        response.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=60" });
        response.end(fs.readFileSync(file));
        return true;
      }
      if (request.method === "POST" && action === "approve") {
        send(response, 200, await uiAudit.approve(id, me.id));
        return true;
      }
      if (request.method === "POST" && action === "discard") {
        send(response, 200, await uiAudit.discard(id));
        return true;
      }
    }
  } catch (error) {
    send(response, typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 400, { error: error instanceof Error ? error.message : String(error) });
    return true;
  }
  return false;
}
