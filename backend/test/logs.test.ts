import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeApplication } from "../src/platform/config/index.js";
import { searchCloudWatch } from "../src/connectors/logs/cloudwatch.js";
import { datadogApi, datadogViewQuery, searchDatadog, withEnvironmentKeys } from "../src/connectors/logs/datadog.js";
import { insightTimestamp, parseInsightsQuery } from "../src/connectors/logs/insights.js";
import { investigateLogs } from "../src/connectors/logs/index.js";
import type { AgentConfig } from "../src/platform/config/index.js";
import { environmentHasSources, normalizeLogs } from "../src/connectors/logs/settings.js";
import { errorCodes, logSignature, matchesCodes } from "../src/connectors/logs/group.js";
import { classifyLog, cloudWatchFilterPattern, insightsSearchQuery, matchesView } from "../src/connectors/logs/signals.js";

test("log lines are classed as errors, memory, or gateway timeouts", () => {
  assert.equal(classifyLog('{"level":"info","msg":"listening"}').level, "info");
  assert.equal(classifyLog("ERROR failed to save the order").level, "error");
  assert.equal(classifyLog("WARN cache is stale").level, "warn");
  assert.deepEqual(classifyLog("container OOMKilled: out of memory").signals, ["memory"]);
  assert.ok(matchesView("JavaScript heap out of memory", "memory"));
  assert.ok(!matchesView("classroom is full", "memory"));
  assert.ok(matchesView("upstream timed out (110: Connection timed out) while reading response", "gateway_timeout"));
  assert.ok(matchesView('HTTP/1.1" 504 Gateway Timeout', "gateway_timeout"));
  assert.ok(matchesView("status=504", "gateway_timeout"));
  assert.ok(!matchesView("request id 50421 accepted", "gateway_timeout"));
  assert.ok(matchesView("ERROR something broke", "error"));
  assert.ok(!matchesView("WARN disk is filling", "error"));
  assert.equal(classifyLog('level=error msg="Failed to get WhatsApp access token: WHATSAPP_ACCESS_TOKEN is not set"').level, "error");
  assert.equal(classifyLog('level=warn msg="retrying the seller call"').level, "warn");
  assert.equal(classifyLog('level=info msg="listening"').level, "info");
  assert.ok(matchesView('{"log":"level=error msg=\\"failed to get WhatsApp access token\\""}', "error"));
});

