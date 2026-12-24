import path from "node:path";
import { accountCredential, resolveAccount } from "./platform/config/accounts.js";
import { loadEnv } from "./platform/config/env.js";
import { AgentConfig, issueKeyExample, issueKeyRegExp, loadConfig } from "./platform/config/index.js";
import type { ParseOptions } from "./interfaces/cli/args.js";
import { OrchestratorDeps } from "./pipeline/core/orchestrator.js";
import { agentRunners } from "./connectors/engines/index.js";
import { openHistoryStore, type RunHistoryStore } from "./platform/history/index.js";
import { createTracker, trackerForApplication } from "./connectors/trackers/index.js";
import { isIsolated } from "./platform/usercredentials/actor.js";
import { openDraftStore, type DraftStore } from "./features/epics/store.js";
import { notifier } from "./platform/notify/notifier.js";
import { usageRecorder } from "./platform/usage/recorder.js";
import { openUsageStore, type UsageStore } from "./platform/usage/store.js";
import { openScenarioStore, seedScenarios, type ScenarioStore } from "./pipeline/scenarios/index.js";
import { IssueTracker } from "./connectors/trackers/types.js";
import { CliOptions } from "./types.js";

export interface Runtime {
  config: AgentConfig;
  tracker: IssueTracker;
  /** Issue key rules for the argument parsers. */
  keys: ParseOptions;
  /** The shared test data catalogue, once opened. Set by the server and the CLI. */
  scenarios?: ScenarioStore;
  /** The shared drafts of stories planned from documents. Opened by openDrafts. */
  drafts?: DraftStore;
  /** The record of what agents used. Opened by openUsage; a command line tool opens its own when it first needs one. */
  usage?: UsageStore;
}

/** Loads backend/.env and the config folder, and builds the tracker. Every entry point starts here. */
export function bootstrap(): Runtime {
  loadEnv();
  const config = loadConfig();
  // What agents use is recorded from here on; the store opens when the first call finishes.
  usageRecorder.configure({ history: config.history, stateDir: config.paths.stateDir, retainDays: config.usage.retainDays });
  notifier.configure(config.notifications, config.product.name, path.join(config.paths.stateDir, "notify-held.json"));
  return {
    config,
    tracker: createTracker(config.tracker),
    keys: { keyPattern: issueKeyRegExp(config), keyExample: issueKeyExample(config) },
  };
}

export function orchestratorDeps(
  runtime: Runtime,
  options: CliOptions,
  log?: (message: string) => void,
  history?: RunHistoryStore | null
): OrchestratorDeps {
  const { config } = runtime;
  // With single sign-on the shared client is never used: the person who started the run acts with their own Jira key (or is told to add one).
  const tracker = isIsolated() ? trackerForApplication(config.tracker, undefined, runtime.tracker) : runtime.tracker;
  const account = resolveAccount(config, options.account);
  // Plan mode starts no agent, so it needs no credential.
  const credential = options.planOnly ? { variable: account.apiKeyEnv, value: "", label: "" } : accountCredential(account);
  return {
    config,
    tracker,
    agent: agentRunners(account, credential, config.paths.workspaceRoot, options.runtime, config.product.slug, [], options.effort),
    // A second opinion comes from another account, which may use the other engine. It always runs on this machine.
    reviewerFor: (accountId) => {
      const other = resolveAccount(config, accountId);
      return agentRunners(other, accountCredential(other), config.paths.workspaceRoot, "auto", config.product.slug);
    },
    history: history ?? undefined,
    scenarios: runtime.scenarios,
    log,
  };
}

export { openHistoryStore };

/** Opens the shared test data catalogue and adds the application policy's starting scenarios to it. */
export async function openScenarios(runtime: Runtime) {
  const store = await openScenarioStore(runtime.config.history, runtime.config.paths.stateDir);
  const added = await seedScenarios(store, runtime.config.applications.filter((app) => app.enabled));
  runtime.scenarios = store;
  return { store, added };
}

/** Opens the shared drafts of stories planned from documents, in the run history database. */
export async function openDrafts(runtime: Runtime) {
  const store = await openDraftStore(runtime.config.history, runtime.config.paths.stateDir);
  runtime.drafts = store;
  return store;
}

/** Opens the record of what agents used, and has the recorder share it. */
export async function openUsage(runtime: Runtime) {
  const store = await openUsageStore(runtime.config.history, runtime.config.paths.stateDir);
  await store.prune(new Date(Date.now() - runtime.config.usage.retainDays * 86_400_000)).catch(() => undefined);
  runtime.usage = store;
  usageRecorder.useStore(store);
  return store;
}

/** The agent that reads pull requests: an account's engine, working in the workspace. */
export function reviewAgent(runtime: Runtime, accountId?: string) {
  const account = resolveAccount(runtime.config, accountId);
  return agentRunners(account, accountCredential(account), runtime.config.paths.workspaceRoot, "auto", runtime.config.product.slug);
}
