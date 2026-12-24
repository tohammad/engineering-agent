import type http from "node:http";
import { applicationById } from "../../../platform/config/index.js";
import type { ServerContext } from "./context.js";

/** The shared test data catalogue. */
export async function scenarioRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const { config, send, readBody, principalOf, scenarios } = ctx;
  // The shared test data catalogue: QA lists it, accepts what agents proposed, edits it, and retires what is dead.
  if (request.method === "GET" && url.pathname === "/api/scenarios") {
    const application = url.searchParams.get("app") ?? "";
    applicationById(config.applications, application);
    const items = (await scenarios.store.list(application)).map((item) => ({ ...item }));
    send(response, 200, { driver: scenarios.store.driver, application, scenarios: items });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/scenarios") {
    const body = await readBody(request);
    const application = String(body.app ?? "");
    applicationById(config.applications, application);
    const id = String(body.id ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(id)) throw new Error("Use lower-case words and hyphens for the id, such as customer-gift-wrap-off.");
    const status = body.status === "needed" ? "needed" : "available";
    const how = String(body.how ?? "").trim();
    if (status === "available" && !how) throw new Error("Say how to use it (the file, the command, or the login), or mark it as needed.");
    const text = (value: unknown) => String(value ?? "").trim();
    const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : text(value).split(",").map((item) => item.trim()).filter(Boolean));
    const result = await scenarios.store.add({ applicationId: application, id, title: text(body.title) || id, description: text(body.description), status, tags: list(body.tags).map((tag) => tag.toLowerCase()), contains: list(body.contains), how, files: [], createdBy: principalOf(request).id });
    if (!result.created) throw Object.assign(new Error(`${id} is already in the catalogue.`), { status: 409 });
    send(response, 201, result.scenario);
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/scenarios/update") {
    const body = await readBody(request);
    const application = String(body.app ?? "");
    applicationById(config.applications, application);
    const status = body.status === undefined ? undefined : String(body.status);
    if (status !== undefined && !["available", "needed", "proposed", "retired"].includes(status)) throw new Error("The status is available, needed, proposed, or retired.");
    const text = (value: unknown) => (value === undefined ? undefined : String(value));
    const list = (value: unknown) => (value === undefined ? undefined : Array.isArray(value) ? value.map(String) : String(value).split(",").map((item) => item.trim()));
    const updated = await scenarios.store.update(
      application,
      String(body.id ?? ""),
      { ...(status ? { status: status as "available" } : {}), title: text(body.title), description: text(body.description), how: text(body.how), tags: list(body.tags), contains: list(body.contains), approvedBy: principalOf(request).id },
      Number(body.version)
    );
    send(response, 200, updated);
    return true;
  }
  return false;
}
