import { ApplicationAws, AwsEnvironmentName, Story } from "../../types.js";
import { allowedOperations, awsSdkCaller, guarded, ReadOnlyAws } from "./client.js";
import { CognitoPoolFacts, inspectCognitoPool } from "./cognito.js";
import { lookupTrailEvents, TrailReport } from "./cloudtrail.js";

export { allowedOperations, isAllowedOperation, credentialHint } from "./client.js";
export { awsEnvironments } from "./settings.js";

export interface AwsInspection {
  environment: AwsEnvironmentName;
  label: string;
  region: string;
  at: string;
  pools: CognitoPoolFacts[];
  trail?: TrailReport;
  /** What could not be read, and why. One failure does not stop the rest. */
  problems: string[];
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Reads one environment: each configured user pool, then the CloudTrail events. Read-only, whatever the key allows. */
export async function inspectAwsEnvironment(
  aws: ApplicationAws,
  environment: AwsEnvironmentName,
  options: { env?: NodeJS.ProcessEnv; caller?: ReadOnlyAws; audit?: (line: string) => void; now?: Date } = {}
): Promise<AwsInspection> {
  const settings = aws.environments[environment];
  if (!settings) throw new Error(`aws.yaml has no ${environment} environment.`);
  const real = options.caller ? undefined : awsSdkCaller(settings, options.env ?? process.env);
  const caller = guarded(options.caller ?? real!, options.audit);
  const report: AwsInspection = { environment, label: settings.label, region: settings.region, at: (options.now ?? new Date()).toISOString(), pools: [], problems: [] };
  try {
    for (const pool of settings.cognitoUserPools) {
      try {
        report.pools.push(await inspectCognitoPool(caller, pool));
      } catch (error) {
        report.problems.push(`Cognito ${pool}: ${message(error)}`);
      }
    }
    if (aws.cloudtrail.events.length) {
      try {
        const clientIds = report.pools.flatMap((pool) => pool.clients.map((client) => client.id));
        report.trail = await lookupTrailEvents(caller, { region: settings.region, days: aws.cloudtrail.days, events: aws.cloudtrail.events, userPools: settings.cognitoUserPools, clientIds, now: options.now });
      } catch (error) {
        report.problems.push(`CloudTrail: ${message(error)}`);
      }
    }
  } finally {
    real?.close();
  }
  return report;
}

/** Whether a run's stories talk about something the inspector can read, by the trigger words in aws.yaml. */
export function storiesWantAws(aws: ApplicationAws | undefined, stories: Pick<Story, "summary" | "description">[]) {
  if (!aws || aws.triggers.length === 0) return false;
  const text = stories.map((story) => `${story.summary}\n${story.description}`).join("\n").toLowerCase();
  return aws.triggers.some((word) => text.includes(word));
}

/** The report as markdown, for the agent's prompt and for a person at the command line. */
export function formatAwsInspection(report: AwsInspection): string {
  const lines = [`### AWS ${report.label} (${report.region}), read at ${report.at}`];
  for (const pool of report.pools) {
    lines.push(
      `\n#### Cognito user pool ${pool.id}${pool.name ? ` (${pool.name})` : ""}`,
      `- Sign-in: username attributes [${pool.usernameAttributes.join(", ") || "none"}], alias attributes [${pool.aliasAttributes.join(", ") || "none"}], auto-verified [${pool.autoVerifiedAttributes.join(", ") || "none"}], keep original until verified [${pool.keepOriginalOnUpdate.join(", ") || "none"}]`,
      `- MFA: ${pool.mfa ?? "not returned"}. Deletion protection: ${pool.deletionProtection ?? "not returned"}.`,
      `- Lambda triggers: ${pool.lambdaTriggers.map((item) => `${item.trigger} → ${item.functionName}`).join(", ") || "none"}`,
      `- Attributes: ${pool.attributes.map((item) => `${item.name}${item.mutable ? " (mutable)" : ""}${item.developerOnly ? " (developer only)" : ""}${item.required ? " (required)" : ""}`).join(", ") || "none"}`
    );
    for (const client of pool.clients) {
      lines.push(
        `- App client "${client.name}" ${client.id}${client.hasSecret ? " (has a secret, not shown)" : ""}`,
        `  - Auth flows: ${client.explicitAuthFlows.join(", ") || "none"}`,
        `  - OAuth: ${client.oauthEnabled ? "on" : "off"}; flows [${client.allowedOAuthFlows.join(", ") || "none"}]; scopes [${client.allowedOAuthScopes.join(", ") || "none"}]; providers [${client.supportedIdentityProviders.join(", ") || "none"}]`,
        `  - Read attributes: ${client.readAttributes ? client.readAttributes.join(", ") || "(empty)" : "(not returned: default)"}`,
        `  - Write attributes: ${client.writeAttributes ? client.writeAttributes.join(", ") || "(empty)" : "(not returned: default, the standard attributes)"}`,
        `  - Token validity: access ${client.tokenValidity.access ?? "default"}, id ${client.tokenValidity.id ?? "default"}, refresh ${client.tokenValidity.refresh ?? "default"}; revocation ${client.enableTokenRevocation === undefined ? "not returned" : client.enableTokenRevocation ? "on" : "off"}`
      );
    }
    if (pool.findings.length) lines.push(`\nChecks (computed by the orchestrator from the settings above):`, ...pool.findings.map((item) => `- ${item}`));
  }
  if (report.trail) {
    const trail = report.trail;
    lines.push(`\n#### CloudTrail, last ${trail.days} days (${trail.region} event history; events naming another pool or client are left out)`);
    for (const item of trail.summaries) {
      lines.push(
        `- ${item.event}: ${item.count} event${item.count === 1 ? "" : "s"}${item.count ? `, ${item.failed} failed, ${item.principals} distinct caller${item.principals === 1 ? "" : "s"}, ${item.first} to ${item.last}` : ""}${item.truncated ? " (stopped at the page limit; there may be more)" : ""}`
      );
    }
    if (trail.samples.length) {
      lines.push(`\nNewest events (callers are hashed for this report only; attribute values are never read):`);
      for (const item of trail.samples) {
        lines.push(`- ${item.time} ${item.event} by ${item.principal} (${item.identityType}, ${item.client})${item.userPoolId ? ` pool ${item.userPoolId}` : item.clientId ? "" : " pool unknown"}${item.clientId ? ` client ${item.clientId}` : ""}${item.attributes.length ? ` changed [${item.attributes.join(", ")}]` : ""}${item.error ? ` failed: ${item.error}` : ""}`);
      }
    }
  }
  if (report.problems.length) lines.push(`\nCould not read:`, ...report.problems.map((item) => `- ${item}`));
  return lines.join("\n");
}

/** The least-privilege IAM policy for one environment's read-only key: exactly the inspector's allowlist, on its pools. */
export function awsReadOnlyPolicy(aws: ApplicationAws, environment: AwsEnvironmentName) {
  const settings = aws.environments[environment];
  if (!settings) throw new Error(`aws.yaml has no ${environment} environment.`);
  const statements: Array<Record<string, unknown>> = [];
  if (settings.cognitoUserPools.length) {
    statements.push({
      Sid: "CognitoDescribe",
      Effect: "Allow",
      Action: allowedOperations["cognito-idp"].map((name) => `cognito-idp:${name}`),
      Resource: settings.cognitoUserPools.map((pool) => `arn:aws:cognito-idp:${settings.region}:*:userpool/${pool}`),
    });
  }
  if (aws.cloudtrail.events.length) {
    // LookupEvents has no resource-level permissions, so it cannot be narrowed below "*".
    statements.push({ Sid: "CloudTrailLookup", Effect: "Allow", Action: allowedOperations.cloudtrail.map((name) => `cloudtrail:${name}`), Resource: "*" });
  }
  return { Version: "2012-10-17", Statement: statements };
}
