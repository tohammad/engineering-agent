import dns from "node:dns";
import { phaseIsReadOnly } from "../../platform/run/phases.js";
import { AgentRuntime, Application, AgentLaunchResult, AgentRunSnapshot, Phase } from "../../types.js";

dns.setDefaultResultOrder("ipv4first");

const cursorApi = "https://api.cursor.com/v1/agents";
const terminal = new Set(["FINISHED", "ERROR", "CANCELLED", "EXPIRED"]);

function authHeader(apiKey: string) {
  return `Basic ${Buffer.from(`${apiKey}:`).toString("base64")}`;
}

export function describeFetchFailure(error: unknown) {
  if (!(error instanceof Error)) return `Cursor API request failed: ${String(error)}`;
  const cause = error.cause;
  if (cause instanceof Error) {
    const code = "code" in cause && cause.code ? ` (${String(cause.code)})` : "";
    return `Cursor API request failed: ${cause.message}${code}`;
  }
  return `Cursor API request failed: ${error.message}`;
}

function transientNetworkError(error: unknown) {
  if (!(error instanceof TypeError)) return false;
  const cause = error.cause;
  const code = cause && typeof cause === "object" && "code" in cause ? String(cause.code) : "";
  return code === "" || /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|UND_ERR_/.test(code);
}

async function cursor(apiKey: string, path: string, init: RequestInit = {}) {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(`${cursorApi}${path}`, {
        ...init,
        headers: {
          Authorization: authHeader(apiKey),
          "Content-Type": "application/json",
          ...(init.headers ?? {}),
        },
      });
      if (!response.ok) {
        const text = await response.text();
        throw new Error(explainCursorFailure(response.status, text));
      }
      return response.json();
    } catch (error) {
      if (error instanceof Error && error.message.startsWith("Cursor ")) throw error;
      last = error;
      if (attempt === 3 || !transientNetworkError(error)) break;
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
  throw new Error(describeFetchFailure(last));
}

export function usesLocalWorkspace(execution: Application["execution"], runtime: AgentRuntime = "auto") {
  if (runtime === "local") return true;
  if (runtime === "cloud") return false;
  return execution === "local";
}

export function runFailure(snapshot: AgentRunSnapshot, agentId?: string) {
  const page = agentId && !agentId.startsWith("claude-") ? ` https://cursor.com/agents/${agentId}` : "";
  const engine = agentId?.startsWith("claude-") ? "Claude" : "Cursor";
  const detail = [snapshot.result, snapshot.message].map((item) => item?.trim()).filter(Boolean).join(" ");
  if (!detail) {
    const fields = snapshot.fields?.length ? ` Response fields: ${snapshot.fields.join(", ")}.` : "";
    return `${engine} run ${snapshot.id} ended ${snapshot.status}. ${engine} returned no error text.${fields}${page ? ` Open the agent page for the failure.${page}` : ""}`;
  }
  return `${engine} run ${snapshot.id} ended ${snapshot.status}. ${detail}${page}`;
}

export function connectionStalled(snapshot: AgentRunSnapshot) {
  return /connection stalled/i.test(`${snapshot.message ?? ""}\n${snapshot.result ?? ""}`);
}

export function reposForLaunch(app: Application) {
  if (app.repositories.length === 0) return undefined;
  return app.repositories.map((repo) => ({ url: repo.url, startingRef: repo.baseBranch || app.default_branch }));
}

function explainCursorFailure(status: number, text: string) {
  try {
    const body = JSON.parse(text) as { error?: { code?: string; message?: string } };
    const message = body.error?.message ?? "";
    if (status === 400 && body.error?.code === "repository_access") {
      return `Cursor cannot access a repository. Connect the source control host for this Cursor account at cursor.com/dashboard → Integrations, then re-run. ${message}`;
    }
  } catch {
    // The body is not JSON. Fall through to the raw response.
  }
  return `Cursor API ${status}: ${text}`;
}

export async function launchCursorAgent(app: Application, prompt: string, phase: Phase, apiKey: string): Promise<AgentLaunchResult> {
  const body: Record<string, unknown> = {
    name: `${app.id} ${phase}`.slice(0, 100),
    prompt: { text: prompt },
    mode: phaseIsReadOnly(phase) ? "plan" : "agent",
    autoCreatePR: false,
  };
  const repos = reposForLaunch(app);
  if (repos) body.repos = repos;

  const created = await cursor(apiKey, "", { method: "POST", body: JSON.stringify(body) });
  return {
    agentId: created.agent.id,
    runId: created.run?.id ?? created.agent.latestRunId,
    url: created.agent.url,
  };
}

export async function followUp(agentId: string, prompt: string, apiKey: string): Promise<AgentLaunchResult> {
  const created = await cursor(apiKey, `/${agentId}/runs`, {
    method: "POST",
    body: JSON.stringify({ prompt: { text: prompt }, mode: "agent" }),
  });
  return { agentId, runId: created.run.id };
}

export async function waitForRun(agentId: string, runId: string, apiKey: string): Promise<AgentRunSnapshot> {
  const timeout = Number(process.env.AGENT_WAIT_TIMEOUT_MS ?? 7_200_000);
  const interval = Number(process.env.AGENT_POLL_INTERVAL_MS ?? 15_000);
  const deadline = Date.now() + timeout;

  while (Date.now() < deadline) {
    const run = normalizeRun((await cursor(apiKey, `/${agentId}/runs/${runId}`)) as Record<string, unknown>);
    // Cursor does not report tokens for a cloud agent, so the run is counted and nothing more.
    if (terminal.has(run.status)) return { ...run, usage: { models: {}, unmetered: true, ...(/error|fail/i.test(run.status) ? { failed: true } : {}) } };
    await new Promise((resolve) => setTimeout(resolve, interval));
  }

  throw new Error(`Timed out waiting for Cursor run ${runId} on agent ${agentId}.`);
}

function normalizeRun(raw: Record<string, unknown>): AgentRunSnapshot {
  const error = raw.error;
  let message = typeof raw.message === "string" ? raw.message : "";
  if (!message && typeof error === "string") message = error;
  if (!message && error && typeof error === "object" && "message" in error) {
    message = String((error as { message?: unknown }).message ?? "");
  }
  return {
    id: String(raw.id ?? ""),
    status: String(raw.status ?? ""),
    result: typeof raw.result === "string" ? raw.result : undefined,
    message: message || undefined,
    fields: Object.keys(raw),
    git: raw.git as AgentRunSnapshot["git"],
  };
}
