import { ApplicationLogs, LogEnvironmentName } from "../../types.js";
import { resolveServices, LogHit, LogSearch, LogSearchResult } from "./cloudwatch.js";
import { assertCodes, describeLine, matchesCodes } from "./group.js";
import { classifyLog, LogView, matchesView, securityQueryTerms } from "./signals.js";
import { environmentHasSources } from "./settings.js";

const pageLimit = 100;
const maxPages = 2;
const maxEvents = 200;
const maxMessage = 4000;

export interface DatadogEvent {
  attributes?: {
    timestamp?: string | number;
    message?: string;
    status?: string;
    service?: string;
    host?: string;
    tags?: string[];
    attributes?: Record<string, unknown>;
  };
}

export interface DatadogPage {
  data?: DatadogEvent[];
  meta?: { page?: { after?: string } };
}

/** The one Datadog call the search needs. Tests pass a fake. */
export interface DatadogApi {
  search(body: { filter: { query: string; from: string; to: string }; sort: string; page: { limit: number; cursor?: string } }): Promise<DatadogPage>;
}

const quote = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** The Datadog query for a view. Errors and warnings use the log status; the others are text searches. */
export function datadogViewQuery(view: LogView, securityTerms: string[] = []): string {
  if (view === "error") return "status:(error OR critical OR alert OR emergency)";
  if (view === "warn") return "status:(warn OR warning)";
  if (view === "memory") return '("out of memory" OR OOMKilled OR "heap out of memory" OR "cannot allocate memory")';
  if (view === "gateway_timeout") return '("gateway timeout" OR "upstream timed out" OR 504)';
  if (view === "security") return `(${securityQueryTerms(securityTerms).map((term) => quote(term)).join(" OR ")})`;
  return "";
}

function serviceClause(matches: string[]): string {
  if (matches.length === 0) return "";
  if (matches.length === 1) return `service:${quote(matches[0])}`;
  return `(${matches.map((match) => `service:${quote(match)}`).join(" OR ")})`;
}

function codeClause(codes: string[]): string {
  if (codes.length === 0) return "";
  if (codes.length === 1) return quote(codes[0]);
  return `(${codes.map((code) => quote(code)).join(" OR ")})`;
}

/** The full query: the environment's own filter, the services, the view, the words the person typed, and the error codes. */
export function datadogQuery(logs: ApplicationLogs, search: LogSearch): string {
  const environment = logs.environments[search.environment];
  const services = resolveServices(logs, search.services);
  const parts = [
    environment.query ? `(${environment.query})` : "",
    serviceClause(services.map((item) => item.match)),
    datadogViewQuery(search.view, logs.securityTerms),
    search.text.trim() ? quote(search.text.trim()) : "",
    codeClause(assertCodes(search.codes)),
  ];
  return parts.filter(Boolean).join(" ") || "*";
}

