import { formatAwsInspection, inspectAwsEnvironment, storiesWantAws } from "../../connectors/aws/index.js";
import { redactSecrets } from "../../platform/security/secrets.js";
import { securityFor } from "../../platform/security/settings.js";
import { RunContext } from "../core/deps.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Live AWS settings (Cognito user pools and app clients, CloudTrail events) for a story that talks about them, read by
 * the orchestrator with the environment's read-only key and masked before the agent sees them. Best effort: missing
 * keys or a refused call leave the run without them and say why in the log. Read once per run.
 */
export async function gatherAwsEvidence(run: RunContext): Promise<string | undefined> {
  const { app, stories, scope, log } = run;
  if (scope.awsEvidence !== undefined) return scope.awsEvidence || undefined;
  const aws = app.aws;
  if (!aws || !storiesWantAws(aws, stories) || aws.pipelineEnvironments.length === 0) {
    scope.awsEvidence = "";
    return undefined;
  }
  const extra = securityFor([app], app.id).extraPatterns;
  const parts: string[] = [];
  for (const environment of aws.pipelineEnvironments) {
    try {
      const report = await inspectAwsEnvironment(aws, environment, { audit: (line) => log(`${line} (${environment}, read-only)`) });
      const clean = redactSecrets(formatAwsInspection(report), extra);
      if (clean.count > 0) log(`Masked ${clean.count} secret-like value${clean.count === 1 ? "" : "s"} in the AWS facts before the agent saw them.`);
      parts.push(clean.text);
      log(`AWS ${report.label}: read ${report.pools.length} user pool${report.pools.length === 1 ? "" : "s"}${report.trail ? " and CloudTrail" : ""}${report.problems.length ? `, ${report.problems.length} could not be read` : ""}.`);
    } catch (error) {
      log(`AWS ${environment} skipped: ${message(error)}`);
    }
  }
  scope.awsEvidence = parts.join("\n\n");
  return scope.awsEvidence || undefined;
}
