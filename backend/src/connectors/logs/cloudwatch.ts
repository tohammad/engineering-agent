import { ApplicationLogs, LogEnvironmentName, LogService } from "../../types.js";
import { assertCodes, describeLine, matchesCodes } from "./group.js";
import { insightTimestamp, InsightsQuery, logGroupName, parseInsightsQuery } from "./insights.js";
import { cloudWatchFilterPattern, classifyLog, insightsSearchQuery, LogLevel, LogSignal, LogView, matchesView } from "./signals.js";
import { environmentHasSources } from "./settings.js";

export const lookbackMinutes = [5, 15, 60, 360, 1440] as const;
export type LookbackMinutes = (typeof lookbackMinutes)[number];

export interface LogHit {
  timestamp: string;
  group: string;
  stream: string;
  message: string;
  level: LogLevel;
  signals: LogSignal[];
  /** Label of the service this line belongs to, when one is known. */
  service: string;
  /** Id from logs.yaml, when the line was matched to a configured service. */
  serviceId: string;
  /** Codes pulled from the line, such as 504 or NullPointerException. */
  codes: string[];
  /** Same failure, with ids and counts removed, so the console can group the lines. */
  signature: string;
  /** Pod name when the line, or an Insights field, names one. */
  pod?: string;
  /** Extra columns an Insights query asked for, such as a pod name. */
  fields?: Array<{ name: string; value: string }>;
}

export interface LogSearch {
  environment: LogEnvironmentName;
  view: LogView;
  /** Extra text that must appear in the line. */
  text: string;
  minutes: LookbackMinutes;
  /** Subset of the environment's groups. Empty searches every configured group. */
  groups: string[];
  /** Service ids from logs.yaml. Empty searches every service. A line is kept when it matches any of them. */
  services: string[];
  /** Error codes. Empty skips the filter. A line is kept when it contains any of them. */
  codes: string[];
}

export interface LogSearchResult {
  provider: "cloudwatch" | "datadog";
  environment: LogEnvironmentName;
  view: LogView;
  minutes: number;
  groups: string[];
  events: LogHit[];
  truncated: boolean;
  /** What an Insights query ran, so the console can say which group and window. */
  summary?: string;
}

export interface CloudWatchPage {
  events: Array<{ timestamp?: number; message?: string; logStreamName?: string }>;
  nextToken?: string;
}

export interface InsightField {
  field: string;
  value: string;
}

export interface InsightResultPage {
  rows: InsightField[][];
  status: string;
}

export interface InsightRequest {
  logGroupNames?: string[];
  logGroupIdentifiers?: string[];
  startTime: number;
  endTime: number;
  queryString: string;
  limit: number;
}

/** The CloudWatch calls the search needs. Tests pass a fake. */
export interface CloudWatchApi {
  listGroups(prefix: string): Promise<string[]>;
  filter(group: string, startTime: number, pattern: string | undefined, limit: number, nextToken?: string): Promise<CloudWatchPage>;
  startQuery?(request: InsightRequest): Promise<{ queryId: string }>;
  queryResults?(queryId: string): Promise<InsightResultPage>;
  stopQuery?(queryId: string): Promise<void>;
}

const maxGroups = 20;
const pageLimit = 100;
const maxPages = 2;
const maxEvents = 200;
const maxMessage = 4000;

export function assertLookback(value: number): LookbackMinutes {
  if ((lookbackMinutes as readonly number[]).includes(value)) return value as LookbackMinutes;
  throw new Error(`Look back ${value} minutes is not supported. Use ${lookbackMinutes.join(", ")}.`);
}

export function resolveServices(logs: ApplicationLogs, ids: string[]): LogService[] {
  const unique = [...new Set(ids.map((id) => id.trim().toLowerCase()).filter(Boolean))];
  if (unique.length > 12) throw new Error("Search up to 12 services at once.");
  return unique.map((id) => {
    const service = logs.services.find((item) => item.id === id);
    if (!service) {
      const known = logs.services.map((item) => item.id).join(", ") || "(none configured)";
      throw new Error(`Unknown service "${id}". Known: ${known}.`);
    }
    return service;
  });
}

/** The longest configured match present in the line or its stream. `only` limits the candidates to the services being searched. */
function serviceInLine(logs: ApplicationLogs, message: string, stream: string, only: LogService[]) {
  const pool = only.length ? only : logs.services;
  const haystack = `${stream}\n${message}`.toLowerCase();
  return pool.filter((item) => haystack.includes(item.match.toLowerCase())).sort((left, right) => right.match.length - left.match.length)[0];
}

