import type http from "node:http";

import { categoryLabel, privacy, privacyCategories } from "../../../platform/privacy/index.js";
import type { ServerContext } from "./context.js";

/** Facts for the console's Data protection page: what is masked, what was masked, and a live check anyone can run. */
export async function privacyRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/privacy")) return false;
  const { send, config } = ctx;
  if (request.method === "GET" && url.pathname === "/api/privacy") {
    const days = Math.min(90, Math.max(1, Number(url.searchParams.get("days")) || 30));
    send(response, 200, {
      mode: privacy.settings.mode,
      categories: privacyCategories.map((category) => ({ id: category, label: categoryLabel[category], on: privacy.settings.categories.includes(category) })),
      allowEmailDomains: privacy.settings.allowEmailDomains,
      binaryAttachments: privacy.binaryAttachments,
      reportInTracker: config.privacy.reportInTracker,
      summary: privacy.summary(days),
      recent: privacy.list(60),
    });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/privacy/run") {
    const record = privacy.get(url.searchParams.get("key") ?? "");
    send(response, record ? 200 : 404, record ?? { error: "Nothing has been checked for that yet." });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/privacy/selftest") {
    send(response, 200, { ranAt: new Date().toISOString(), cases: privacy.selfTest() });
    return true;
  }
  return false;
}
