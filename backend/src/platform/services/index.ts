import fs from "node:fs";
import path from "node:path";
import type { AgentConfig } from "../config/index.js";
import { debugLaunchPath } from "./debug-launch.js";
import { LocalServices, type ServiceHost } from "./runner.js";

export { LocalServices } from "./runner.js";
export type { ServiceResult, ServiceState, ServiceStatus } from "./runner.js";

/** The local services of an application, or an error saying how to add them. */
export function servicesFor(config: AgentConfig, applicationId?: string, host?: ServiceHost): LocalServices {
  const apps = config.applications.filter((app) => app.enabled && app.services && (!applicationId || app.id === applicationId));
  if (apps.length !== 1) {
    throw new Error(apps.length === 0 ? "No application lists local services. Add services.yaml to its folder in agent-config." : `More than one application lists local services (${apps.map((app) => app.id).join(", ")}). Name one.`);
  }
  const launchFile = apps[0].dir ? path.join(apps[0].dir, debugLaunchPath) : "";
  const debugFile = launchFile && fs.existsSync(launchFile) ? path.relative(config.paths.workspaceRoot, launchFile) : undefined;
  return new LocalServices({ applicationId: apps[0].id, definitions: apps[0].services!.services, workspaceRoot: config.paths.workspaceRoot, stateDir: config.paths.stateDir, ...(host ? { host } : {}), ...(debugFile ? { debugFile } : {}) });
}
