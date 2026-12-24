import type http from "node:http";
import path from "node:path";

import { listStates } from "../../../pipeline/core/state.js";
import { activeRuns, listRunWorktrees, purgeWorktrees } from "../../../platform/workspace/purge.js";
import type { ServerContext } from "./context.js";

/**
 * The disk the runs' worktrees take, and removing old ones. Removal is as careful as the command line: a worktree with uncommitted files,
 * commits the remote lacks, or a run that is working is never removed, whatever is asked. Branches are never deleted.
 */
export async function workspaceRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/workspaces")) return false;
  const { config, send, readBody } = ctx;
  const apps = config.applications.filter((app) => app.enabled && app.isolation.mode === "worktree");
  const optionsFor = (app: (typeof apps)[number]) => ({
    root: path.resolve(config.paths.workspaceRoot, app.isolation.root),
    workspaceRoot: config.paths.workspaceRoot,
    repositories: app.repositories,
    isActive: activeRuns(listStates(config.paths.stateDir)),
  });

  if (request.method === "GET" && url.pathname === "/api/workspaces") {
    const applications = [];
    for (const app of apps) {
      const runs = await listRunWorktrees(optionsFor(app));
      applications.push({ id: app.id, name: app.name, root: optionsFor(app).root, totalBytes: runs.reduce((sum, run) => sum + run.sizeBytes, 0), runs });
    }
    send(response, 200, { applications });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/workspaces/purge") {
    const body = await readBody(request);
    const app = apps.find((item) => item.id === body.application);
    if (!app) return send(response, 404, { error: "That application does not keep worktrees." }), true;
    const runs = Array.isArray(body.runs) ? body.runs.filter((item): item is string => typeof item === "string" && /^[\w.-]+$/.test(item)) : [];
    if (runs.length === 0) return send(response, 400, { error: "Choose at least one run." }), true;
    const before = new Map((await listRunWorktrees(optionsFor(app))).map((item) => [item.run, item.sizeBytes]));
    const lines = await purgeWorktrees({ ...optionsFor(app), olderThanMs: 0, dryRun: false, only: runs });
    const freedBytes = lines.filter((line) => line.action === "removed").reduce((sum, line) => sum + (before.get(line.run) ?? 0), 0);
    send(response, 200, { results: lines, freedBytes });
    return true;
  }
  return false;
}
