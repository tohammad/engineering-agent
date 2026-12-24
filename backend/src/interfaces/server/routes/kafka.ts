import type http from "node:http";

import { kafkaFor } from "../../../connectors/kafka/index.js";
import type { KafkaBrowseMode, KafkaBrowseRequest } from "../../../model/kafka.js";
import type { ServerContext } from "./context.js";

const loopback = ["127.0.0.1", "::1", "::ffff:127.0.0.1"];
const modes: KafkaBrowseMode[] = ["newest", "oldest", "offset", "timestamp", "after"];

const optionalNumber = (value: unknown) => (value === undefined || value === null || value === "" ? undefined : Number(value));

/** Reads a browse request from a body, refusing anything that is not a plain number where a number is meant. */
export function browseRequest(body: Record<string, unknown>): KafkaBrowseRequest {
  const mode = String(body.mode ?? "newest") as KafkaBrowseMode;
  if (!modes.includes(mode)) throw Object.assign(new Error(`Unknown mode "${mode}". Use ${modes.join(", ")}.`), { status: 400 });
  const partition = optionalNumber(body.partition);
  const offset = optionalNumber(body.offset);
  const timestamp = optionalNumber(body.timestamp);
  const limit = optionalNumber(body.limit) ?? 50;
  const scan = optionalNumber(body.scan);
  for (const [name, value] of Object.entries({ partition, offset, timestamp, limit, scan })) {
    if (value !== undefined && (!Number.isFinite(value) || value < 0 || !Number.isInteger(value))) throw Object.assign(new Error(`${name} must be a whole number of 0 or more.`), { status: 400 });
  }
  const cursor: Record<string, number> = {};
  if (body.cursor && typeof body.cursor === "object" && !Array.isArray(body.cursor)) {
    for (const [key, value] of Object.entries(body.cursor as Record<string, unknown>)) if (/^\d+$/.test(key) && Number.isInteger(Number(value)) && Number(value) >= 0) cursor[key] = Number(value);
  }
  const filter = typeof body.filter === "string" ? body.filter.slice(0, 500) : undefined;
  return {
    topic: String(body.topic ?? ""),
    mode,
    limit,
    ...(partition !== undefined ? { partition } : {}),
    ...(offset !== undefined ? { offset } : {}),
    ...(timestamp !== undefined ? { timestamp } : {}),
    ...(mode === "after" ? { cursor } : {}),
    ...(filter?.trim() ? { filter } : {}),
    ...(scan !== undefined ? { scan } : {}),
  };
}

/**
 * Kafka for the console: the clusters an application lists, their topics, partitions, settings and consumer groups, the messages in a
 * topic, and (where a cluster allows it) sending one. Reading never joins a consumer group of the application: each read uses a group of its
 * own that commits nothing and is deleted after. Sending changes a shared system, so it is refused unless the cluster allows it and the
 * console is used from this machine's own loopback address.
 */
export async function kafkaRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (url.pathname !== "/api/kafka" && !url.pathname.startsWith("/api/kafka/")) return false;
  const { config, send, readBody, principalOf } = ctx;
  const me = principalOf(request);
  const fail = (error: unknown) => send(response, typeof (error as { status?: unknown }).status === "number" ? (error as { status: number }).status : 400, { error: (error as Error).message });
  let hub;
  try { hub = kafkaFor(config, url.searchParams.get("application")?.trim() || me.applicationId || undefined); } catch (error) { return send(response, 404, { error: (error as Error).message }), true; }
  const fresh = url.searchParams.get("fresh") === "1";
  const clusterId = url.searchParams.get("cluster")?.trim() ?? "";

  try {
    if (request.method === "GET" && url.pathname === "/api/kafka") {
      return send(response, 200, { clusters: hub.clusters(me.admin), topics: hub.settings.topics }), true;
    }
    if (request.method === "GET" && url.pathname === "/api/kafka/overview") {
      return send(response, 200, await hub.explorer(clusterId, me.admin).overview(fresh)), true;
    }
    if (request.method === "GET" && url.pathname === "/api/kafka/topic") {
      return send(response, 200, await hub.explorer(clusterId, me.admin).topic(url.searchParams.get("topic") ?? "", fresh)), true;
    }
    if (request.method === "GET" && url.pathname === "/api/kafka/group") {
      return send(response, 200, await hub.explorer(clusterId, me.admin).group(url.searchParams.get("group") ?? "", fresh)), true;
    }
    if (request.method === "POST" && url.pathname === "/api/kafka/messages") {
      const body = await readBody(request);
      const explorer = hub.explorer(String(body.cluster ?? clusterId), me.admin);
      const result = await explorer.browse(browseRequest(body));
      // Live tail asks every few seconds; only reads that return something are worth a line.
      if (result.messages.length && (body.mode !== "after")) console.log(`${me.id} read ${result.messages.length} message${result.messages.length === 1 ? "" : "s"} of ${explorer.cluster.id}/${result.topic}.`);
      return send(response, 200, result), true;
    }
    if (request.method === "POST" && url.pathname === "/api/kafka/produce") {
      if (!loopback.includes(request.socket.remoteAddress ?? "")) return send(response, 403, { error: "Messages can be sent only from the machine the console runs on." }), true;
      const body = await readBody(request);
      const explorer = hub.explorer(String(body.cluster ?? clusterId), me.admin);
      if (explorer.cluster.confirm && String(body.confirm ?? "").trim() !== explorer.cluster.id) return send(response, 400, { error: `Type ${explorer.cluster.id} to confirm sending to ${explorer.cluster.label}.` }), true;
      const headers = body.headers && typeof body.headers === "object" && !Array.isArray(body.headers)
        ? Object.fromEntries(Object.entries(body.headers as Record<string, unknown>).filter(([name]) => name.trim()).map(([name, value]) => [name.trim(), String(value ?? "")]))
        : undefined;
      const partition = optionalNumber(body.partition);
      if (partition !== undefined && (!Number.isInteger(partition) || partition < 0)) return send(response, 400, { error: "partition must be a whole number of 0 or more." }), true;
      const topic = String(body.topic ?? "");
      const result = await explorer.produce({
        topic,
        value: String(body.value ?? ""),
        ...(typeof body.key === "string" && body.key !== "" ? { key: body.key } : {}),
        ...(partition !== undefined ? { partition } : {}),
        ...(headers && Object.keys(headers).length ? { headers } : {}),
      });
      console.log(`${me.id} sent a message to ${explorer.cluster.id}/${topic} (partition ${result.partition}, offset ${result.offset}).`);
      return send(response, 200, result), true;
    }
  } catch (error) {
    return fail(error), true;
  }
  return false;
}