function lineHaystack(message: string, stream: string, pod: string, fields: Array<{ name: string; value: string }> = []) {
  return `${stream}\n${pod}\n${message}\n${fields.map((field) => field.value).join("\n")}`;
}

export function assertEnvironment(value: string): LogEnvironmentName {
  const clean = value.trim().toLowerCase();
  // The set of environments is per-application (logs.yaml), so this only checks the id is a safe slug;
  // investigateLogs resolves an unknown or empty id to the application's first searchable environment.
  if (clean === "" || /^[a-z0-9][a-z0-9-]{0,30}$/.test(clean)) return clean;
  throw new Error(`Invalid environment "${value}". Use letters, numbers and dashes.`);
}

export async function searchCloudWatch(logs: ApplicationLogs, search: LogSearch, api: CloudWatchApi, now = Date.now()): Promise<LogSearchResult> {
  if (logs.provider !== "cloudwatch") {
    throw new Error("Datadog log search is not connected yet. This application can use CloudWatch.");
  }
  if (!logs.region) throw new Error("Set AWS_REGION, or region in the application's logs.yaml.");
  const insights = parseInsightsQuery(search.text);
  if (insights) return searchInsights(logs, search, insights, api, now);
  const environment = logs.environments[search.environment];
  if (!environmentHasSources(environment)) {
    throw new Error(`No log groups are configured for ${search.environment}. Add log_groups or a prefix under environments.${search.environment} in the application's logs.yaml.`);
  }
  const discovered = environment.prefix ? await api.listGroups(environment.prefix) : [];
  const available = [...new Set([...environment.logGroups, ...discovered])].slice(0, maxGroups);
  const wanted = search.groups.length ? available.filter((group) => search.groups.includes(group)) : available;
  if (search.groups.length && wanted.length === 0) {
    throw new Error("None of the selected log groups belong to this environment.");
  }
  const services = resolveServices(logs, search.services);
  const codes = assertCodes(search.codes);
  // FilterLogEvents reads the oldest events and a term search misses level=error. Insights returns the newest matches.
  if (wanted.length > 0 && api.startQuery && api.queryResults) return searchRecent(logs, search, wanted, services, codes, api, now);
  const pattern = [cloudWatchFilterPattern(search.view, services.map((item) => item.match), codes), phraseTerm(search.text)].filter(Boolean).join(" ") || undefined;
  const startTime = now - search.minutes * 60_000;
  const hits: LogHit[] = [];
  let truncated = available.length > wanted.length || discovered.length >= maxGroups;
  for (const group of wanted) {
    if (hits.length >= maxEvents) {
      truncated = true;
      break;
    }
    let token: string | undefined;
    for (let page = 0; page < maxPages && hits.length < maxEvents; page += 1) {
      const result = await api.filter(group, startTime, pattern, pageLimit, token);
      for (const event of result.events) {
        const message = (event.message ?? "").slice(0, maxMessage);
        if (!message || !matchesView(message, search.view, logs.securityTerms)) continue;
        if (search.text && !message.toLowerCase().includes(search.text.toLowerCase())) continue;
        if (!matchesCodes(message, codes)) continue;
        const stream = event.logStreamName ?? "";
        const pod = podFromMessage(message);
        if (services.length && !services.some((item) => lineHaystack(message, stream, pod).toLowerCase().includes(item.match.toLowerCase()))) continue;
        const named = serviceInLine(logs, message, `${stream}\n${pod}`, services);
        const classified = classifyLog(message, logs.securityTerms);
        const described = describeLine(message);
        hits.push({
          timestamp: new Date(event.timestamp ?? now).toISOString(),
          group,
          stream,
          message,
          level: classified.level,
          signals: classified.signals,
          service: named?.label ?? "",
          serviceId: named?.id ?? "",
          codes: described.codes,
          signature: described.signature,
          ...(pod ? { pod } : {}),
        });
        if (hits.length >= maxEvents) {
          truncated = true;
          break;
        }
      }
      token = result.nextToken;
      if (!token) break;
    }
  }
  hits.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
  return { provider: "cloudwatch", environment: search.environment, view: search.view, minutes: search.minutes, groups: wanted, events: hits, truncated };
}

