export type LogProviderId = "cloudwatch" | "datadog";

export type LogEnvironmentName = "dev" | "uat" | "prod";

export interface LogEnvironmentSettings {
  /** CloudWatch log group name prefix. Groups under it are listed when the run searches. */
  prefix?: string;
  logGroups: string[];
  /** Datadog: a log query that picks this environment's lines, such as env:prod. */
  query?: string;
  /** The name shown for this slot, such as Sandbox for dev. */
  label?: string;
  /** Datadog: variables holding this slot's own keys, when it lives in another Datadog account. */
  apiKeyEnv?: string;
  appKeyEnv?: string;
}

/** A deployable service whose lines can be picked out of a shared log group. */
export interface LogService {
  id: string;
  label: string;
  /** Text that appears in that service's log line or stream, such as its container or image name. */
  match: string;
}

/** Where an application's logs live. Credentials are environment variable names, never values. */
export interface ApplicationLogs {
  provider: LogProviderId;
  region: string;
  accessKeyEnv: string;
  secretKeyEnv: string;
  sessionTokenEnv?: string;
  /** Datadog: the site (datadoghq.com, datadoghq.eu, us5.datadoghq.com, ...) and the variables that hold the keys. */
  site?: string;
  apiKeyEnv?: string;
  appKeyEnv?: string;
  environments: Record<LogEnvironmentName, LogEnvironmentSettings>;
  services: LogService[];
}
