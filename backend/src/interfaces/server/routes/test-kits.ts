import type http from "node:http";

import { kitKeyPattern, testKitsFor } from "../../../features/test-kits/index.js";
import type { ServerContext } from "./context.js";

const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];

/**
 * Test kits for the console: the steps written for a story in the application's test-kits folder, run against the local services or
 * checked in an environment's logs, with their results kept per environment. Running a step can send a Kafka message, so it is refused
 * unless the console is used from this machine's own loopback address.
 */
export async function testKitRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== "/api/test-kits" && !url.pathname.startsWith("/api/test-kits/")) return false;
  const { config, send, readBody, principalOf } = ctx;
  const me = principalOf(request);
  const fail = (error: unknown) => send(response, typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 400, { error: (error as Error).message });
  const enabled = config.applications.filter((app) => app.enabled);
  const applicationId = url.searchParams.get("application")?.trim() || me.applicationId || (enabled.length === 1 ? enabled[0].id : "");
  if (!applicationId) return send(response, 400, { error: "Choose an application first." }), true;

  try {
    const kits = testKitsFor(config, applicationId, me.admin);
    const key = (value: unknown) => {
      const text = String(value ?? "").trim();
      if (!kitKeyPattern.test(text)) throw Object.assign(new Error(`"${text}" is not a ticket key.`), { status: 400 });
      return text;
    };

    if (request.method === "GET" && url.pathname === "/api/test-kits") {
      return send(response, 200, { kits: kits.list(), environments: kits.environments }), true;
    }
    if (request.method === "GET" && url.pathname === "/api/test-kits/kit") {
      return send(response, 200, kits.get(key(url.searchParams.get("key")))), true;
    }
    if (request.method === "GET" && url.pathname === "/api/test-kits/report") {
      return send(response, 200, { markdown: kits.report(key(url.searchParams.get("key")), url.searchParams.get("environment")?.trim() ?? "") }), true;
    }
    if (request.method !== "POST") return false;
    const body = await readBody(request);
    const environment = String(body.environment ?? "").trim();
    if (url.pathname === "/api/test-kits/run") {
      if (!loopback.includes(request.socket.remoteAddress ?? "")) return send(response, 403, { error: "Steps can be run only from the machine the console runs on." }), true;
      const values = body.values && typeof body.values === "object" && !Array.isArray(body.values) ? (body.values as Record<string, unknown>) : {};
      return send(response, 200, { result: await kits.runStep({ key: key(body.key), step: String(body.step ?? ""), environment, values, by: me.name }) }), true;
    }
    if (url.pathname === "/api/test-kits/mark") {
      return send(response, 200, { result: kits.mark({ key: key(body.key), step: String(body.step ?? ""), environment, passed: body.passed === true, by: me.name, detail: typeof body.detail === "string" ? body.detail.slice(0, 1000) : "" }) }), true;
    }
    if (url.pathname === "/api/test-kits/clear") {
      kits.clear(key(body.key), environment);
      return send(response, 200, { ok: true }), true;
    }
    return false;
  } catch (error) {
    return fail(error), true;
  }
}