export async function searchDatadog(logs: ApplicationLogs, search: LogSearch, api: DatadogApi, now = Date.now()): Promise<LogSearchResult> {
  if (logs.provider !== "datadog") throw new Error("This application's logs.yaml does not use Datadog.");
  if (!environmentHasSources(logs.environments[search.environment], logs.provider)) {
    throw new Error(`No Datadog query is set for ${search.environment}. Add a query, such as "env:${search.environment}", under environments.${search.environment} in the application's logs.yaml.`);
  }
  const codes = assertCodes(search.codes);
  const query = datadogQuery(logs, search);
  const from = new Date(now - search.minutes * 60_000).toISOString();
  const to = new Date(now).toISOString();

  const hits: LogHit[] = [];
  const seen = new Set<string>();
  let truncated = false;
  let cursor: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const result = await api.search({ filter: { query, from, to }, sort: "-timestamp", page: { limit: pageLimit, ...(cursor ? { cursor } : {}) } });
    for (const event of result.data ?? []) {
      const attributes = event.attributes ?? {};
      const message = String(attributes.message ?? "").slice(0, maxMessage);
      if (!message) continue;
      // The views that are text searches in the query are checked again here, so a loose match is not shown.
      if ((search.view === "memory" || search.view === "gateway_timeout" || search.view === "security") && !matchesView(message, search.view, logs.securityTerms)) continue;
      if (!matchesCodes(message, codes)) continue;
      const classified = classifyLog(message, logs.securityTerms);
      const status = String(attributes.status ?? "").toLowerCase();
      const level = /^(error|critical|alert|emergency)$/.test(status) ? "error" : /^warn/.test(status) ? "warn" : classified.level;
      const serviceName = String(attributes.service ?? "");
      const named = logs.services.find((item) => item.match.toLowerCase() === serviceName.toLowerCase());
      const described = describeLine(message);
      hits.push({
        timestamp: new Date(attributes.timestamp ?? now).toISOString(),
        group: serviceName,
        stream: String(attributes.host ?? ""),
        message,
        level,
        signals: classified.signals,
        service: named?.label ?? serviceName,
        serviceId: named?.id ?? "",
        codes: described.codes,
        signature: described.signature,
      });
      const key = `${hits.at(-1)!.timestamp}|${serviceName}|${message.slice(0, 80)}`;
      if (seen.has(key)) hits.pop();
      else seen.add(key);
      if (hits.length >= maxEvents) {
        truncated = true;
        break;
      }
    }
    cursor = result.meta?.page?.after;
    if (!cursor || hits.length >= maxEvents) {
      truncated = truncated || Boolean(cursor);
      break;
    }
    if (page === maxPages - 1) truncated = true;
  }
  hits.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
  return { provider: "datadog", environment: search.environment, view: search.view, minutes: search.minutes, groups: [...new Set(hits.map((hit) => hit.group).filter(Boolean))], events: hits, truncated };
}

/** The logs settings with the keys of one environment, when it names its own. */
export function withEnvironmentKeys(logs: ApplicationLogs, environment: LogEnvironmentName): ApplicationLogs {
  const own = logs.environments[environment];
  return { ...logs, apiKeyEnv: own?.apiKeyEnv ?? logs.apiKeyEnv, appKeyEnv: own?.appKeyEnv ?? logs.appKeyEnv };
}

/** Datadog's log search over HTTPS. The keys come from the environment variables the logs.yaml names. */
export function datadogApi(logs: ApplicationLogs, env: NodeJS.ProcessEnv = process.env, fetcher: typeof fetch = fetch): DatadogApi {
  const apiKey = env[logs.apiKeyEnv ?? "DD_API_KEY"]?.trim();
  const appKey = env[logs.appKeyEnv ?? "DD_APP_KEY"]?.trim();
  if (!apiKey || !appKey) throw new Error(`Set ${logs.apiKeyEnv ?? "DD_API_KEY"} and ${logs.appKeyEnv ?? "DD_APP_KEY"} in backend/.env, then restart the listener.`);
  const site = (logs.site || "datadoghq.com").trim();
  if (!/^[a-z0-9]+([.-][a-z0-9]+)*\.[a-z]{2,}$/i.test(site)) throw new Error(`The Datadog site "${site}" is not valid. Use a site such as datadoghq.com or datadoghq.eu.`);
  return {
    async search(body) {
      let response: Response;
      try {
        response = await fetcher(`https://api.${site}/api/v2/logs/events/search`, {
          method: "POST",
          headers: { "DD-API-KEY": apiKey, "DD-APPLICATION-KEY": appKey, "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify(body),
        });
      } catch (error) {
        // fetch only says "fetch failed"; the reason (DNS, timeout, reset) is in its cause.
        const cause = (error as { cause?: { code?: string; message?: string } }).cause;
        const reason = cause?.code ?? cause?.message ?? (error as Error).message;
        throw new Error(`Could not reach Datadog at api.${site} (${reason}). Check the network and try again.`);
      }
      if (!response.ok) {
        const detail = (await response.text()).slice(0, 300);
        if (response.status === 401 || response.status === 403) {
          throw new Error(`Datadog did not accept the keys (HTTP ${response.status}) for ${site}. The application key needs the logs_read_data permission, and the site in logs.yaml must be the one your Datadog account uses. ${detail}`.trim());
        }
        if (response.status === 429) throw new Error("Datadog is rate limiting the search. Wait a minute and try again.");
        throw new Error(`Datadog search failed (HTTP ${response.status}). ${detail}`.trim());
      }
      return (await response.json()) as DatadogPage;
    },
  };
}
