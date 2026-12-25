import { CaseResult, TestCase, TestManagementSettings, TestPlan } from "../../types.js";
import { aiCredit } from "../../platform/config/credit.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/** What the run needs from a test management tool. Tests supply a fake. */
export interface TestManager {
  label: string;
  /** Creates a Test for each case that has none and returns the keys by case id. */
  createTests(plan: TestPlan, project: string): Promise<Record<string, string>>;
  /** Sends a result per case to a Test Execution, creating it unless one is named. Returns its key. */
  importResults(input: { project: string; summary: string; description: string; executionKey?: string; results: Array<{ testKey: string; status: "PASSED" | "FAILED" | "TODO"; comment: string }> }): Promise<{ key: string }>;
}

export function xrayCredentials(settings: Pick<TestManagementSettings, "clientIdEnv" | "clientSecretEnv">, env: NodeJS.ProcessEnv = process.env) {
  const id = env[settings.clientIdEnv]?.trim() ?? "";
  const secret = env[settings.clientSecretEnv]?.trim() ?? "";
  return id && secret ? { id, secret } : null;
}

export function xrayCredentialHint(settings: Pick<TestManagementSettings, "clientIdEnv" | "clientSecretEnv">) {
  return `Set ${settings.clientIdEnv} and ${settings.clientSecretEnv} (an API key from Jira Settings > Apps > Xray > API Keys) in backend/.env.`;
}

const createTestMutation = `mutation($steps: [CreateStepInput], $jira: JSON!) {
  createTest(testType: { name: "Manual" }, steps: $steps, jira: $jira) {
    test { issueId jira(fields: ["key"]) }
    warnings
  }
}`;

export function statusOf(result: CaseResult | undefined): "PASSED" | "FAILED" | "TODO" {
  return result === "passed" ? "PASSED" : result === "failed" ? "FAILED" : "TODO";
}

/** Xray Cloud. The credentials are only ever sent to the configured base URL. */
export function createXray(settings: TestManagementSettings, env: NodeJS.ProcessEnv = process.env, fetchImpl: FetchLike = fetch): TestManager {
  let token: string | undefined;

  async function authenticate() {
    const credentials = xrayCredentials(settings, env);
    if (!credentials) throw new Error(`Xray credentials are missing. ${xrayCredentialHint(settings)}`);
    const response = await fetchImpl(`${settings.baseUrl}/api/v2/authenticate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: credentials.id, client_secret: credentials.secret }),
    });
    if (!response.ok) throw new Error(`Xray did not accept the API key (${response.status}). ${xrayCredentialHint(settings)}`);
    token = String(await response.json());
    return token;
  }

  async function call(path: string, body: unknown, retried = false): Promise<any> {
    const bearer = token ?? (await authenticate());
    const response = await fetchImpl(`${settings.baseUrl}${path}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` }, body: JSON.stringify(body) });
    if (response.status === 401 && !retried) {
      token = undefined;
      return call(path, body, true);
    }
    const text = await response.text();
    if (!response.ok) throw new Error(`Xray ${response.status} on ${path}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : {};
  }

  return {
    label: "Xray",

    async createTests(plan, project) {
      const keys: Record<string, string> = {};
      for (const item of plan.cases) {
        if (item.testKey) {
          keys[item.id] = item.testKey;
          continue;
        }
        const body = await call("/api/v2/graphql", {
          query: createTestMutation,
          variables: {
            steps: item.steps.map((step) => ({ action: step.action, data: item.data.summary.slice(0, 500), result: step.expected })),
            jira: { fields: { summary: `[${item.id}] ${item.title}`.slice(0, 250), project: { key: project }, labels: ["engineering-agent", item.automation === "manual" ? "manual" : "automated"], description: describe(item) } },
          },
        });
        if (body.errors?.length) throw new Error(`Xray could not create ${item.id}: ${String(body.errors[0]?.message ?? "").slice(0, 300)}`);
        const key = body.data?.createTest?.test?.jira?.key;
        if (!key) throw new Error(`Xray created ${item.id} but did not say its key.`);
        keys[item.id] = String(key);
      }
      return keys;
    },

    async importResults(input) {
      const body = await call("/api/v2/import/execution", {
        ...(input.executionKey ? { testExecutionKey: input.executionKey } : {}),
        info: { project: input.project, summary: input.summary, description: input.description },
        tests: input.results.map((item) => ({ testKey: item.testKey, status: item.status, comment: item.comment.slice(0, 1000) })),
      });
      const key = body.key ?? input.executionKey;
      if (!key) throw new Error("Xray imported the results but did not name the Test Execution.");
      return { key: String(key) };
    },
  };
}

function describe(item: TestCase) {
  return [`Criterion ${item.criterion} · ${item.kind} · ${item.priority} priority · ${item.automation}`, item.preconditions.length ? `Preconditions: ${item.preconditions.join("; ")}` : "", item.scenario ? `Data scenario: ${item.scenario}` : "", item.data.summary ? `Data: ${item.data.summary}` : "", aiCredit.on() ? "Designed by the engineering agent." : ""].filter(Boolean).join("\n");
}