/** Newest matching lines. One Insights query covers every selected group. */
async function searchRecent(
  logs: ApplicationLogs,
  search: LogSearch,
  groups: string[],
  services: LogService[],
  codes: string[],
  api: CloudWatchApi,
  now: number
): Promise<LogSearchResult> {
  const startQuery = api.startQuery;
  const queryResults = api.queryResults;
  if (!startQuery || !queryResults) throw new Error("CloudWatch Logs Insights needs the optional package @aws-sdk/client-cloudwatch-logs installed in backend.");
  const startMs = now - search.minutes * 60_000;
  const queryString = insightsSearchQuery(search.view, services.map((item) => item.match), codes, search.text, maxEvents);
  const request: InsightRequest = {
    logGroupNames: groups,
    startTime: Math.floor(startMs / 1000),
    endTime: Math.max(Math.floor(startMs / 1000) + 1, Math.ceil(now / 1000)),
    queryString,
    limit: maxEvents,
  };
  const started = await startQuery(request);
  if (!started.queryId) throw new Error("CloudWatch did not start the query.");
  const page = await waitForQuery(api, queryResults, started.queryId);
  const hits = rowsToHits(page.rows, logs, groups[0] ?? "", now).filter((hit) => keepHit(hit, search, services, codes, logs.securityTerms));
  return {
    provider: "cloudwatch",
    environment: search.environment,
    view: search.view,
    minutes: search.minutes,
    groups,
    events: hits,
    truncated: page.rows.length >= maxEvents,
    summary: `Newest lines · last ${search.minutes} min`,
  };
}

function keepHit(hit: LogHit, search: LogSearch, services: LogService[], codes: string[], securityTerms: string[] = []) {
  if (!matchesView(hit.message, search.view, securityTerms)) return false;
  if (search.text && !lineHaystack(hit.message, hit.stream, hit.pod ?? "", hit.fields).toLowerCase().includes(search.text.toLowerCase())) return false;
  if (!matchesCodes(hit.message, codes)) return false;
  if (services.length === 0) return true;
  const haystack = lineHaystack(hit.message, hit.stream, hit.pod ?? "", hit.fields).toLowerCase();
  return services.some((item) => haystack.includes(item.match.toLowerCase()));
}

const queryWaitMs = 45_000;
const queryPollMs = 500;
const maxWindowMs = 7 * 24 * 60 * 60 * 1000;
const hiddenFields = new Set(["@ptr", "@timestamp", "@message"]);

