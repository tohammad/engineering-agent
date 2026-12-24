import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { jobsFor, jobParameters } from "../../pipeline/delivery/deploy.js";
import { createJenkins, jenkinsCredentialHint, jenkinsCredentials } from "../../connectors/jenkins/client.js";

/**
 * npm run jenkins -- check [--app=<id>] [--env=<id>]
 * Signs in to Jenkins and reads every deploy job, without starting a build. Run it before the first deploy.
 */
async function main() {
  loadEnv();
  const config = loadConfig();
  const args = process.argv.slice(2);
  if (args[0] && args[0] !== "check") throw new Error("Usage: npm run jenkins -- check [--app=<id>] [--env=<id>]");
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const apps = config.applications.filter((app) => app.enabled && (!value("app") || app.id === value("app")));
  if (apps.length === 0) throw new Error("No enabled application matches.");

  let problems = 0;
  for (const app of apps) {
    const settings = app.delivery.deploy.jenkins;
    console.log(`\n${app.name} (${app.id})`);
    if (!settings) {
      console.log("  No delivery.deploy.jenkins in application.yaml. Nothing to check.");
      continue;
    }
    if (!jenkinsCredentials(settings)) {
      console.log(`  ${jenkinsCredentialHint(settings)}`);
      problems += 1;
      continue;
    }
    const jenkins = createJenkins(settings);
    try {
      console.log(`  ${settings.baseUrl}: signed in as ${await jenkins.whoAmI()}`);
    } catch (error) {
      console.log(`  ${error instanceof Error ? error.message : error}`);
      problems += 1;
      continue;
    }
    for (const environment of app.delivery.deploy.environments.filter((item) => !value("env") || item.id === value("env"))) {
      console.log(`  ${environment.label} (${environment.id})${environment.requireApproval ? ", always asks for approval" : ""}`);
      for (const job of jobsFor(environment, app.repositories.map((repo) => repo.name))) {
        try {
          const info = await jenkins.describeJob(job.job);
          const names = info.parameters.map((parameter) => parameter.name);
          const wanted = Object.keys(jobParameters(job, { branch: "<branch>", key: "<key>", environment: environment.id }));
          const missing = wanted.filter((name) => !names.includes(name));
          console.log(`    ${info.name}${info.buildable ? "" : " (DISABLED)"}: parameters ${names.join(", ") || "(none)"}`);
          const branch = info.parameters.find((parameter) => parameter.name === job.branchParam);
          if (branch) console.log(`      ${job.branchParam}: ${branch.type}${branch.defaultValue ? `, default ${branch.defaultValue}` : ""}${branch.choices?.length ? `, choices ${branch.choices.join("|")}` : ""}`);
          if (missing.length) {
            console.log(`      PROBLEM: the job has no parameter ${missing.join(", ")}. Fix branch_param or params in application.yaml.`);
            problems += 1;
          }
          if (!info.buildable) problems += 1;
        } catch (error) {
          console.log(`    ${job.job}\n      PROBLEM: ${error instanceof Error ? error.message : error}`);
          problems += 1;
        }
      }
    }
  }
  console.log(problems ? `\n${problems} problem${problems === 1 ? "" : "s"} found.` : "\nJenkins is ready.");
  process.exit(problems ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