test("an application's logs.yaml names environments without storing secrets", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-logs-"));
  fs.writeFileSync(
    path.join(dir, "logs.yaml"),
    [
      "provider: cloudwatch",
      "region: ${AWS_REGION:-eu-west-1}",
      "access_key_env: AWS_ACCESS_KEY_ID",
      "secret_key_env: AWS_SECRET_ACCESS_KEY",
      "environments:",
      "  dev:",
      "    prefix: /app/dev",
      "    log_groups:",
      "      - /app/dev/api",
      "  uat:",
      "    log_groups: []",
      "  prod:",
      "    log_groups:",
      "      - /app/prod/api",
    ].join("\n")
  );
  try {
    const app = normalizeApplication({ id: "billing", scm: { provider: "github", namespace: "acme" }, repositories: ["api"] }, dir, { AWS_REGION: "" });
    assert.equal(app.logs?.provider, "cloudwatch");
    assert.equal(app.logs?.region, "eu-west-1");
    assert.equal(app.logs?.accessKeyEnv, "AWS_ACCESS_KEY_ID");
    assert.deepEqual(app.logs?.environments.dev.logGroups, ["/app/dev/api"]);
    assert.equal(app.logs?.environments.dev.prefix, "/app/dev");
    assert.equal(app.logs?.environments.uat.logGroups.length, 0);
    assert.deepEqual(app.logs?.services, []);
    assert.throws(() => normalizeLogs({ provider: "splunk" }), /cloudwatch or datadog/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CloudWatch search keeps the matching lines and refuses an empty environment", async () => {
  const logs = normalizeLogs({
    provider: "cloudwatch",
    region: "eu-west-1",
    environments: {
      dev: { log_groups: ["/app/dev/api", "/app/dev/worker"] },
      uat: { log_groups: [] },
      prod: { prefix: "/app/prod" },
    },
  });
  const calls: string[] = [];
  const result = await searchCloudWatch(
    logs,
    { environment: "dev", view: "memory", text: "worker", minutes: 60, groups: [], services: [], codes: [] },
    {
      listGroups: async () => [],
      filter: async (group) => {
        calls.push(group);
        return {
          events: [
            { timestamp: 1_700_000_000_000, message: "INFO worker started", logStreamName: "s1" },
            { timestamp: 1_700_000_100_000, message: "FATAL worker out of memory", logStreamName: "s2" },
            { timestamp: 1_700_000_200_000, message: "FATAL api out of memory", logStreamName: "s3" },
          ],
        };
      },
    },
    1_700_000_300_000
  );
  assert.deepEqual(calls, ["/app/dev/api", "/app/dev/worker"]);
  assert.equal(result.events.length, 2);
  assert.ok(result.events.every((event) => /worker out of memory/.test(event.message)));
  assert.equal(result.events[0].level, "error");
  assert.deepEqual(result.events[0].signals, ["memory"]);

  await assert.rejects(
    () => searchCloudWatch(logs, { environment: "uat", view: "all", text: "", minutes: 15, groups: [], services: [], codes: [] }, { listGroups: async () => [], filter: async () => ({ events: [] }) }),
    /No log groups/
  );
  const discovered = await searchCloudWatch(
    logs,
    { environment: "prod", view: "gateway_timeout", text: "", minutes: 15, groups: [], services: [], codes: [] },
    {
      listGroups: async (prefix) => {
        assert.equal(prefix, "/app/prod");
        return ["/app/prod/edge"];
      },
      filter: async () => ({ events: [{ timestamp: 10, message: "HTTP/1.1 504 Gateway Timeout", logStreamName: "edge" }] }),
    }
  );
  assert.deepEqual(discovered.groups, ["/app/prod/edge"]);
  assert.equal(discovered.events.length, 1);
});

test("a selected service keeps only its lines and is sent to CloudWatch", async () => {
  assert.equal(
    cloudWatchFilterPattern("error", "billing-api"),
    '?"ERROR" ?"Error" ?"error" ?"FATAL" ?"PANIC" ?"Exception" ?"level=error" ?"level=fatal" ?"level=panic" "billing-api"'
  );
  const logs = normalizeLogs({
    provider: "cloudwatch",
    region: "eu-west-1",
    services: [
      { id: "api", label: "API", match: "billing-api" },
      { id: "ui", label: "UI", match: "storefront-ui" },
    ],
    environments: { dev: { log_groups: ["/app/dev"] }, uat: { log_groups: [] }, prod: { log_groups: [] } },
  });
  assert.equal(logs.services[0].label, "API");
  const patterns: Array<string | undefined> = [];
  const result = await searchCloudWatch(
    logs,
    { environment: "dev", view: "all", text: "", minutes: 15, groups: [], services: ["api"], codes: [] },
    {
      listGroups: async () => [],
      filter: async (_group, _start, pattern) => {
        patterns.push(pattern);
        return {
          events: [
            { timestamp: 20, message: '{"kubernetes":{"container_image":"billing-api:1"}} ERROR down', logStreamName: "api-1" },
            { timestamp: 10, message: '{"kubernetes":{"container_image":"storefront-ui:1"}} ERROR down', logStreamName: "ui-1" },
          ],
        };
      },
    }
  );
  assert.deepEqual(patterns, ['"billing-api"']);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].service, "API");
  await assert.rejects(
    () => searchCloudWatch(logs, { environment: "dev", view: "all", text: "", minutes: 15, groups: [], services: ["missing"], codes: [] }, { listGroups: async () => [], filter: async () => ({ events: [] }) }),
    /Unknown service/
  );
});