/** A phrase CloudWatch must find. Characters that would change the filter pattern stay as a local check. */
function phraseTerm(text: string) {
  const clean = text.trim();
  if (!clean || clean.length > 256 || /["\\*?[\]]/.test(clean)) return undefined;
  return `"${clean}"`;
}

function podFromMessage(message: string) {
  return message.match(/"pod_name"\s*:\s*"([^"]{1,200})"/)?.[1] ?? "";
}

function configuredGroups(logs: ApplicationLogs) {
  return logs.environmentIds.flatMap((name) => logs.environments[name].logGroups);
}

function groupAllowed(name: string, logs: ApplicationLogs, discovered: string[]) {
  if (new Set([...configuredGroups(logs), ...discovered]).has(name)) return true;
  return logs.environmentIds.some((env) => {
    const prefix = logs.environments[env].prefix ?? "";
    return prefix.split("/").filter(Boolean).length >= 2 && name.startsWith(prefix);
  });
}

function prefixAllowed(prefix: string, logs: ApplicationLogs) {
  if (prefix.split("/").filter(Boolean).length < 2) return false;
  const configured = logs.environmentIds.map((name) => logs.environments[name].prefix).filter((item): item is string => Boolean(item));
  return configuredGroups(logs).some((group) => group.startsWith(prefix)) || configured.some((item) => item.startsWith(prefix) || prefix.startsWith(item));
}

async function searchInsights(logs: ApplicationLogs, search: LogSearch, insights: InsightsQuery, api: CloudWatchApi, now: number): Promise<LogSearchResult> {
  const startQuery = api.startQuery;
  const queryResults = api.queryResults;
  if (!startQuery || !queryResults) throw new Error("CloudWatch Logs Insights needs the optional package @aws-sdk/client-cloudwatch-logs installed in backend.");
  const { groups, identifiers } = await resolveInsightGroups(logs, search, insights, api);
  const startMs = insights.startOffsetMs !== undefined ? now + insights.startOffsetMs : now - search.minutes * 60_000;
  const endMs = insights.endOffsetMs !== undefined ? now + insights.endOffsetMs : now;
  if (endMs <= startMs) throw new Error("The query's time range is empty. START has to be before END, as in START=-5m END=0s.");
  if (endMs - startMs > maxWindowMs) throw new Error("Look back at most 7 days.");
  const queryString = insights.sourceClause ? `SOURCE ${insights.sourceClause}\n| ${insights.query}` : insights.query;
  const request: InsightRequest = { startTime: Math.floor(startMs / 1000), endTime: Math.max(Math.floor(startMs / 1000) + 1, Math.ceil(endMs / 1000)), queryString, limit: insights.limit };
  if (identifiers.length > 0) request.logGroupIdentifiers = identifiers;
  else if (!insights.sourceClause) request.logGroupNames = groups;
  const started = await startQuery(request);
  if (!started.queryId) throw new Error("CloudWatch did not start the query.");
  const page = await waitForQuery(api, queryResults, started.queryId);
  const hits = rowsToHits(page.rows, logs, groups[0] ?? insights.prefixes[0] ?? "", now);
  const minutes = Math.max(1, Math.round((endMs - startMs) / 60_000));
  const label = groups[0] || insights.prefixes[0] || search.environment;
  const owner = logs.environmentIds.find((name) => groups.some((group) => logs.environments[name].logGroups.includes(group)));
  return {
    provider: "cloudwatch",
    environment: owner ?? search.environment,
    view: "all",
    minutes,
    groups: groups.length > 0 ? groups : insights.prefixes,
    events: hits,
    truncated: hits.length >= insights.limit,
    summary: `Insights · ${label} · last ${minutes} min`,
  };
}

async function resolveInsightGroups(logs: ApplicationLogs, search: LogSearch, insights: InsightsQuery, api: CloudWatchApi) {
  if (insights.sourceClause) {
    const refused = insights.prefixes.find((prefix) => !prefixAllowed(prefix, logs));
    if (refused) throw new Error(`Log group prefix "${refused}" is not configured for this application.`);
    return { groups: [] as string[], identifiers: [] as string[] };
  }
  if (insights.groups.length === 0 && insights.identifiers.length === 0) {
    const environment = logs.environments[search.environment];
    if (!environmentHasSources(environment)) throw new Error(`No log groups are configured for ${search.environment}. Name the group in the query with SOURCE, or add log_groups under environments.${search.environment}.`);
    const discovered = environment.prefix ? await api.listGroups(environment.prefix) : [];
    const available = [...new Set([...environment.logGroups, ...discovered])].slice(0, maxGroups);
    const groups = search.groups.length ? available.filter((group) => search.groups.includes(group)) : available;
    if (groups.length === 0) throw new Error("None of the selected log groups belong to this environment.");
    return { groups, identifiers: [] as string[] };
  }
  const names = [...insights.groups, ...insights.identifiers.map(logGroupName)];
  const known = new Set(configuredGroups(logs));
  const discovered = names.some((name) => !known.has(name)) && logs.environments[search.environment].prefix ? await api.listGroups(logs.environments[search.environment].prefix ?? "") : [];
  const refused = names.find((name) => !groupAllowed(name, logs, discovered));
  if (refused) throw new Error(`Log group "${refused}" is not configured for this application. Add it under environments in logs.yaml, then restart the listener.`);
  return { groups: insights.groups, identifiers: insights.identifiers };
}

async function waitForQuery(api: CloudWatchApi, queryResults: NonNullable<CloudWatchApi["queryResults"]>, queryId: string) {
  const deadline = Date.now() + queryWaitMs;
  let page = await queryResults(queryId);
  while ((page.status === "Running" || page.status === "Scheduled") && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, queryPollMs));
    page = await queryResults(queryId);
  }
  if (page.status === "Complete") return page;
  if (page.status === "Running" || page.status === "Scheduled") {
    if (api.stopQuery) await api.stopQuery(queryId).catch(() => undefined);
    throw new Error("CloudWatch is still running that query. Narrow the time range and search again.");
  }
  const status = page.status.toLowerCase() || "failed";
  throw new Error(`CloudWatch query ${status}. Check the query and try a shorter window.`);
}

