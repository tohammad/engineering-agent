import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { interpolate } from "../../platform/config/env.js";
import { ApplicationAws, AwsEnvironmentName, AwsEnvironmentSettings } from "../../types.js";

export const awsEnvironments: AwsEnvironmentName[] = ["dev", "uat", "prod"];

const environmentLabels: Record<AwsEnvironmentName, string> = { dev: "Dev", uat: "UAT", prod: "Prod" };

/** Cognito events that change a user's attributes or the app client, looked up in CloudTrail when aws.yaml names none. */
export const defaultCloudTrailEvents = ["UpdateUserAttributes", "DeleteUserAttributes", "AdminUpdateUserAttributes", "AdminDeleteUserAttributes", "UpdateUserPoolClient", "UpdateUserPool"];

const defaultTriggers = ["cognito", "user pool", "app client", "oauth scope", "signin.user.admin"];

/** CloudTrail's event history only goes back 90 days. */
const maxDays = 90;

/** Reads applications/<id>/aws.yaml. Missing file means this application has no AWS inspection. */
export function readApplicationAws(dir: string | undefined, env: NodeJS.ProcessEnv = process.env): ApplicationAws | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "aws.yaml");
  if (!fs.existsSync(file)) return undefined;
  const raw = interpolate(yaml.parse(fs.readFileSync(file, "utf8")) ?? {}, env) as RawAws;
  return normalizeAws(raw, file);
}

export function normalizeAws(raw: RawAws, source = "aws.yaml"): ApplicationAws {
  const region = clean(raw.region);
  const environments: ApplicationAws["environments"] = {};
  for (const name of awsEnvironments) {
    const item = raw.environments?.[name];
    if (item) environments[name] = normalizeEnvironment(item, name, region, `${source} environments.${name}`);
  }
  const unknown = Object.keys(raw.environments ?? {}).filter((name) => !(awsEnvironments as string[]).includes(name));
  if (unknown.length) throw new Error(`${source} has an unknown environment "${unknown[0]}". Use dev, uat or prod.`);

  // Long-lived keys: one leaked key must not open every environment, so no two environments may share one.
  const owners = new Map<string, AwsEnvironmentName>();
  for (const name of awsEnvironments) {
    const settings = environments[name];
    if (!settings) continue;
    for (const variable of [settings.accessKeyEnv, settings.secretKeyEnv]) {
      const other = owners.get(variable);
      if (other) throw new Error(`${source}: ${name} and ${other} both use ${variable}. Give each environment its own read-only key.`);
      owners.set(variable, name);
    }
  }

  const pipelineEnvironments = (raw.pipeline_environments ?? ["dev", "uat"]).map((name) => clean(name).toLowerCase());
  for (const name of pipelineEnvironments) {
    if (!(awsEnvironments as string[]).includes(name)) throw new Error(`${source} pipeline_environments has "${name}". Use dev, uat or prod.`);
  }

  const days = Number(raw.cloudtrail?.days ?? 30);
  if (!Number.isInteger(days) || days < 1 || days > maxDays) throw new Error(`${source} cloudtrail.days must be a whole number from 1 to ${maxDays}.`);
  const events = [...new Set((raw.cloudtrail?.events ?? defaultCloudTrailEvents).map(clean).filter(Boolean))];
  for (const event of events) {
    if (!/^[A-Za-z]{3,64}$/.test(event)) throw new Error(`${source} cloudtrail.events has an invalid event name "${event}".`);
  }

  const triggers = [...new Set((raw.triggers ?? defaultTriggers).map((word) => clean(word).toLowerCase()).filter(Boolean))];

  return {
    environments,
    triggers,
    pipelineEnvironments: [...new Set(pipelineEnvironments)].filter((name) => environments[name as AwsEnvironmentName]) as AwsEnvironmentName[],
    cloudtrail: { days, events },
  };
}

function normalizeEnvironment(raw: RawEnvironment, name: AwsEnvironmentName, fallbackRegion: string, source: string): AwsEnvironmentSettings {
  const region = clean(raw.region) || fallbackRegion;
  if (!/^[a-z]{2}(-[a-z]+)+-\d$/.test(region)) throw new Error(`${source} needs a region, such as eu-west-1 (or region at the top of aws.yaml).`);
  // Each environment names its own variables: there is no fallback to AWS_ACCESS_KEY_ID, so prod is never read by accident.
  const accessKeyEnv = clean(raw.access_key_env);
  const secretKeyEnv = clean(raw.secret_key_env);
  if (!accessKeyEnv || !secretKeyEnv) throw new Error(`${source} needs access_key_env and secret_key_env: the names of variables holding this environment's own read-only key.`);
  for (const variable of [accessKeyEnv, secretKeyEnv, clean(raw.session_token_env)].filter(Boolean)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(variable)) throw new Error(`${source} has "${variable}" where a variable name belongs. Put the name of the variable in aws.yaml, never the key itself.`);
  }
  const cognitoUserPools = [...new Set((raw.cognito?.user_pools ?? []).map(clean).filter(Boolean))];
  for (const pool of cognitoUserPools) {
    if (!/^[a-z]{2}(-[a-z]+)+-\d_[A-Za-z0-9]+$/.test(pool)) throw new Error(`${source} has an invalid Cognito user pool id "${pool}".`);
    if (!pool.startsWith(`${region}_`)) throw new Error(`${source}: the user pool ${pool} is not in ${region}.`);
  }
  const sessionTokenEnv = clean(raw.session_token_env);
  return {
    label: clean(raw.label).slice(0, 40) || environmentLabels[name],
    region,
    accessKeyEnv,
    secretKeyEnv,
    ...(sessionTokenEnv ? { sessionTokenEnv } : {}),
    cognitoUserPools,
  };
}

const clean = (value: unknown) => String(value ?? "").trim();

interface RawEnvironment {
  label?: string;
  region?: string;
  access_key_env?: string;
  secret_key_env?: string;
  session_token_env?: string;
  cognito?: { user_pools?: string[] };
}

export interface RawAws {
  region?: string;
  triggers?: string[];
  pipeline_environments?: string[];
  cloudtrail?: { days?: number; events?: string[] };
  environments?: Partial<Record<string, RawEnvironment>>;
}
