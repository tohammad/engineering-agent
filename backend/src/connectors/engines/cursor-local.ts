import "../../polyfills.js";
import { Agent, CursorAgentError, SqliteLocalAgentStore } from "@cursor/sdk";
import type { Run, RunResult, SDKAgent, SDKMessage } from "@cursor/sdk";
import { phaseIsReadOnly } from "../../platform/run/phases.js";
import { runEvents } from "../../platform/run/events.js";
import { writeRunOutput } from "../../platform/run/output.js";
import { AgentLaunchResult, AgentRunSnapshot, Phase } from "../../types.js";

const agents = new Map<string, SDKAgent>();
const runs = new Map<string, Run>();

function modelId() {
  return process.env.CURSOR_MODEL?.trim() || "composer-2.5";
}

function localOptions(apiKey: string, cwd: string, name: string) {
  return {
    apiKey,
    model: { id: modelId() },
    local: { cwd },
    name,
  };
}

async function openAgent(apiKey: string, cwd: string, name: string, agentId?: string) {
  if (agentId) {
    const cached = agents.get(agentId);
    if (cached) return cached;
  }
  try {
    const agent = agentId
      ? await Agent.resume(agentId, localOptions(apiKey, cwd, name))
      : await Agent.create(localOptions(apiKey, cwd, name));
    agents.set(agent.agentId, agent);
    return agent;
  } catch (error) {
    if (error instanceof CursorAgentError) {
      throw new Error(`Local Cursor agent did not start. ${error.message}`);
    }
    throw error;
  }
}

function snapshotFromResult(result: Pick<RunResult, "id" | "status" | "result" | "git"> & { durationMs?: number }, message?: string): AgentRunSnapshot {
  const status = result.status === "finished" ? "FINISHED" : result.status === "cancelled" ? "CANCELLED" : "ERROR";
  return {
    id: result.id,
    status,
    // Cursor does not tell the agent how many tokens a run used, so it is counted as a run, with how long it took.
    usage: { models: {}, unmetered: true, ...(result.durationMs !== undefined ? { durationMs: result.durationMs } : {}), ...(status === "ERROR" ? { failed: true } : {}) },
    result: result.result,
    message,
    git: result.git
      ? {
          branches: result.git.branches.map((branch) => ({
            repoUrl: branch.repoUrl,
            branch: branch.branch,
            prUrl: branch.prUrl,
          })),
        }
      : undefined,
  };
}

function streamFailure(event: SDKMessage) {
  if (event.type === "status" && event.status === "ERROR" && event.message?.trim()) return event.message.trim();
  if (event.type === "tool_call" && event.status === "error") {
    const detail = typeof event.result === "string" ? event.result : event.result == null ? "" : JSON.stringify(event.result);
    return `Tool ${event.name} failed. ${detail}`.trim();
  }
  return undefined;
}

export function localRunMessage(result: string | undefined, notes: string[]) {
  return [result, ...notes].map((item) => item?.trim()).filter(Boolean).join("\n");
}

async function storedRunError(agentId: string, runId: string, cwd: string) {
  const store = await SqliteLocalAgentStore.open({ workspaceRef: cwd });
  try {
    const record = await store.runs.get({ agentId, runId });
    return record?.error?.trim() || undefined;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `Local run error was not readable. ${message}`;
  } finally {
    await store.dispose();
  }
}

function writeStreamEvent(event: SDKMessage, notes: string[]) {
  const failure = streamFailure(event);
  if (failure) {
    notes.push(failure);
    writeRunOutput(`\n${failure}\n`);
  }
  const events = runEvents();
  if (event.type === "assistant") {
    for (const block of event.message.content) {
      if (block.type === "text" && block.text) {
        writeRunOutput(block.text);
        events?.agentText(block.text);
      }
    }
    return;
  }
  if (event.type === "tool_call" && event.status === "running") {
    writeRunOutput(`\n[${event.name}]\n`);
    events?.toolStart(event.call_id, event.name, event.args);
  } else if (event.type === "tool_call") {
    events?.toolEnd(event.call_id, event.status === "completed", event.result);
  }
}

async function send(agent: SDKAgent, prompt: string, phase: Phase): Promise<AgentLaunchResult> {
  const run = await agent.send(prompt, {
    mode: phaseIsReadOnly(phase) ? "plan" : "agent",
    local: { force: true },
  });
  runs.set(run.id, run);
  console.log(`Local Cursor agent ${agent.agentId}, run ${run.id}.`);
  return { agentId: agent.agentId, runId: run.id };
}

export async function launchLocal(prompt: string, phase: Phase, apiKey: string, cwd: string, name = "engineering-agent"): Promise<AgentLaunchResult> {
  const agent = await openAgent(apiKey, cwd, name);
  return send(agent, prompt, phase);
}

export async function followUpLocal(
  agentId: string,
  prompt: string,
  apiKey: string,
  cwd: string,
  phase: Phase = "development",
  name = "engineering-agent"
) {
  const agent = await openAgent(apiKey, cwd, name, agentId);
  return send(agent, prompt, phase);
}

export async function waitForLocalRun(agentId: string, runId: string, cwd: string): Promise<AgentRunSnapshot> {
  const run = runs.get(runId) ?? (await Agent.getRun(runId, { runtime: "local", cwd }));
  if (!runs.has(runId)) runs.set(run.id, run);
  const notes: string[] = [];
  try {
    if (run.supports("stream")) {
      for await (const event of run.stream()) writeStreamEvent(event, notes);
    }
  } catch (error) {
    notes.push(error instanceof Error ? error.message : String(error));
  }
  if (run.supports("wait")) {
    const result = await run.wait();
    if (result.result) writeRunOutput("\n");
    if (result.status === "error" && !result.result?.trim()) {
      const stored = await storedRunError(agentId, run.id || runId, cwd);
      if (stored && !notes.includes(stored)) notes.push(stored);
    }
    const message = localRunMessage(undefined, notes);
    return snapshotFromResult(result, message || undefined);
  }
  const status = run.status === "running" ? "error" : run.status;
  return snapshotFromResult({ id: run.id || runId, status, result: run.result, git: run.git, durationMs: run.durationMs }, localRunMessage(undefined, notes) || undefined);
}
