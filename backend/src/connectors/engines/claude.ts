import { randomUUID } from "node:crypto";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { EffortLevel, Options, SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { PlanWindow } from "../../platform/usage/types.js";
import { claudeOAuthTokenEnv, type AccountCredential } from "../../platform/config/accounts.js";
import { withoutServiceSecrets } from "../../platform/config/env.js";
import { stageRouting } from "../../platform/engines/routing.js";
import { aiCredit } from "../../platform/config/credit.js";
import { phaseIsReadOnly } from "../../platform/run/phases.js";
import { runEvents } from "../../platform/run/events.js";
import { currentRunStop, RunCancelled, writeRunOutput } from "../../platform/run/output.js";
import { AgentLaunchResult, AgentRunSnapshot, AgentUsage, Phase } from "../../types.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

export const claudeAgentPrefix = "claude-";

const runs = new Map<string, Promise<AgentRunSnapshot>>();

const readTools = ["Read", "Glob", "Grep", "Bash", "TodoWrite", "Task", "Agent", "WebFetch", "WebSearch"];
const writeTools = ["Edit", "Write", "NotebookEdit"];
// A pull request is written by someone else, so reading it gets no network, no web, and only read-only git.
const reportTools = ["Read", "Glob", "Grep", "TodoWrite", "Task", "Agent", "Bash(git show:*)", "Bash(git log:*)", "Bash(git grep:*)", "Bash(git diff:*)", "Bash(git ls-tree:*)", "Bash(git cat-file:*)", "Bash(git blame:*)"];

export function claudeModel(env: NodeJS.ProcessEnv = process.env) {
  return env.CLAUDE_MODEL?.trim() || "claude-opus-5-5";
}

export function skillsEnabled(env: NodeJS.ProcessEnv = process.env) {
  return (env.CLAUDE_SKILLS ?? "on").trim().toLowerCase() !== "off";
}

export function claudeEffort(env: NodeJS.ProcessEnv = process.env): EffortLevel {
  const value = env.CLAUDE_EFFORT?.trim();
  return value === "low" || value === "medium" || value === "high" || value === "xhigh" || value === "max" ? value : "high";
}

// Impact analysis must not change product code, so it gets no editing tools.
// dontAsk denies every tool that is not listed, because nobody is there to approve a prompt.
/**
 * The agent's environment with exactly one Claude credential. An empty ANTHROPIC_API_KEY left in the
 * environment would otherwise be tried before the subscription token.
 */
export function claudeEnv(credential: AccountCredential, base: NodeJS.ProcessEnv = actorEnv()) {
  const env: Record<string, string | undefined> = withoutServiceSecrets(base);
  delete env.ANTHROPIC_API_KEY;
  delete env[claudeOAuthTokenEnv];
  env[credential.variable] = credential.value;
  return env;
}

export function claudeOptions(phase: Phase, credential: AccountCredential, cwd: string, session: { id: string; resume: boolean }, readable: string[] = [], effort?: EffortLevel, plugins: string[] = [], env: NodeJS.ProcessEnv = actorEnv()): Options {
  return {
    cwd,
    // The stage may have its own model (agent.yaml, or the console); otherwise the installation's.
    model: stageRouting.modelFor(phase) ?? claudeModel(),
    // A run may ask for its own effort (--effort); without it the installation's CLAUDE_EFFORT applies.
    effort: effort ?? stageRouting.effortFor(phase) ?? claudeEffort(),
    permissionMode: "dontAsk",
    allowedTools: phase === "pr_report" ? reportTools : phaseIsReadOnly(phase) ? readTools : [...readTools, ...writeTools],
    disallowedTools: phaseIsReadOnly(phase) ? writeTools : [],
    systemPrompt: { type: "preset", preset: "claude_code" },
    settingSources: ["project"],
    // agent.yaml credit_ai: false. Claude Code adds a co-author line to commits and a "generated with" line to pull requests unless told not to.
    ...(aiCredit.on() ? {} : { settings: { attribution: { commit: "", pr: "", sessionUrl: false } } }),
    // Skills: the ones in a repository's .claude/skills (through the project settings above) and the application's own
    // plugin (its language and framework skills). CLAUDE_SKILLS=off turns them all off.
    ...(skillsEnabled(env) ? { skills: "all" as const } : {}),
    ...(plugins.length && skillsEnabled(env) ? { plugins: plugins.map((path) => ({ type: "local" as const, path })) } : {}),
    env: claudeEnv(credential, env),
    // Folders outside the working directory the agent may read, such as the attachments of a run in a worktree.
    ...(readable.length ? { additionalDirectories: readable } : {}),
    ...(session.resume ? { resume: session.id } : { sessionId: session.id }),
  };
}

function sessionId(agentId: string) {
  return agentId.slice(claudeAgentPrefix.length);
}

// Sub-agent messages are left out of the output and the timeline; the Task call that started them stands for them.
function writeMessage(message: SDKMessage) {
  if ((message.type === "assistant" || message.type === "user") && message.parent_tool_use_id) return;
  const events = runEvents();
  if (message.type === "assistant") {
    for (const block of message.message.content) {
      if (block.type === "text" && block.text) {
        writeRunOutput(block.text);
        events?.agentText(block.text);
      }
      if (block.type === "tool_use") {
        writeRunOutput(`\n[${block.name}]\n`);
        events?.toolStart(block.id, block.name, block.input);
      }
    }
  }
  if (message.type === "user" && events && Array.isArray(message.message.content)) {
    for (const block of message.message.content) {
      if (typeof block === "object" && block.type === "tool_result") events.toolEnd(block.tool_use_id, !block.is_error, block.content);
    }
  }
}

/** Plan windows from a rate limit event. The provider's figure is a fraction of the window or a percentage, so one at or under 1 is taken as a fraction. */
export function windowFromRateLimit(info: { status?: string; resetsAt?: number; rateLimitType?: string; utilization?: number }): PlanWindow {
  const resets = info.resetsAt === undefined ? undefined : new Date(info.resetsAt > 1e12 ? info.resetsAt : info.resetsAt * 1000).toISOString();
  const utilization = info.utilization === undefined ? undefined : Math.max(0, Math.min(100, info.utilization <= 1 ? info.utilization * 100 : info.utilization));
  return { type: info.rateLimitType ?? "unknown", ...(utilization !== undefined ? { utilization } : {}), ...(resets ? { resetsAt: resets } : {}), ...(info.status === "allowed" || info.status === "allowed_warning" || info.status === "rejected" ? { status: info.status } : {}) };
}

/** What the call used, from the result. The SDK's totals are for the whole session, so a resumed session's are running totals. */
export function usageFromResult(result: SDKResultMessage, sessionId: string, plan?: AgentUsage["plan"]): AgentUsage {
  const models: AgentUsage["models"] = {};
  for (const [name, item] of Object.entries(result.modelUsage ?? {})) {
    models[name] = { inputTokens: item.inputTokens ?? 0, outputTokens: item.outputTokens ?? 0, cacheReadTokens: item.cacheReadInputTokens ?? 0, cacheWriteTokens: item.cacheCreationInputTokens ?? 0, costUsd: item.costUSD ?? 0, webSearches: item.webSearchRequests ?? 0 };
  }
  return { sessionId, cumulative: true, models, costUsd: result.total_cost_usd, durationMs: result.duration_ms, ...(result.is_error || result.subtype !== "success" ? { failed: true } : {}), ...(plan && plan.windows.length ? { plan } : {}) };
}

export function snapshotFromResult(runId: string, result: SDKResultMessage | undefined, notes: string[], usage?: AgentUsage): AgentRunSnapshot {
  if (!result) {
    return { id: runId, status: "ERROR", message: notes.join("\n") || "Claude ended without a result.", ...(usage ? { usage } : {}) };
  }
  if (result.subtype === "success" && !result.is_error) {
    return { id: runId, status: "FINISHED", result: result.result, ...(usage ? { usage } : {}) };
  }
  const detail = result.subtype === "success" ? result.result : [result.subtype, ...result.errors].join(" ");
  return { id: runId, status: "ERROR", result: result.subtype === "success" ? result.result : undefined, message: [detail, ...notes].filter(Boolean).join("\n"), ...(usage ? { usage } : {}) };
}

const planWindowKeys = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet", "seven_day_oauth_apps"] as const;

/** The plan's own windows and its name, asked of the running session. Experimental in the SDK, so it is best effort: any failure is ignored. */
async function planFromSession(session: { usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: (options?: { skipBehaviors?: boolean }) => Promise<{ subscription_type: string | null; rate_limits_available: boolean; rate_limits: Record<string, { utilization: number | null; resets_at: string | null } | null | undefined> | null }> }): Promise<AgentUsage["plan"] | undefined> {
  try {
    const ask = session.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?.({ skipBehaviors: true });
    if (!ask) return undefined;
    const detail = await Promise.race([ask, new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 4000))]);
    if (!detail) return undefined;
    const windows: PlanWindow[] = [];
    if (detail.rate_limits_available && detail.rate_limits) {
      for (const key of planWindowKeys) {
        const item = detail.rate_limits[key];
        if (item && typeof item.utilization === "number") windows.push({ type: key, utilization: Math.max(0, Math.min(100, item.utilization)), ...(item.resets_at ? { resetsAt: item.resets_at } : {}) });
      }
    }
    return { ...(detail.subscription_type ? { subscription: detail.subscription_type } : {}), windows };
  } catch {
    return undefined;
  }
}