test("a Datadog logs.yaml names the site, the key variables, and a query for each environment", () => {
  const logs = normalizeLogs({ provider: "datadog", site: "datadoghq.eu", environments: { prod: { query: "env:prod" } }, services: [{ id: "api", label: "API", match: "billing-api" }] });
  assert.equal(logs.provider, "datadog");
  assert.equal(logs.site, "datadoghq.eu");
  assert.equal(logs.apiKeyEnv, "DD_API_KEY");
  assert.equal(logs.appKeyEnv, "DD_APP_KEY");
  assert.equal(logs.environments.prod.query, "env:prod");
  assert.equal(environmentHasSources(logs.environments.prod, "datadog"), true);
  assert.equal(environmentHasSources(logs.environments.dev, "datadog"), false);
});

test("a Datadog search builds one query from the environment, service, view, and text, and shows the lines it finds", async () => {
  const logs = normalizeLogs({ provider: "datadog", environments: { prod: { query: "env:prod" } }, services: [{ id: "api", label: "API", match: "billing-api" }] });
  const bodies: Array<{ filter: { query: string; from: string } }> = [];
  const api = {
    async search(body: { filter: { query: string; from: string; to: string }; sort: string; page: { limit: number; cursor?: string } }) {
      bodies.push(body);
      return {
        data: [
          { attributes: { timestamp: "2026-10-28T10:00:00.000Z", message: "ERROR could not save order 7", status: "error", service: "billing-api", host: "pod-1" } },
          { attributes: { timestamp: "2026-10-28T10:00:00.000Z", message: "ERROR could not save order 7", status: "error", service: "billing-api", host: "pod-1" } },
          { attributes: { timestamp: "2026-10-28T10:05:00.000Z", message: "slow call", status: "warn", service: "other", host: "pod-2" } },
        ],
      };
    },
  };
  const result = await searchDatadog(logs, { environment: "prod", view: "error", text: 'order "7"', minutes: 60, groups: [], services: ["api"], codes: [] }, api, Date.parse("2026-10-28T11:00:00Z"));
  assert.equal(bodies.length, 1);
  assert.equal(bodies[0].filter.query, '(env:prod) service:"billing-api" status:(error OR critical OR alert OR emergency) "order \\"7\\""');
  assert.equal(bodies[0].filter.from, "2026-10-28T10:00:00.000Z");
  assert.equal(result.provider, "datadog");
  assert.equal(result.events.length, 2, "the repeated line is shown once");
  assert.equal(result.events[0].level, "warn");
  assert.equal(result.events[1].service, "API");
  await assert.rejects(searchDatadog(logs, { environment: "dev", view: "all", text: "", minutes: 15, groups: [], services: [], codes: [] }, api), /No Datadog query is set for dev/);
  await assert.rejects(searchDatadog(logs, { environment: "prod", view: "all", text: "", minutes: 15, groups: [], services: ["nope"], codes: [] }, api), /Unknown service/);
});

test("the Datadog call sends the keys as headers, to the site's own host, and explains a refusal without echoing the keys", async () => {
  const logs = normalizeLogs({ provider: "datadog", site: "us5.datadoghq.com" });
  assert.throws(() => datadogApi(logs, {}), /Set DD_API_KEY and DD_APP_KEY/);
  assert.throws(() => datadogApi(normalizeLogs({ provider: "datadog", site: "evil.com/x" }), { DD_API_KEY: "a", DD_APP_KEY: "b" }), /not valid/);
  let seen: { url: string; headers: Record<string, string> } | undefined;
  const ok = datadogApi(logs, { DD_API_KEY: "key-1", DD_APP_KEY: "app-2" }, (async (url: string, init: { headers: Record<string, string> }) => {
    seen = { url, headers: init.headers };
    return { ok: true, json: async () => ({ data: [] }) };
  }) as never);
  await ok.search({ filter: { query: "*", from: "a", to: "b" }, sort: "-timestamp", page: { limit: 1 } });
  assert.equal(seen?.url, "https://api.us5.datadoghq.com/api/v2/logs/events/search");
  assert.equal(seen?.headers["DD-API-KEY"], "key-1");
  const refused = datadogApi(logs, { DD_API_KEY: "key-1", DD_APP_KEY: "app-2" }, (async () => ({ ok: false, status: 403, text: async () => "Forbidden" })) as never);
  await assert.rejects(refused.search({ filter: { query: "*", from: "a", to: "b" }, sort: "-timestamp", page: { limit: 1 } }), (error: Error) => /logs_read_data/.test(error.message) && !/key-1|app-2/.test(error.message));
});

