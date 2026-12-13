import { buildRunHistory, saveRunHistory } from "../../platform/history/index.js";
import type { RunHistoryStatus } from "../../platform/history/types.js";
import { Story } from "../../types.js";

import { RunContext } from "./deps.js";
import { readRunEvents, RunEventLog } from "../../platform/run/events.js";
import { loadWrittenStory } from "./story-doc.js";

export async function remember(run: RunContext, events: RunEventLog, status: RunHistoryStatus, error?: string) {
  const store = run.deps.history;
  if (!store) return;
  try {
    const timeline = readRunEvents(run.config.paths.stateDir, run.state.storyKey).events;
    const record = buildRunHistory({
      state: run.state,
      stories: run.stories.map((story) => ({ ...story, ...writtenStoryFields(run, story) })),
      context: run.context,
      app: run.app,
      account: {
        id: run.deps.agent.account?.id ?? "",
        email: run.deps.agent.account?.email ?? "",
        engine: run.deps.agent.engine,
        profile: run.deps.agent.auth ?? "",
      },
      execution: run.scope.localWorkspace ? "local" : "cloud",
      attempt: events.attempts(),
      status,
      error,
      events: timeline,
    });
    await saveRunHistory(store, record);
  } catch (failure) {
    run.log(`Run history was not saved: ${failure instanceof Error ? failure.message : String(failure)}`);
  }
}

function writtenStoryFields(run: RunContext, story: Story) {
  if (!story.storyId) return {};
  try {
    const written = loadWrittenStory(run.config.paths, story.storyId);
    return {
      requirement: written.requirement,
      acceptanceCriteria: written.acceptanceCriteria,
      publishedKey: written.publishedKey,
    };
  } catch {
    return {};
  }
}
