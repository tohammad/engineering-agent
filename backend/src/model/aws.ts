export type AwsEnvironmentName = "dev" | "uat" | "prod";

/** One AWS account or environment the inspector may read. Credentials are environment variable names, never values. */
export interface AwsEnvironmentSettings {
  label: string;
  region: string;
  accessKeyEnv: string;
  secretKeyEnv: string;
  sessionTokenEnv?: string;
  /** The Cognito user pools the inspector may describe. Anything else is refused. */
  cognitoUserPools: string[];
}

/**
 * Read-only AWS inspection for an application, from applications/<id>/aws.yaml. The orchestrator makes the calls and
 * gives the agent a masked summary: the agent never holds the keys and cannot call AWS itself.
 */
export interface ApplicationAws {
  environments: Partial<Record<AwsEnvironmentName, AwsEnvironmentSettings>>;
  /** Words in a story's summary or description that make a run gather AWS facts. */
  triggers: string[];
  /** Environments a run reads on its own when a trigger matches. Others are read only from the command line. */
  pipelineEnvironments: AwsEnvironmentName[];
  cloudtrail: { days: number; events: string[] };
}