test("an environment can use its own Datadog keys, and the others keep the shared ones", async () => {
  const logs = normalizeLogs({ provider: "datadog", environments: { prod: { query: "env:prod", api_key_env: "DD_PROD_API_KEY", app_key_env: "DD_PROD_APP_KEY" } } });
  const env = { DD_API_KEY: "shared-1", DD_APP_KEY: "shared-2", DD_PROD_API_KEY: "prod-1", DD_PROD_APP_KEY: "prod-2" };
  const sent: string[] = [];
  const fetcher = (async (_url: string, init: { headers: Record<string, string> }) => {
    sent.push(`${init.headers["DD-API-KEY"]}/${init.headers["DD-APPLICATION-KEY"]}`);
    return { ok: true, json: async () => ({ data: [] }) };
  }) as never;
  const body = { filter: { query: "*", from: "a", to: "b" }, sort: "-timestamp", page: { limit: 1 } };
  await datadogApi(withEnvironmentKeys(logs, "prod"), env, fetcher).search(body);
  await datadogApi(withEnvironmentKeys(logs, "uat"), env, fetcher).search(body);
  assert.deepEqual(sent, ["prod-1/prod-2", "shared-1/shared-2"]);
  assert.throws(() => datadogApi(withEnvironmentKeys(logs, "prod"), { DD_API_KEY: "a", DD_APP_KEY: "b" }), /Set DD_PROD_API_KEY and DD_PROD_APP_KEY/);
});

test("a Datadog call that never gets an answer says why, instead of only fetch failed", async () => {
  const logs = normalizeLogs({ provider: "datadog" });
  const unreachable = (async () => {
    throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" } });
  }) as never;
  const body = { filter: { query: "*", from: "a", to: "b" }, sort: "-timestamp", page: { limit: 1 } };
  await assert.rejects(datadogApi(logs, { DD_API_KEY: "key-1", DD_APP_KEY: "app-2" }, unreachable).search(body), (error: Error) => /Could not reach Datadog at api\.datadoghq\.com \(ENOTFOUND\)/.test(error.message) && !/key-1|app-2/.test(error.message));
});

test("a slot can be shown under another name, such as Sandbox for dev", () => {
  const logs = normalizeLogs({ provider: "datadog", environments: { dev: { label: "Sandbox", query: "env:sandbox" }, uat: { query: "env:uat" } } });
  assert.equal(logs.environments.dev.label, "Sandbox");
  assert.equal(logs.environments.uat.label, undefined);
});

test("the console shows one slot per environment named in logs.yaml, in order, and none when it names none", () => {
  const custom = normalizeLogs({ provider: "datadog", environments: { sandbox: { query: "env:sandbox" }, stage: { query: "env:stage" }, prod: { query: "env:production" } } });
  assert.deepEqual(custom.environmentIds, ["sandbox", "stage", "prod"]);
  assert.equal(custom.environments.dev, undefined);
  const empty = normalizeLogs({ provider: "datadog", environments: {} });
  assert.deepEqual(empty.environmentIds, ["dev", "uat", "prod"]);
});

test("security_terms are read, and the Security view query covers the built-in markers and the application's own terms", () => {
  const logs = normalizeLogs({ provider: "datadog", environments: { prod: { query: "env:prod" } }, security_terms: ["forged-consumer-id", "forged-consumer-id", ""] });
  assert.deepEqual(logs.securityTerms, ["forged-consumer-id"]);
  const query = datadogViewQuery("security", logs.securityTerms);
  assert.match(query, /"not authorized"/);
  assert.match(query, /"forged-consumer-id"/);
});

test("classifyLog flags an attack line from the built-in pattern and from an application term", () => {
  assert.ok(classifyLog("User is not authorised to access bank account details").signals.includes("security"));
  assert.ok(classifyLog("request with x-consumer-username=abc").signals.includes("security"));
  assert.ok(!classifyLog("Redis connection is ready.").signals.includes("security"));
  assert.ok(classifyLog("saw token a1b2c3d4e5f60718", ["a1b2c3d4e5f60718"]).signals.includes("security"));
});

