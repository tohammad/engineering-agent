import { BuildDiagnosis, DeploymentRecord, IntegrationState, ReviewState } from "../../types.js";

export type RiskLevel = "low" | "medium" | "high";

export interface RiskInput {
  /** Files the pull requests changed. Empty when they could not be read. */
  files: string[];
  review?: ReviewState;
  integration?: IntegrationState;
  deployments?: DeploymentRecord[];
  buildFailures?: BuildDiagnosis[];
  /** The environment the run deploys to, such as uat or prod. */
  environment?: string;
  /** Risks the agent listed in its completion report. */
  remainingRisks?: string[];
}

export interface RiskAssessment {
  level: RiskLevel;
  reasons: string[];
  /** What to do if the deployment misbehaves, written for the person who decides. */
  rollback: string;
}

// Paths whose change deserves a second look. The patterns are about the kind of file, not the product.
const sensitive: Array<{ pattern: RegExp; reason: string; weight: number }> = [
  { pattern: /(^|\/)(migrations?|db\/migrate|flyway|liquibase)\//i, reason: "changes a database migration", weight: 3 },
  { pattern: /\.sql$/i, reason: "changes SQL", weight: 2 },
  { pattern: /(^|\/)(auth|security|permissions?|acl|rbac|crypto)\b/i, reason: "touches authentication or permissions code", weight: 3 },
  { pattern: /(^|\/)(Jenkinsfile|Dockerfile|docker-compose[^/]*|\.github\/workflows\/[^/]+|terraform\/|helm\/|k8s\/)/i, reason: "changes build or deployment configuration", weight: 2 },
  { pattern: /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|go\.mod|requirements[^/]*\.txt|pom\.xml|build\.gradle)$/i, reason: "changes dependencies", weight: 1 },
  { pattern: /(^|\/)\.env|(^|\/)config\/[^/]+\.(ya?ml|json)$/i, reason: "changes configuration", weight: 1 },
];

const production = /^(prod|production|live)$/i;

/** A rating computed from facts the orchestrator holds. The agent's own opinion of the risk is listed, never scored. */
export function assessRisk(input: RiskInput): RiskAssessment {
  const reasons: string[] = [];
  let score = 0;
  const add = (points: number, reason: string) => {
    score += points;
    reasons.push(reason);
  };

  for (const rule of sensitive) {
    const hit = input.files.filter((file) => rule.pattern.test(file));
    if (hit.length > 0) add(rule.weight, `${rule.reason} (${hit.slice(0, 2).join(", ")}${hit.length > 2 ? `, +${hit.length - 2} more` : ""})`);
  }
  if (input.files.length > 40) add(2, `large change: ${input.files.length} files`);
  else if (input.files.length > 15) add(1, `${input.files.length} files changed`);

  const open = input.review?.rounds.at(-1)?.findings.filter((finding) => finding.severity === "major" || finding.severity === "blocker").length ?? 0;
  if (!input.review) add(1, "no automated review ran");
  else if (open > 0) add(open > 2 ? 2 : 1, `${open} major finding${open === 1 ? "" : "s"} from the review are still open`);
  if (input.review && input.review.rounds.length > 1) add(1, `the review needed ${input.review.rounds.length} rounds`);

  if (!input.integration) add(1, "no integration tests ran");
  else if (!input.integration.passed) add(3, "integration tests are failing");
  else if (input.integration.verifiedBy === "agent") add(1, "integration results were reported by the agent, not run by the orchestrator");

  if ((input.buildFailures?.length ?? 0) > 0) add(1, `${input.buildFailures!.length} build failure${input.buildFailures!.length === 1 ? "" : "s"} on the way`);
  const unhealthy = (input.deployments ?? []).some((item) => item.verification && !item.verification.passed);
  if (unhealthy) add(4, "a deployed environment failed its health check");
  if (input.environment && production.test(input.environment)) add(2, `deploys to ${input.environment}`);

  const level: RiskLevel = score >= 5 ? "high" : score >= 2 ? "medium" : "low";
  const agentRisks = (input.remainingRisks ?? []).filter(Boolean);
  if (agentRisks.length > 0) reasons.push(`the agent also lists: ${agentRisks.slice(0, 3).join("; ")}`);
  return { level, reasons: reasons.length ? reasons : ["nothing unusual in the change"], rollback: rollbackAdvice(input, level, unhealthy) };
}

function rollbackAdvice(input: RiskInput, level: RiskLevel, unhealthy: boolean) {
  const migrates = input.files.some((file) => sensitive[0].pattern.test(file) || sensitive[1].pattern.test(file));
  if (unhealthy) {
    return `Roll back now: re-deploy the last good build of the same Jenkins job and confirm the health checks pass.${migrates ? " This change includes a database migration, so check that it can be reversed before you roll the code back." : ""}`;
  }
  if (level === "high") return `Deploy only with someone watching the health checks, and keep the previous build ready to re-deploy.${migrates ? " Write down how to reverse the migration first." : ""}`;
  if (level === "medium") return "Watch the health checks after the deploy. If they fail, re-deploy the previous build.";
  return "No special rollback plan needed. The previous build can be re-deployed if something looks wrong.";
}
