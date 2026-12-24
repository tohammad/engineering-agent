import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

import { designFile, designOverview, designRoot } from "../../../features/design-system/index.js";
import type { ServerContext } from "./context.js";

/** The design system, for the console's Design system screen: its contents, and a link for the frames that show its pages. */
export async function designRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/design")) return false;
  const { send, config, designLinks } = ctx;
  if (request.method !== "GET") return false;
  const apps = config.applications.filter((app) => app.enabled && designRoot(app));
  const app = apps.find((item) => item.id === url.searchParams.get("app")) ?? apps[0];
  if (!app || !designLinks) return send(response, 404, { error: "No design system is set up. Put one in the application's design folder." }), true;
  const root = designRoot(app)!;
  if (url.pathname === "/api/design") {
    send(response, 200, { application: app.id, applications: apps.map((item) => ({ id: item.id, name: item.name })), ...designOverview(root), baseUrl: `/design-files/${designLinks.issue(app.id)}/` });
    return true;
  }
  if (url.pathname === "/api/design/text") {
    const file = designFile(root, url.searchParams.get("path") ?? "");
    if (!file || !/\.(md|css|json)$/i.test(file.file)) return send(response, 404, { error: "No such file." }), true;
    send(response, 200, { path: path.basename(file.file), text: fs.readFileSync(file.file, "utf8").slice(0, 80_000) });
    return true;
  }
  return false;
}