test("the same failure shares a signature, and a code is not confused with a longer token", () => {
  assert.equal(logSignature("ERROR failed to save order 7"), logSignature("ERROR failed to save order 99"));
  assert.notEqual(logSignature("ERROR failed to save order 7"), logSignature("ERROR failed to load order 7"));
  assert.equal(logSignature("failed to fetch bid 1049123"), logSignature("failed to fetch bid 104876be"));
  assert.notEqual(logSignature("status=504 Gateway Timeout"), logSignature("status=500 Gateway Timeout"));
  const envelope = (id: string) => `{"time":"2026-11-01T07:58:01.211736911Z","stream":"stdout","log":"{\\"level\\":\\"error\\",\\"error\\":\\"bid not found\\",\\"message\\":\\"failed to fetch bid ${id}\\"}"}`;
  assert.equal(logSignature(envelope("1049123")), logSignature(envelope("104876be")));
  assert.equal(
    logSignature("bid not found: failed to fetch bid 1044fc2e-b442-451b-6ba6-3447c1555966"),
    logSignature("bid not found: failed to fetch bid 103144eb-cebe-80e2-a595-1a81da739ee0")
  );
  const first = "java.lang.NullPointerException: missing user 5\n\tat com.App.run(App.java:5)";
  const second = "java.lang.NullPointerException: missing user 9\n\tat com.App.run(App.java:80)";
  assert.equal(logSignature(first), logSignature(second));
  assert.ok(errorCodes("status=504 Gateway Timeout").includes("504"));
  assert.ok(errorCodes(first).some((code) => code.toLowerCase() === "nullpointerexception"));
  assert.ok(errorCodes("error code: ECONNRESET while calling payments").includes("ECONNRESET"));
  assert.equal(errorCodes("request id 50421 accepted").includes("504"), false);
  assert.equal(matchesCodes("status=500 no", ["504"]), false);
  assert.equal(matchesCodes("status=504 Gateway Timeout", ["504"]), true);
  assert.equal(matchesCodes("ERROR failed to save order 7", ["NullPointerException"]), false);
});

test("several services and an error code are searched together and the same timeout is grouped", async () => {
  assert.equal(
    cloudWatchFilterPattern("error", ["billing-api", "edge-gw"], ["504", "ECONNRESET"]),
    '?"ERROR" ?"Error" ?"error" ?"FATAL" ?"PANIC" ?"Exception" ?"level=error" ?"level=fatal" ?"level=panic" ?"billing-api" ?"edge-gw" ?"504" ?"ECONNRESET"'
  );
  const logs = normalizeLogs({
    provider: "cloudwatch",
    region: "eu-west-1",
    services: [
      { id: "api", label: "API", match: "billing-api" },
      { id: "edge", label: "Edge", match: "edge-gw" },
      { id: "ui", label: "UI", match: "storefront-ui" },
    ],
    environments: { dev: { log_groups: ["/app/dev"] }, uat: { log_groups: [] }, prod: { log_groups: [] } },
  });
  let pattern: string | undefined;
  const result = await searchCloudWatch(
    logs,
    { environment: "dev", view: "error", text: "", minutes: 60, groups: [], services: ["api", "edge"], codes: ["504"] },
    {
      listGroups: async () => [],
      filter: async (_group, _start, next) => {
        pattern = next;
        return {
          events: [
            { timestamp: 30, message: "ERROR edge-gw status=504 Gateway Timeout", logStreamName: "e" },
            { timestamp: 20, message: "ERROR billing-api status=500 boom", logStreamName: "a" },
            { timestamp: 10, message: "ERROR storefront-ui status=504 Gateway Timeout", logStreamName: "u" },
            { timestamp: 40, message: "ERROR billing-api status=504 Gateway Timeout order 3", logStreamName: "a2" },
            { timestamp: 50, message: "ERROR billing-api status=504 Gateway Timeout order 8", logStreamName: "a3" },
          ],
        };
      },
    }
  );
  assert.equal(pattern, '?"ERROR" ?"Error" ?"error" ?"FATAL" ?"PANIC" ?"Exception" ?"level=error" ?"level=fatal" ?"level=panic" ?"billing-api" ?"edge-gw" "504"');
  assert.equal(result.events.length, 3);
  assert.ok(result.events.every((event) => event.codes.includes("504") && event.service !== "UI"));
  const apiLines = result.events.filter((event) => event.service === "API");
  assert.equal(apiLines.length, 2);
  assert.equal(apiLines[0].signature, apiLines[1].signature);
  assert.equal(apiLines[0].serviceId, "api");
  assert.ok(result.events.some((event) => event.service === "Edge"));
  await assert.rejects(
    () => searchCloudWatch(logs, { environment: "dev", view: "all", text: "", minutes: 15, groups: [], services: ["api", "missing"], codes: [] }, { listGroups: async () => [], filter: async () => ({ events: [] }) }),
    /Unknown service/
  );
  await assert.rejects(
    () => searchCloudWatch(logs, { environment: "dev", view: "all", text: "", minutes: 15, groups: [], services: [], codes: ["bad code"] }, { listGroups: async () => [], filter: async () => ({ events: [] }) }),
    /not valid/
  );
});

