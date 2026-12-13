import { masking } from "./masking.js";
import { recording } from "./recording.js";
import type { AccountCredential, AgentAccount } from "../../platform/config/accounts.js";
import { AgentLaunchResult, AgentRunSnapshot, AgentRuntime, Application, EffortLevel, Phase } from "../../types.js";
import { followUpClaude, launchClaude, waitForClaudeRun } from "./claude.js";
import { followUp, launchCursorAgent, usesLocalWorkspace, waitForRun } from "./cursor-cloud.js";
import { followUpLocal, launchLocal, waitForLocalRun } from "./cursor-local.js";

export type EngineId = AgentAccount["engine"];

/** How the orchestrator starts and follows agent runs. Each engine supplies these four. */
export interface AgentRunners {
  engine: EngineId;
  launch: (app: Application, prompt: string, phase: Phase) => Promise<AgentLaunchResult>;
  followUp: (agentId: string, prompt: string, phase?: Phase) => Promise<{ agentId: string; runId: string }>;
  /** Tells the runners which application the run is for, so the agent gets that application's skills. */
  useApplication?: (app: Application) => void;
  waitForRun: (agentId: string, runId: string) => Promise<AgentRunSnapshot>;
  /** How the engine signs in, such as "Claude subscription", for the run log. */
  auth?: string;
  /** The configured account, saved with the run history. */
  account?: { id: string; email: string };
  /**
   * The same agent working in another folder, such as a run's own worktrees. readable lists folders outside it the
   * agent may still read, where the engine can restrict that. Absent on engines that cannot move.
   */
  inWorkspace?: (root: string, readable?: string[]) => AgentRunners;
}

function buildRunners(
  account: AgentAccount,
  credential: AccountCredential,
  workspaceRoot: string,
  runtime: AgentRuntime,
  agentName = "engineering-agent",
  readable: string[] = [],
  effort?: EffortLevel,
  skillPlugins: string[] = []
): AgentRunners {
  // The application's skill plugins. A run says which application it is for (useApplication); a session that was
  // started earlier keeps the plugins it started with, so a follow-up sees the same skills.
  let plugins = skillPlugins;
  const sessionPlugins = new Map<string, string[]>();
  const inWorkspace = (root: string, extra: string[] = []) => agentRunners(account, credential, root, runtime, agentName, extra, effort, plugins);
  if (account.engine === "claude") {
    if (runtime === "cloud") {
      throw new Error(`${account.id} uses the Claude engine, which runs on this machine. Drop --cloud, or pick a Cursor account.`);
    }
    return {
      engine: "claude",
      auth: credential.label,
      account: { id: account.id, email: account.email },
      useApplication: (app) => void (plugins = app.skillPlugins ?? []),
      launch: async (app, prompt, phase) => {
        const launched = await launchClaude(prompt, phase, credential, workspaceRoot, readable, effort, app.skillPlugins ?? plugins);
        sessionPlugins.set(launched.agentId, app.skillPlugins ?? plugins);
        return launched;
      },
      followUp: (agentId, prompt, phase) => followUpClaude(agentId, prompt, credential, workspaceRoot, phase, readable, effort, sessionPlugins.get(agentId) ?? plugins),
      inWorkspace,
      waitForRun: (agentId, runId) => waitForClaudeRun(agentId, runId),
    };
  }
  const apiKey = credential.value;
  return {
    engine: "cursor",
    account: { id: account.id, email: account.email },
    auth: credential.label,
    inWorkspace,
    launch: (app, prompt, phase) =>
      usesLocalWorkspace(app.execution, runtime)
        ? launchLocal(prompt, phase, apiKey, workspaceRoot, agentName)
        : launchCursorAgent(app, prompt, phase, apiKey),
    followUp: (agentId, prompt, phase) =>
      agentId.startsWith("bc-")
        ? followUp(agentId, prompt, apiKey)
        : followUpLocal(agentId, prompt, apiKey, workspaceRoot, phase, agentName),
    waitForRun: (agentId, runId) =>
      agentId.startsWith("bc-") ? waitForRun(agentId, runId, apiKey) : waitForLocalRun(agentId, runId, workspaceRoot),
  };
}

/** The agent for an account. Everything it finishes is recorded against the account, so use can be counted and warned about. */
export function agentRunners(
  account: AgentAccount,
  credential: AccountCredential,
  workspaceRoot: string,
  runtime: AgentRuntime,
  agentName = "engineering-agent",
  readable: string[] = [],
  effort?: EffortLevel,
  skillPlugins: string[] = []
): AgentRunners {
  // Masking is outermost: what the agent is sent is cleaned first, then recorded and run.
  return masking(recording(buildRunners(account, credential, workspaceRoot, runtime, agentName, readable, effort, skillPlugins), { id: account.id, engine: account.engine }));
}
