/** A local service an application needs to run: a process the engine starts, or a docker container. */
export type ServiceKind = "process" | "container" | "compose";

/** Which debugger a service listens with: the Node inspector, debugpy, or Delve. */
export type DebugAdapter = "node" | "python" | "go";

/** One environment a service can be started against. */
export interface ServiceStage {
  /** Letters, digits and dashes: it is sent from the console and must be one of the listed ones. */
  id: string;
  label: string;
  command: string;
  /** The person must confirm before starting against it (for example anything shared or live). */
  confirm: boolean;
}

export interface ServiceDefinition {
  id: string;
  label: string;
  kind: ServiceKind;
  /** Names shown together and started/stopped as a set, such as "infra" or "backend". Start order is the file order. */
  group: string;
  /** Services that start first (ids). Starting a service starts these too, and it is not started when one of them does not come up. */
  dependsOn: string[];
  /** Services that start first (ids), like dependsOn, but the service is started even when one of them does not come up. */
  optionalDependsOn: string[];
  /** process: the shell command. */
  command?: string;
  /** process: folder, relative to the workspace root. */
  cwd?: string;
  /** process: shell lines run before the command, such as loading the right node version. */
  prelude?: string;
  /** process: extra environment. */
  env: Record<string, string>;
  /** container: docker container name. */
  container?: string;
  /** compose: the compose file (relative to the workspace root) and the service in it (all when absent). */
  composeFile?: string;
  composeService?: string;
  /** A TCP port that answers when the service is up. Without one, "running" means the process or container is alive. */
  port?: number;
  /** process: the port a debugger attaches to. The command carries {inspect} (Node --inspect), {debug_flag} (Nest --debug) or {delve} (Go Delve). Those are empty, or `go run` for {delve}, unless started in debug mode. */
  debugPort?: number;
  /** process: the debugger is always listening on debug_port (the command starts it itself, like debugpy --listen), so there is no mode to switch. */
  debugAlways?: boolean;
  /** Which debugger listens, so the console can say how to attach. Inferred from {inspect}, {debug_flag} or {delve} when omitted. */
  debugAdapter?: DebugAdapter;
  /**
   * process: other environments the service can be pointed at (for a UI: its own QA, UAT or sandbox backend), each started with its own
   * command. Without a choice the service starts with `command`.
   */
  stages?: ServiceStage[];
  /** How long to wait for the port after starting, in seconds. */
  startTimeoutSeconds: number;
}

export interface ApplicationServices {
  services: ServiceDefinition[];
}