test("a Datadog query ORs the selected services and the error codes", async () => {
  const logs = normalizeLogs({
    provider: "datadog",
    environments: { prod: { query: "env:prod" } },
    services: [
      { id: "api", label: "API", match: "billing-api" },
      { id: "edge", label: "Edge", match: "edge-gw" },
    ],
  });
  const bodies: string[] = [];
  const api = {
    async search(body: { filter: { query: string } }) {
      bodies.push(body.filter.query);
      return {
        data: [
          { attributes: { timestamp: "2026-10-28T10:00:00.000Z", message: "ERROR status=504 Gateway Timeout order 3", status: "error", service: "billing-api", host: "pod-1" } },
          { attributes: { timestamp: "2026-10-28T10:02:00.000Z", message: "ERROR status=500 boom", status: "error", service: "billing-api", host: "pod-1" } },
        ],
      };
    },
  };
  const result = await searchDatadog(logs, { environment: "prod", view: "error", text: "", minutes: 60, groups: [], services: ["edge", "api"], codes: ["504"] }, api, Date.parse("2026-10-28T11:00:00Z"));
  assert.equal(bodies[0], '(env:prod) (service:"edge-gw" OR service:"billing-api") status:(error OR critical OR alert OR emergency) "504"');
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].serviceId, "api");
  assert.ok(result.events[0].codes.includes("504"));
});

const pasted = `SOURCE "/aws/containerinsights/eks_dev_sample_v2/application" START=-5m END=0s |
fields @timestamp, @message, kubernetes.pod_name
| filter @message like /eicar-test/
| sort @timestamp desc
| limit 100`;

