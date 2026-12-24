import { AgentConfig, applicationById } from "../../platform/config/index.js";
import { ApplicationLogs } from "../../types.js";
import { cloudWatchApi, searchCloudWatch, LogSearch, LogSearchResult } from "./cloudwatch.js";
import { datadogApi, searchDatadog, withEnvironmentKeys } from "./datadog.js";
import { isInsightsQuery } from "./insights.js";
import { environmentHasSources, logEnvironmentLabels, logEnvironments } from "./settings.js";

export interface LogCatalogEntry {
  provider: "cloudwatch" | "datadog" | "none";
  /** Whether this application's provider has what it needs to search. */
  ready: boolean;
  region: string;
  credentialHint: string;
  environments: Array<{ id: "dev" | "uat" | "prod"; label: string; groups: string[]; prefix: string; query: string; ready: boolean }>;
  services: Array<{ id: string; label: string }>;
}

export function logsCatalog(config: AgentConfig): Record<string, LogCatalogEntry> {
  return Object.fromEntries(
    config.applications.filter((app) => app.enabled).map((app) => {
      const logs = app.logs;
      if (!logs) {
        return [app.id, { provider: "none" as const, ready: false, region: "", credentialHint: "Add logs.yaml in this application's folder. Start from examples/logs.yaml.", environments: [], services: [] }];
      }
      const ready = logEnvironments.some((name) => environmentHasSources(logs.environments[name], logs.provider));
      return [
        app.id,
        {
          provider: logs.provider,
          ready,
          region: logs.region,
          credentialHint:
            logs.provider === "datadog"
              ? `Uses ${logs.apiKeyEnv} and ${logs.appKeyEnv} on ${logs.site}.${ownKeys(logs)}`
              : `Uses ${logs.accessKeyEnv} and ${logs.secretKeyEnv}${logs.region ? ` in ${logs.region}` : ". Set AWS_REGION or region in logs.yaml"}.`,
          environments: logEnvironments.map((name) => ({
            id: name,
            label: logs.environments[name].label ?? logEnvironmentLabels[name],
            groups: logs.environments[name].logGroups,
            prefix: logs.environments[name].prefix ?? "",
            ready: environmentHasSources(logs.environments[name], logs.provider),
            query: logs.environments[name].query ?? "",
          })),
          services: logs.services.map((service) => ({ id: service.id, label: service.label })),
        },
      ];
    })
  );
}

/** Names the environments that use their own Datadog keys, such as " Prod uses DD_PROD_API_KEY and DD_PROD_APP_KEY." */
function ownKeys(logs: ApplicationLogs) {
  return logEnvironments
    .filter((name) => logs.environments[name].apiKeyEnv || logs.environments[name].appKeyEnv)
    .map((name) => {
      const keys = withEnvironmentKeys(logs, name);
      return ` ${logs.environments[name].label ?? logEnvironmentLabels[name]} uses ${keys.apiKeyEnv} and ${keys.appKeyEnv}.`;
    })
    .join("");
}

export async function investigateLogs(config: AgentConfig, applicationId: string, search: LogSearch, env: NodeJS.ProcessEnv = process.env): Promise<LogSearchResult> {
  const app = applicationById(config.applications, applicationId);
  if (!app.logs) throw new Error(`${app.name} has no logs.yaml. Add one in its folder, then restart the listener.`);
  if (app.logs.provider === "datadog" && isInsightsQuery(search.text)) {
    throw new Error("That is a CloudWatch Logs Insights query. This application reads Datadog, so search with words, a service, or a code.");
  }
  if (app.logs.provider === "datadog") return searchDatadog(app.logs, search, datadogApi(withEnvironmentKeys(app.logs, search.environment), env));
  return searchCloudWatch(app.logs, search, await cloudWatchApi(app.logs, env));
}
