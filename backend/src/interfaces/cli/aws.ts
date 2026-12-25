import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { redactSecrets } from "../../platform/security/secrets.js";
import { securityFor } from "../../platform/security/settings.js";
import { awsEnvironments, awsReadOnlyPolicy, credentialHint, formatAwsInspection, inspectAwsEnvironment } from "../../connectors/aws/index.js";
import { AwsEnvironmentName } from "../../types.js";

const usage = "Usage: npm run aws -- inspect|policy --app=<id> [--env=dev|uat|prod]";

/**
 * npm run aws -- inspect --app=<id> [--env=<env>]   Reads the application's Cognito pools and CloudTrail events, read-only, and prints the masked report.
 * npm run aws -- policy --app=<id> [--env=<env>]    Prints the least-privilege IAM policy each environment's read-only key needs.
 */
async function main() {
  loadEnv();
  const config = loadConfig();
  const args = process.argv.slice(2);
  const command = args[0] ?? "inspect";
  if (command !== "inspect" && command !== "policy") throw new Error(usage);
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  // A named application is read even when it is switched off for runs; without --app, every enabled one.
  const apps = config.applications.filter((app) => app.aws && (value("app") ? app.id === value("app") : app.enabled));
  if (apps.length === 0) throw new Error(`No enabled application with an aws.yaml matches. ${usage}`);
  const wanted = value("env");
  if (wanted && !(awsEnvironments as string[]).includes(wanted)) throw new Error(usage);

  let problems = 0;
  for (const app of apps) {
    const aws = app.aws!;
    const names = awsEnvironments.filter((name) => aws.environments[name] && (!wanted || name === wanted)) as AwsEnvironmentName[];
    console.log(`\n${app.name} (${app.id})`);
    for (const name of names) {
      if (command === "policy") {
        console.log(`\n${aws.environments[name]!.label}: ${credentialHint(aws.environments[name]!)}\n${JSON.stringify(awsReadOnlyPolicy(aws, name), null, 2)}`);
        continue;
      }
      try {
        const report = await inspectAwsEnvironment(aws, name, { audit: (line) => console.error(`  ${line}`) });
        console.log(`\n${redactSecrets(formatAwsInspection(report), securityFor([app], app.id).extraPatterns).text}`);
        problems += report.problems.length;
      } catch (error) {
        console.log(`\n${name}: ${error instanceof Error ? error.message : error}`);
        problems += 1;
      }
    }
  }
  process.exit(problems ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
