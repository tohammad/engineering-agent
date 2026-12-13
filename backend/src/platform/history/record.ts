import type { Application, RunBrief, RunState, Story } from "../../types.js";
import type { RunEvent } from "../run/events.js";
import type { RunHistoryAccount, RunHistoryRecord, RunHistoryStatus, RunHistoryStory } from "./types.js";

export interface HistoryStorySource extends Story {
  requirement?: string;
  acceptanceCriteria?: string[];
  publishedKey?: string;
}

export function buildRunHistory(input: {
  state: RunState;
  stories: HistoryStorySource[];
  context: Story[];
  app: Pick<Application, "id" | "name">;
  account: RunHistoryAccount;
  execution: "local" | "cloud";
  attempt: number;
  status: RunHistoryStatus;
  error?: string;
  events: RunEvent[];
  now?: string;
}): RunHistoryRecord {
  const now = input.now ?? new Date().toISOString();
  const report = [...input.events].reverse().find((event) => event.type === "report");
  const finished = input.status === "completed" || input.status === "failed";
  return {
    runKey: input.state.storyKey,
    attempt: input.attempt,
    status: input.status,
    startedAt: now,
    updatedAt: now,
    ...(finished ? { finishedAt: now } : {}),
    account: {
      id: input.account.id || "unknown",
      email: input.account.email,
      engine: input.account.engine,
      profile: input.account.profile,
    },
    execution: input.execution,
    applicationId: input.app.id,
    applicationName: input.app.name,
    mode: input.state.mode ?? "",
    ...(input.state.tools ? { tools: input.state.tools } : {}),
    branch: input.state.branch ?? "",
    base: input.state.base ?? "",
    stories: input.stories.map(storySnapshot),
    context: input.context.map((story) => ({
      key: story.key,
      summary: story.summary,
      description: story.description,
    })),
    ...(input.state.brief ? { brief: briefSnapshot(input.state.brief) } : {}),
    filesChanged: filesFromEvents(input.events),
    implementationSummary: report?.type === "report" ? report.summary : "",
    testsAdded: report?.type === "report" ? report.testsAdded : [],
    testsExecuted: report?.type === "report" ? report.testsExecuted : [],
    testResults: report?.type === "report" ? report.testResults : "",
    remainingRisks: report?.type === "report" ? report.risks : [],
    completedPhases: [...input.state.completedPhases],
    ...(input.state.pendingGate ? { pendingGate: input.state.pendingGate } : {}),
    subtasks: input.state.subtasks ?? {},
    ...(input.state.storySubtasks ? { storySubtasks: input.state.storySubtasks } : {}),
    pullRequests: input.state.pullRequests ?? [],
    ...(input.state.integration ? { integration: input.state.integration } : {}),
    ...(input.error ? { error: input.error } : {}),
    ...(input.state.launch?.startedBy ? { owner: input.state.launch.startedBy.trim().toLowerCase() } : {}),
  };
}

/** Paths the agent reported, plus files it edited or wrote. */
export function filesFromEvents(events: RunEvent[]) {
  const files = new Set<string>();
  for (const event of events) {
    if (event.type === "report") {
      for (const file of event.filesChanged) if (file) files.add(file);
    }
    if (event.type === "tool_start" && (event.kind === "edit" || event.kind === "write") && event.target) {
      files.add(event.target);
    }
  }
  return [...files];
}

function storySnapshot(story: HistoryStorySource): RunHistoryStory {
  return {
    key: story.key,
    summary: story.summary,
    description: story.description,
    projectKey: story.projectKey,
    local: Boolean(story.local),
    ...(story.storyId ? { storyId: story.storyId } : {}),
    ...(story.publishedKey ? { publishedKey: story.publishedKey } : {}),
    ...(story.requirement ? { requirement: story.requirement } : {}),
    ...(story.acceptanceCriteria?.length ? { acceptanceCriteria: [...story.acceptanceCriteria] } : {}),
  };
}

function briefSnapshot(brief: RunBrief): RunBrief {
  return {
    notes: brief.notes,
    attachments: brief.attachments.map((file) => ({ ...file })),
    files: brief.files.map((file) => ({ ...file })),
  };
}