test("a pasted CloudWatch query names the group, the window, and the commands", () => {
  const parsed = parseInsightsQuery(pasted);
  assert.ok(parsed);
  assert.deepEqual(parsed.groups, ["/aws/containerinsights/eks_dev_sample_v2/application"]);
  assert.equal(parsed.startOffsetMs, -5 * 60_000);
  assert.equal(parsed.endOffsetMs, 0);
  assert.equal(parsed.limit, 100);
  assert.match(parsed.query, /filter @message like \/eicar-test\//);
  assert.equal(parsed.sourceClause, "");
  assert.equal(parseInsightsQuery("eicar-test"), undefined);
  assert.equal(insightTimestamp("2026-11-30 00:00:00.000", 0), "2026-11-30T00:00:00.000Z");
  assert.throws(() => parseInsightsQuery('SOURCE "group" START=-8d END=0s | fields @message'), /7 days/);
  assert.throws(() => parseInsightsQuery("SOURCE START=-5m END=0s | fields @message"), /Name the log group/);
});

test("a pasted query runs in CloudWatch Logs Insights and keeps the pod", async () => {
  const logs = normalizeLogs({
    provider: "cloudwatch",
    region: "ap-southeast-1",
    services: [{ id: "bff", label: "BFF", match: "sample-bff" }],
    environments: {
      dev: { log_groups: ["/aws/containerinsights/eks_dev_sample_v2/application"] },
      uat: { log_groups: [] },
      prod: { log_groups: [] },
    },
  });
  const requests: Array<{ logGroupNames?: string[]; startTime: number; endTime: number; queryString: string; limit: number }> = [];
  const now = 1_700_000_000_000;
  const result = await searchCloudWatch(
    logs,
    { environment: "dev", view: "error", text: pasted, minutes: 60, groups: [], services: ["bff"], codes: ["504"] },
    {
      listGroups: async () => {
        throw new Error("a named group does not need a listing");
      },
      filter: async () => {
        throw new Error("an Insights query does not use the filter API");
      },
      startQuery: async (request) => {
        requests.push(request);
        return { queryId: "q-1" };
      },
      queryResults: async () => ({
        status: "Complete",
        rows: [[
          { field: "@timestamp", value: "2026-11-30 00:00:00.000" },
          { field: "@message", value: "sample-bff noticed eicar-test" },
          { field: "kubernetes.pod_name", value: "bff-7" },
          { field: "@log", value: "123:/aws/containerinsights/eks_dev_sample_v2/application" },
          { field: "@ptr", value: "hidden" },
        ]],
      }),
    },
    now
  );
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].logGroupNames, ["/aws/containerinsights/eks_dev_sample_v2/application"]);
  assert.equal(requests[0].startTime, Math.floor((now - 5 * 60_000) / 1000));
  assert.equal(requests[0].endTime, Math.floor(now / 1000));
  assert.equal(requests[0].limit, 100);
  assert.match(requests[0].queryString, /kubernetes\.pod_name/);
  assert.doesNotMatch(requests[0].queryString, /SOURCE/);
  assert.equal(result.view, "all");
  assert.equal(result.minutes, 5);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].pod, "bff-7");
  assert.equal(result.events[0].service, "BFF");
  assert.equal(result.events[0].group, "/aws/containerinsights/eks_dev_sample_v2/application");
  assert.equal(result.events[0].fields?.some((field) => field.name === "@ptr"), false);
  assert.match(result.summary ?? "", /Insights/);

  await assert.rejects(
    () => searchCloudWatch(
      logs,
      { environment: "dev", view: "all", text: 'SOURCE "/aws/other" START=-5m END=0s | fields @message', minutes: 15, groups: [], services: [], codes: [] },
      { listGroups: async () => [], filter: async () => ({ events: [] }), startQuery: async () => ({ queryId: "no" }), queryResults: async () => ({ status: "Complete", rows: [] }) }
    ),
    /not configured/
  );
  await assert.rejects(
    () => searchCloudWatch(
      logs,
      { environment: "dev", view: "all", text: 'SOURCE "/aws/containerinsights/eks_dev_sample_v2/application" START=-5m END=0s | fields @message', minutes: 15, groups: [], services: [], codes: [] },
      {
        listGroups: async () => [],
        filter: async () => ({ events: [] }),
        startQuery: async () => ({ queryId: "q-2" }),
        queryResults: async () => ({ status: "Failed", rows: [] }),
      }
    ),
    /failed/i
  );
});

