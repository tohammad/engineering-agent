import { request, withApplication } from "./client";

export interface CommandVariable {
  name: string;
  label: string;
  help?: string;
  secret: boolean;
  required: boolean;
  default?: string;
  control?: "text" | "checkbox";
  /** Shown only for these environments. Absent: every environment. */
  environments?: string[];
}

export interface CommandServiceInfo {
  id: string;
  label: string;
  repo: string;
  group: string;
  checked: boolean;
}

export interface CommandInfo {
  id: string;
  label: string;
  description?: string;
  group: string;
  cwd: string;
  command: string;
  variables: CommandVariable[];
  /** The environments it may run against. Absent: all of them. */
  environments?: string[];
  /** deploy: shown on the Deploy page instead of Run commands. */
  menu?: "deploy";
  servicesVariable?: string;
  services?: CommandServiceInfo[];
  timeoutSeconds: number;
}

export interface CommandEnvironmentInfo {
  id: string;
  label: string;
  description?: string;
  /** The environment's id must be typed to run against it. */
  confirm: boolean;
  /** Variables the person must type to use it. */
  ask: string[];
  /** False when the engine's own environment (backend/.env) lacks what it refers to. */
  ready: boolean;
  missing: string[];
  /** Names it sets. Their values never leave the server. */
  sets: string[];
}

export type CommandRunStatus = "running" | "succeeded" | "failed" | "timed-out" | "cancelled";

export interface CommandRun {
  id: string;
  commandId: string;
  commandLabel: string;
  environmentId: string;
  environmentLabel: string;
  startedBy: string;
  startedAt: string;
  finishedAt?: string;
  status: CommandRunStatus;
  exitCode?: number;
  /** The names of the variables typed for the run, never their values. */
  typed: string[];
  detail?: string;
}

export const loadCommands = (token: string) => request<{ environments: CommandEnvironmentInfo[]; commands: CommandInfo[]; runs: CommandRun[] }>(withApplication("/api/commands"), token);

export const runCommand = (token: string, body: { command: string; environment: string; values: Record<string, string>; confirm?: string }) =>
  request<{ run: CommandRun }>(withApplication("/api/commands/run"), token, { method: "POST", body: JSON.stringify(body) });

/** The run, and its output from a position on. Pass the returned `next` to get only what is new. */
export const loadCommandRun = (token: string, id: string, after = 0) => request<{ run: CommandRun; text: string; next: number }>(withApplication(`/api/commands/run?id=${encodeURIComponent(id)}&after=${after}`), token);

export const cancelCommandRun = (token: string, id: string) => request<{ cancelled: boolean }>(withApplication("/api/commands/cancel"), token, { method: "POST", body: JSON.stringify({ id }) });

/** Clears the finished runs from the history (the ones the person may see). A run that is going stays. */
export const clearCommandHistory = (token: string) => request<{ removed: number }>(withApplication("/api/commands/runs"), token, { method: "DELETE" });