function rowsToHits(rows: InsightField[][], logs: ApplicationLogs, fallbackGroup: string, now: number) {
  const hits: LogHit[] = [];
  for (const row of rows) {
    const values = new Map(row.map((item) => [item.field, item.value]));
    const message = (values.get("@message") || row.filter((item) => item.field !== "@ptr").map((item) => `${item.field}=${item.value}`).join(" ")).slice(0, maxMessage);
    if (!message) continue;
    const pod = values.get("kubernetes.pod_name") || podFromMessage(message);
    const stream = values.get("@logStream") || pod;
    const logName = values.get("@log") ?? "";
    const group = logName.includes(":") ? logName.slice(logName.indexOf(":") + 1) : fallbackGroup;
    const fields = row.filter((item) => item.value && !hiddenFields.has(item.field)).map((item) => ({ name: item.field, value: item.value }));
    const named = serviceInLine(logs, message, lineHaystack(message, stream, pod, fields), []);
    const classified = classifyLog(message, logs.securityTerms);
    const described = describeLine(message);
    hits.push({
      timestamp: insightTimestamp(values.get("@timestamp"), now),
      group,
      stream,
      message,
      level: classified.level,
      signals: classified.signals,
      service: named?.label ?? "",
      serviceId: named?.id ?? "",
      codes: described.codes,
      signature: described.signature,
      ...(pod ? { pod } : {}),
      ...(fields.length > 0 ? { fields } : {}),
    });
  }
  return hits;
}

export async function cloudWatchApi(logs: ApplicationLogs, env: NodeJS.ProcessEnv = process.env): Promise<CloudWatchApi> {
  const key = env[logs.accessKeyEnv]?.trim();
  const secret = env[logs.secretKeyEnv]?.trim();
  if (!key || !secret) {
    throw new Error(`Set ${logs.accessKeyEnv} and ${logs.secretKeyEnv} in backend/.env, then restart the listener.`);
  }
  type CloudWatchSdk = {
    CloudWatchLogsClient: new (config: {
      region: string;
      credentials: { accessKeyId: string; secretAccessKey: string; sessionToken?: string };
    }) => {
      send(command: unknown): Promise<{
        events?: CloudWatchPage["events"];
        nextToken?: string;
        logGroups?: { logGroupName?: string }[];
        queryId?: string;
        status?: string;
        results?: Array<Array<{ field?: string; value?: string }>>;
      }>;
    };
    DescribeLogGroupsCommand: new (input: { logGroupNamePrefix?: string; nextToken?: string; limit?: number }) => unknown;
    FilterLogEventsCommand: new (input: {
      logGroupName: string;
      startTime?: number;
      filterPattern?: string;
      limit?: number;
      nextToken?: string;
    }) => unknown;
    StartQueryCommand: new (input: {
      logGroupNames?: string[];
      logGroupIdentifiers?: string[];
      startTime: number;
      endTime: number;
      queryString: string;
      limit?: number;
    }) => unknown;
    GetQueryResultsCommand: new (input: { queryId: string }) => unknown;
    StopQueryCommand: new (input: { queryId: string }) => unknown;
  };
  let sdk: CloudWatchSdk;
  try {
    sdk = (await import("@aws-sdk/client-cloudwatch-logs")) as CloudWatchSdk;
  } catch {
    throw new Error("CloudWatch log search needs Node 20 or newer and the optional package @aws-sdk/client-cloudwatch-logs installed in backend.");
  }
  const client = new sdk.CloudWatchLogsClient({
    region: logs.region,
    credentials: {
      accessKeyId: key,
      secretAccessKey: secret,
      sessionToken: logs.sessionTokenEnv ? env[logs.sessionTokenEnv]?.trim() || undefined : undefined,
    },
  });
  return {
    async listGroups(prefix: string) {
      const names: string[] = [];
      let nextToken: string | undefined;
      do {
        const page = await client.send(new sdk.DescribeLogGroupsCommand({ logGroupNamePrefix: prefix, nextToken, limit: 50 }));
        for (const group of page.logGroups ?? []) {
          if (group.logGroupName) names.push(group.logGroupName);
          if (names.length >= maxGroups) return names;
        }
        nextToken = page.nextToken;
      } while (nextToken);
      return names;
    },
    async filter(group, startTime, pattern, limit, nextToken) {
      const page = await client.send(
        new sdk.FilterLogEventsCommand({
          logGroupName: group,
          startTime,
          filterPattern: pattern,
          limit,
          nextToken,
        })
      );
      return { events: page.events ?? [], nextToken: page.nextToken };
    },
    async startQuery(request) {
      const page = await client.send(new sdk.StartQueryCommand(request));
      return { queryId: page.queryId ?? "" };
    },
    async queryResults(queryId) {
      const page = await client.send(new sdk.GetQueryResultsCommand({ queryId }));
      const rows = (page.results ?? []).map((row) => row.flatMap((item) => (item.field ? [{ field: item.field, value: item.value ?? "" }] : [])));
      return { rows, status: page.status ?? "Unknown" };
    },
    async stopQuery(queryId) {
      await client.send(new sdk.StopQueryCommand({ queryId }));
    },
  };
}
