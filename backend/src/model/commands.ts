/**
 * A command an application lets people run from the console, in one of its repositories, against one of its environments.
 * Only commands listed in the application's commands.yaml can run: the console never runs text a person typed.
 */

/** A value the person may give when running the command, such as a database address. It reaches the command only as an environment variable. */
export interface CommandVariable {
  /** The environment variable's name. */
  name: string;
  label: string;
  help?: string;
  /** Hidden while typed, kept out of the saved record, and masked in the output. */
  secret: boolean;
  /** The run is refused without a value from the person, from the chosen environment, or a default. */
  required: boolean;
  default?: string;
  /** checkbox is a yes/no. text is a typed value. */
  control: "text" | "checkbox";
  /** Show this variable only for these environment ids. Absent: every environment the command can use. */
  environments?: string[];
}

/** One service a person can include in a deploy. */
export interface CommandService {
  id: string;
  label: string;
  /** Passed to the command when the box is checked, usually the repository name. */
  repo: string;
  group: string;
  /** Checked when the Deploy page opens. */
  checked: boolean;
}

export interface CommandDefinition {
  id: string;
  label: string;
  description?: string;
  /** Commands shown together, such as the repository's name. */
  group: string;
  /** The folder it runs in, relative to the workspace root. */
  cwd: string;
  /** Shell lines run before the command, such as loading the right node version. */
  prelude?: string;
  command: string;
  /** The environment variables this command takes from the person. Nothing else can be set from the console. */
  variables: CommandVariable[];
  /** Variables fixed for this command, whatever the environment. */
  env: Record<string, string>;
  /** The environments it may run against (ids). Absent: every environment of the application. */
  environments?: string[];
  /**
   * deploy: the console shows this command on the Deploy page, with a checkbox for each service, and hides it from Run commands.
   */
  menu?: "deploy";
  /** The variable that receives the checked services, comma-separated. Required when menu is deploy. */
  servicesVariable?: string;
  services?: CommandService[];
  /** The run is stopped after this many seconds. */
  timeoutSeconds: number;
}

export interface CommandEnvironment {
  id: string;
  label: string;
  description?: string;
  /** The person must type the environment's id to run anything against it (for example for a shared or production database). */
  confirm: boolean;
  /** Variables the person must type to use this environment (for example the address of a database that is not configured here). Each must be one the command declares. */
  ask: string[];
  /**
   * Variables this environment sets. A value of exactly ${NAME} is read from the engine's own environment (backend/.env) when the command
   * runs, so a secret stays on the server and is never sent to the console. Any other text is used as it is.
   */
  env: Record<string, string>;
}

export interface ApplicationCommands {
  environments: CommandEnvironment[];
  commands: CommandDefinition[];
}

export type CommandRunStatus = "running" | "succeeded" | "failed" | "timed-out" | "cancelled";

/** What is kept of a run. Values the person typed or the environment supplied are never in it, only the names of the variables. */
export interface CommandRunRecord {
  id: string;
  applicationId: string;
  commandId: string;
  commandLabel: string;
  environmentId: string;
  environmentLabel: string;
  startedBy: string;
  startedAt: string;
  finishedAt?: string;
  status: CommandRunStatus;
  exitCode?: number;
  /** Names of the variables the person typed for this run. */
  typed: string[];
  /** Why it did not start or end well, in plain words. */
  detail?: string;
}