test("a Go level=error line from the WhatsApp stream is returned newest first", async () => {
  const logs = normalizeLogs({
    provider: "cloudwatch",
    region: "ap-southeast-1",
    services: [
      { id: "whatsapp", label: "WhatsApp webhook", match: "acme-whatsappwebhook" },
      { id: "bff", label: "BFF", match: "acme-bff" },
    ],
    environments: {
      dev: { log_groups: ["/aws/containerinsights/eks_dev_acme_v2/application"] },
      uat: { log_groups: ["/aws/containerinsights/eks_uat_acme_v2/application"] },
      prod: { log_groups: [] },
    },
  });
  const queries: string[] = [];
  let filtered = false;
  const now = Date.parse("2026-12-07T12:42:00Z");
  const stream = "ip-10-0-2-175.ap-southeast-1.compute.internal-application.var.log.containers.whatsappwebhook-uat-6998d99cd8-n7kxb_default_acme-whatsappwebhook-ae1df8cb";
  const message = '2026-12-07T12:21:20Z level=error msg="Failed to send notification to seller: failed to get WhatsApp access token: WHATSAPP_ACCESS_TOKEN is not set"';
  const result = await searchCloudWatch(
    logs,
    { environment: "uat", view: "error", text: "WhatsApp", minutes: 60, groups: [], services: ["whatsapp"], codes: [] },
    {
      listGroups: async () => [],
      filter: async () => {
        filtered = true;
        return { events: [] };
      },
      startQuery: async (request) => {
        queries.push(request.queryString);
        assert.deepEqual(request.logGroupNames, ["/aws/containerinsights/eks_uat_acme_v2/application"]);
        assert.equal(request.startTime, Math.floor((now - 60 * 60_000) / 1000));
        return { queryId: "q-wa" };
      },
      queryResults: async () => ({
        status: "Complete",
        rows: [
          [
            { field: "@timestamp", value: "2026-12-07 12:21:20.000" },
            { field: "@message", value: message },
            { field: "@logStream", value: stream },
            { field: "kubernetes.pod_name", value: "whatsappwebhook-uat-6998d99cd8-n7kxb" },
            { field: "@log", value: "123456789012:/aws/containerinsights/eks_uat_acme_v2/application" },
          ],
          [
            { field: "@timestamp", value: "2026-12-07 12:20:00.000" },
            { field: "@message", value: "level=info msg=\"listening\"" },
            { field: "@logStream", value: stream },
          ],
          [
            { field: "@timestamp", value: "2026-12-07 12:22:00.000" },
            { field: "@message", value: "ERROR acme-bff failed a request" },
            { field: "@logStream", value: "acme-bff-stream" },
          ],
        ],
      }),
    },
    now
  );
  assert.equal(filtered, false);
  assert.equal(queries.length, 1);
  assert.match(queries[0], /sort @timestamp desc/);
  assert.match(queries[0], /@logStream like/);
  assert.match(queries[0], /acme-whatsappwebhook/);
  assert.match(queries[0], /\(error\|fatal\|panic\|exception\|traceback\)/);
  assert.match(queries[0], /WhatsApp/);
  assert.equal(insightsSearchQuery("error", ["acme-whatsappwebhook"], [], "WhatsApp", 200), queries[0]);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].level, "error");
  assert.equal(result.events[0].service, "WhatsApp webhook");
  assert.equal(result.events[0].serviceId, "whatsapp");
  assert.equal(result.events[0].pod, "whatsappwebhook-uat-6998d99cd8-n7kxb");
  assert.match(result.events[0].message, /WHATSAPP_ACCESS_TOKEN is not set/);
  assert.match(result.summary ?? "", /Newest lines/);
});

test("a phrase is sent to CloudWatch and a pod in the line is shown", async () => {
  const logs = normalizeLogs({
    provider: "cloudwatch",
    region: "eu-west-1",
    environments: { dev: { log_groups: ["/app/dev"] }, uat: { log_groups: [] }, prod: { log_groups: [] } },
  });
  let pattern: string | undefined;
  const result = await searchCloudWatch(
    logs,
    { environment: "dev", view: "all", text: "eicar-test", minutes: 5, groups: [], services: [], codes: [] },
    {
      listGroups: async () => [],
      filter: async (_group, _start, next) => {
        pattern = next;
        return { events: [{ timestamp: 10, message: '{"kubernetes":{"pod_name":"bff-7"}} eicar-test', logStreamName: "stream-1" }] };
      },
    }
  );
  assert.equal(pattern, '"eicar-test"');
  assert.equal(result.events[0].pod, "bff-7");
  assert.equal(result.minutes, 5);
});

test("a CloudWatch query is refused for an application that reads Datadog", async () => {
  const config = {
    applications: [{
      id: "billing",
      enabled: true,
      name: "Billing",
      projects: ["BILL"],
      logs: normalizeLogs({ provider: "datadog", environments: { prod: { query: "env:prod" } } }),
    }],
  } as AgentConfig;
  await assert.rejects(
    () => investigateLogs(config, "billing", { environment: "prod", view: "all", text: pasted, minutes: 15, groups: [], services: [], codes: [] }),
    /Datadog/
  );
});
