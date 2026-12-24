import { request, withApplication } from "./client";

export type ServiceState = "running" | "starting" | "stopped" | "external" | "failed";

export interface ServiceRow {
  id: string;
  label: string;
  kind: "process" | "container" | "compose";
  group: string;
  port?: number;
  debugPort?: number;
  debug?: boolean;
  /** The debugger is always listening (nothing to switch on), and which one it is. */
  debugAlways?: boolean;
  debugAdapter?: "node" | "python" | "go";
  /** The VS Code attach entry for this service. Present when it has a debug port. */
  attach?: {
    name: string;
    type: string;
    request: "attach";
    mode?: string;
    host?: string;
    port?: number;
    cwd?: string;
    restart?: boolean;
    skipFiles?: string[];
    justMyCode?: boolean;
    connect?: { host: string; port: number };
  };
  /** The environments it can be pointed at, and the one it was started against (absent: its default). */
  stages?: Array<{ id: string; label: string; confirm: boolean }>;
  stage?: string;
  state: ServiceState;
  pid?: number;
  detail?: string;
  /** The git repository its folder is in and the branch checked out there. */
  repo?: string;
  branch?: string;
}

export interface ServiceActionResult {
  id: string;
  action: "started" | "stopped" | "already-running" | "already-stopped" | "skipped" | "failed" | "switched";
  message: string;
}

export type ServiceAction = "start" | "stop" | "restart" | "free";

export const loadServices = (token: string) => request<{ groups: string[]; services: ServiceRow[]; debugFile?: string }>(withApplication("/api/services"), token);

/** `stage` points a UI service at another environment ("" is its default); left out, a restart keeps the one it had. */
export const runServiceAction = (token: string, action: ServiceAction, target?: string, debug?: boolean, stage?: string) =>
  request<{ results: ServiceActionResult[] }>(withApplication(`/api/services/${action}`), token, { method: "POST", body: JSON.stringify({ ...(target ? { target } : {}), ...(debug === undefined ? {} : { debug }), ...(stage === undefined ? {} : { stage }) }) });

export const loadServiceLog = (token: string, service: string, lines = 200) =>
  request<{ log: string }>(withApplication(`/api/services/logs?service=${encodeURIComponent(service)}&lines=${lines}`), token);

export const loadServiceBranches = (token: string, service: string) =>
  request<{ branches: string[] }>(withApplication(`/api/services/branches?service=${encodeURIComponent(service)}`), token);

/** Checks out another branch in the service's repository (every service in that repository moves with it). */
export const switchServiceBranch = (token: string, service: string, branch: string) =>
  request<{ results: ServiceActionResult[] }>(withApplication("/api/services/branch"), token, { method: "POST", body: JSON.stringify({ target: service, branch }) });
