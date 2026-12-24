import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AgentConfig, loadConfig } from "../src/platform/config/index.js";
import type { OrchestratorDeps, TrackerDeps } from "../src/pipeline/core/orchestrator.js";
import type { AgentRunners } from "../src/connectors/engines/index.js";
import { Story } from "../src/types.js";

export const jiraSite = "https://example.atlassian.net";

export const fixtureConfigDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "config");

/** The product's own config folder, read without the caller's environment. */
export function shippedConfig(env: NodeJS.ProcessEnv = {}) {
  return loadConfig({ env: { JIRA_BASE_URL: jiraSite, ...env } });
}

/** A test installation (test/fixtures/config) with the product's shipped workflow. */
export function testConfig(env: NodeJS.ProcessEnv = {}): AgentConfig {
  const config = loadConfig({ configDir: fixtureConfigDir, env: { JIRA_BASE_URL: jiraSite, ...env } });
  return { ...config, workflowConfig: shippedConfig(env).workflowConfig };
}

/** The test installation, with the workspace and run state in a temporary folder. */
export function workspaceConfig(prefix = "agent-workspace-") {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const config = testConfig({ AGENT_WORKSPACE: workspace });
  const paths = { ...config.paths, stateDir: path.join(workspace, ".agent-runs") };
  return {
    workspace,
    config: { ...config, paths } satisfies AgentConfig,
    cleanup: () => fs.rmSync(workspace, { recursive: true, force: true }),
  };
}

export function story(key: string, fields: Partial<Story> = {}): Story {
  return {
    key,
    summary: fields.summary ?? `Story ${key}`,
    description: fields.description ?? "",
    projectKey: key.split("-")[0],
    comments: fields.comments ?? [],
    ...(fields.labels ? { labels: fields.labels } : {}),
    ...(fields.fields ? { fields: fields.fields } : {}),
    ...(fields.missingFields ? { missingFields: fields.missingFields } : {}),
    subtasks: fields.subtasks ?? [],
  };
}

export function stageSubtasks(prefix = "ACME") {
  return [
    { key: `${prefix}-1`, summary: "Impact Analysis", status: "To Do" },
    { key: `${prefix}-2`, summary: "Development", status: "To Do" },
    { key: `${prefix}-3`, summary: "Developer Testing", status: "To Do" },
  ];
}

export function fakeTracker(stories: Story | Story[], overrides: Partial<TrackerDeps> = {}): TrackerDeps {
  const list = Array.isArray(stories) ? stories : [stories];
  return {
    label: "Jira",
    browseUrl: (key) => `${jiraSite}/browse/${key}`,
    getStory: async (key) => list.find((item) => item.key === key) ?? list[0],
    createSubtask: async () => ({ key: "ACME-9" }),
    addComment: async () => {},
    transitionTo: async () => {},
    ...overrides,
  };
}

export function fakeAgent(overrides: Partial<AgentRunners> = {}): AgentRunners {
  return {
    engine: "cursor",
    launch: async () => {
      throw new Error("launch was not expected");
    },
    followUp: async () => {
      throw new Error("follow-up was not expected");
    },
    waitForRun: async () => {
      throw new Error("run wait was not expected");
    },
    ...overrides,
  };
}

export function deps(config: AgentConfig, fields: Partial<OrchestratorDeps> & Pick<OrchestratorDeps, "tracker">): OrchestratorDeps {
  return { config, agent: fakeAgent(), log: () => {}, ...fields };
}

/** Runs fn with the named environment variables removed, then restores them. */
export async function withoutEnv<T>(names: string[], fn: () => T | Promise<T>) {
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  try {
    return await fn();
  } finally {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
