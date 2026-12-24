import type { AgentConfig } from "../config/index.js";
import { CommandRuns, type CommandHost } from "./runner.js";

export { CommandRuns } from "./runner.js";
export type { CommandOverview, CommandHost, RunningProcess } from "./runner.js";

const shared = new Map<string, CommandRuns>();

/**
 * The commands of an application. One instance is kept for each application, because it knows which processes are running.
 * Without an application id, the one application that lists commands is used.
 */
export function commandsFor(config: AgentConfig, applicationId?: string, host?: CommandHost): CommandRuns {
  const apps = config.applications.filter((app) => app.enabled && app.commands && (!applicationId || app.id === applicationId));
  if (apps.length !== 1) {
    throw new Error(apps.length === 0 ? "No application lists commands. Add commands.yaml to its folder in agent-config." : `More than one application lists commands (${apps.map((app) => app.id).join(", ")}). Name one.`);
  }
  const app = apps[0];
  if (host) return new CommandRuns({ applicationId: app.id, definitions: app.commands!, workspaceRoot: config.paths.workspaceRoot, stateDir: config.paths.stateDir, host });
  let runs = shared.get(app.id);
  if (!runs) {
    runs = new CommandRuns({ applicationId: app.id, definitions: app.commands!, workspaceRoot: config.paths.workspaceRoot, stateDir: config.paths.stateDir });
    shared.set(app.id, runs);
  }
  return runs;
}
