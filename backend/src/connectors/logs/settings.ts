import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { interpolate } from "../../platform/config/env.js";
import { ApplicationLogs, LogEnvironmentName, LogEnvironmentSettings, LogProviderId, LogService } from "../../types.js";

/** The environments an application gets when its logs.yaml names none. */
export const defaultLogEnvironments: LogEnvironmentName[] = ["dev", "uat", "prod"];

/** Friendly names for the common ids. An id not listed here is title-cased, except known acronyms. */
const knownEnvironmentLabels: Record<string, string> = {
  dev: "Dev",
  uat: "UAT",
  prod: "Prod",
  qa: "QA",
  sandbox: "Sandbox",
  stage: "Stage",
  staging: "Staging",
  integration: "Integration",
};

/** The slot name shown for an environment: its own label, else a known label, else the id title-cased. */
export function environmentLabel(id: LogEnvironmentName, settings?: LogEnvironmentSettings): string {
  if (settings?.label) return settings.label;
  if (knownEnvironmentLabels[id]) return knownEnvironmentLabels[id];
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/** A safe environment id: a short slug of letters, numbers and dashes. */
function assertEnvironmentId(id: string, source: string): string {
  const clean = id.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,30}$/.test(clean)) throw new Error(`${source} has an invalid environment id "${id}". Use letters, numbers and dashes.`);
  return clean;
}

/** Reads applications/<id>/logs.yaml. Missing file means this application has no log search. */
export function readApplicationLogs(dir: string | undefined, env: NodeJS.ProcessEnv = process.env): ApplicationLogs | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "logs.yaml");
  if (!fs.existsSync(file)) return undefined;
  const raw = interpolate(yaml.parse(fs.readFileSync(file, "utf8")) ?? {}, env) as RawLogs;
  return normalizeLogs(raw, file);
}

export function normalizeLogs(raw: RawLogs, source = "logs.yaml"): ApplicationLogs {
  const provider = String(raw.provider ?? "cloudwatch").trim().toLowerCase();
  if (provider !== "cloudwatch" && provider !== "datadog") {
    throw new Error(`${source} has provider "${raw.provider ?? ""}". Use cloudwatch or datadog.`);
  }
  const rawEnvironments = raw.environments ?? {};
  const names = Object.keys(rawEnvironments).length ? Object.keys(rawEnvironments) : defaultLogEnvironments;
  const environments = {} as ApplicationLogs["environments"];
  const environmentIds: LogEnvironmentName[] = [];
  for (const rawName of names) {
    const name = assertEnvironmentId(rawName, `${source} environments`);
    if (environments[name]) throw new Error(`${source} lists the environment "${name}" more than once.`);
    environments[name] = normalizeEnvironment(rawEnvironments[rawName], `${source} environments.${name}`);
    environmentIds.push(name);
  }
  const securityTerms = [...new Set((raw.security_terms ?? []).map((term) => String(term).trim()).filter(Boolean))].slice(0, 64);
  return {
    provider: provider as LogProviderId,
    region: String(raw.region ?? "").trim(),
    accessKeyEnv: String(raw.access_key_env ?? "AWS_ACCESS_KEY_ID").trim() || "AWS_ACCESS_KEY_ID",
    secretKeyEnv: String(raw.secret_key_env ?? "AWS_SECRET_ACCESS_KEY").trim() || "AWS_SECRET_ACCESS_KEY",
    sessionTokenEnv: String(raw.session_token_env ?? "").trim() || undefined,
    ...(provider === "datadog"
      ? {
          site: String(raw.site ?? "datadoghq.com").trim() || "datadoghq.com",
          apiKeyEnv: String(raw.api_key_env ?? "DD_API_KEY").trim() || "DD_API_KEY",
          appKeyEnv: String(raw.app_key_env ?? "DD_APP_KEY").trim() || "DD_APP_KEY",
        }
      : {}),
    environments,
    environmentIds,
    securityTerms,
    services: normalizeServices(raw.services, source),
  };
}

export function environmentHasSources(settings: LogEnvironmentSettings | undefined, provider: LogProviderId = "cloudwatch") {
  if (!settings) return false;
  return provider === "datadog" ? Boolean(settings.query) : Boolean(settings.prefix) || settings.logGroups.length > 0;
}

function normalizeEnvironment(raw: RawEnvironment | undefined, source: string): LogEnvironmentSettings {
  const prefix = String(raw?.prefix ?? "").trim().replace(/\/+$/, "");
  const logGroups = [...new Set((raw?.log_groups ?? []).map((group) => String(group).trim()).filter(Boolean))];
  for (const group of logGroups) {
    if (group.includes("..") || /[\n\r]/.test(group)) throw new Error(`${source} has an invalid log group "${group}".`);
  }
  if (prefix.includes("..")) throw new Error(`${source} has an invalid prefix.`);
  const query = String(raw?.query ?? "").trim();
  if (/[\n\r]/.test(query)) throw new Error(`${source} has a query with a line break.`);
  const label = String(raw?.label ?? "").trim().slice(0, 40);
  const apiKeyEnv = String(raw?.api_key_env ?? "").trim();
  const appKeyEnv = String(raw?.app_key_env ?? "").trim();
  return { prefix: prefix || undefined, logGroups, ...(query ? { query } : {}), ...(label ? { label } : {}), ...(apiKeyEnv ? { apiKeyEnv } : {}), ...(appKeyEnv ? { appKeyEnv } : {}) };
}

function normalizeServices(raw: RawService[] | undefined, source: string): LogService[] {
  const services: LogService[] = [];
  const seen = new Set<string>();
  for (const item of raw ?? []) {
    const id = String(item?.id ?? "").trim().toLowerCase();
    const match = String(item?.match ?? "").trim();
    const label = String(item?.label ?? id).trim();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error(`${source} has an invalid service id "${item?.id ?? ""}".`);
    if (!match || /[\n\r"]/.test(match)) throw new Error(`${source} service "${id}" needs a match without quotes or line breaks.`);
    if (seen.has(id)) throw new Error(`${source} lists the service "${id}" more than once.`);
    seen.add(id);
    services.push({ id, label: label || id, match });
  }
  return services;
}

interface RawService {
  id?: string;
  label?: string;
  match?: string;
}

interface RawEnvironment {
  label?: string;
  query?: string;
  prefix?: string;
  log_groups?: string[];
  api_key_env?: string;
  app_key_env?: string;
}

interface RawLogs {
  provider?: string;
  region?: string;
  access_key_env?: string;
  secret_key_env?: string;
  session_token_env?: string;
  site?: string;
  api_key_env?: string;
  app_key_env?: string;
  environments?: Record<string, RawEnvironment | undefined>;
  security_terms?: string[];
  services?: RawService[];
}