function start(prompt: string, phase: Phase, credential: AccountCredential, cwd: string, agentId: string, resume: boolean, readable: string[], effort?: EffortLevel, plugins: string[] = []): AgentLaunchResult {
  const runId = `claude-run-${randomUUID()}`;
  const stop = currentRunStop();
  const options = claudeOptions(phase, credential, cwd, { id: sessionId(agentId), resume }, readable, effort, plugins);
  const done = (async () => {
    const notes: string[] = [];
    let result: SDKResultMessage | undefined;
    let plan: AgentUsage["plan"];
    // What the provider says about a subscription plan's limits while the call runs.
    const seenWindows = new Map<string, PlanWindow>();
    try {
      const session = query({ prompt, options });
      const release = stop?.onStop(() => void session.interrupt().catch(() => undefined));
      try {
      for await (const message of session) {
        writeMessage(message);
        if (message.type === "rate_limit_event") {
          const window = windowFromRateLimit(message.rate_limit_info);
          seenWindows.set(window.type, window);
        }
        if (message.type === "result") {
          result = message;
          plan = await planFromSession(session as never);
        }
      }
      } finally {
        release?.();
      }
    } catch (error) {
      notes.push(error instanceof Error ? error.message : String(error));
    }
    if (stop?.stopped) throw new RunCancelled();
    writeRunOutput("\n");
    // The session's own readings are exact percentages; the events fill in what it did not give.
    const windows = [...(plan?.windows ?? []), ...[...seenWindows.values()].filter((item) => !(plan?.windows ?? []).some((known) => known.type === item.type))];
    return snapshotFromResult(runId, result, notes, result ? usageFromResult(result, sessionId(agentId), { ...(plan?.subscription ? { subscription: plan.subscription } : {}), windows }) : undefined);
  })();
  done.catch(() => undefined);
  runs.set(runId, done);
  console.log(`Claude agent ${agentId}, run ${runId} (${options.model}).`);
  return { agentId, runId };
}

export async function launchClaude(prompt: string, phase: Phase, credential: AccountCredential, cwd: string, readable: string[] = [], effort?: EffortLevel, plugins: string[] = []): Promise<AgentLaunchResult> {
  return start(prompt, phase, credential, cwd, `${claudeAgentPrefix}${randomUUID()}`, false, readable, effort, plugins);
}

export async function followUpClaude(agentId: string, prompt: string, credential: AccountCredential, cwd: string, phase: Phase = "development", readable: string[] = [], effort?: EffortLevel, plugins: string[] = []) {
  if (!agentId.startsWith(claudeAgentPrefix)) return launchClaude(prompt, phase, credential, cwd, readable, effort, plugins);
  return start(prompt, phase, credential, cwd, agentId, true, readable, effort, plugins);
}

export async function waitForClaudeRun(_agentId: string, runId: string): Promise<AgentRunSnapshot> {
  const run = runs.get(runId);
  // A run from an earlier process cannot be reattached. ERROR makes the orchestrator resume the session with a new run.
  if (!run) return { id: runId, status: "ERROR", message: "The Claude run belonged to an earlier process." };
  return run;
}
