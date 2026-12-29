import type http from "node:http";
import path from "node:path";

import { validBranch } from "../../../pipeline/intake/target-branch.js";
import { baseOf } from "../../../platform/workspace/bases.js";
import { git } from "../../../platform/workspace/git.js";
import type { ServerContext } from "./context.js";

/** The branches on origin of each of an application's repositories, for choosing where work starts and where its pull request goes. */
export async function branchRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (request.method !== "GET" || url.pathname !== "/api/branches") return false;
  const { config, send } = ctx;
  const app = config.applications.find((item) => item.enabled && item.id === url.searchParams.get("app"));
  if (!app) throw new Error("Choose an application.");
  const repositories = await Promise.all(
    app.repositories.map(async (repo) => {
      const listed = await git(path.join(config.paths.workspaceRoot, repo.path), ["ls-remote", "--heads", "origin"]);
      const branches = listed.code === 0 ? listed.stdout.split("\n").map((line) => line.split("\t")[1]?.replace(/^refs\/heads\//, "") ?? "").filter(validBranch) : [];
      return { name: repo.name, base: baseOf(app, repo.name), branches, listed: listed.code === 0 };
    })
  );
  send(response, 200, { repositories });
  return true;
}
