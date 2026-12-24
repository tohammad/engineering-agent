import { Story, SubtaskTitles, Workflow } from "../../types.js";
import { findSubtask, isStageSubtaskTitle, stageSubtaskParent } from "../../platform/run/phases.js";
import { subtasksByStory } from "./report.js";

export interface DetailedSubtask {
  summary: string;
  description: string;
}

export function parseDetailedSubtasks(markdown: string): DetailedSubtask[] {
  const matches = [...markdown.matchAll(/^## Subtask \d+:\s*(.+)$/gm)];
  return matches
    .map((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = index + 1 < matches.length ? (matches[index + 1].index ?? markdown.length) : markdown.length;
      return {
        summary: match[1].trim(),
        description: markdown.slice(start, end).trim(),
      };
    })
    .filter((item) => item.summary && item.description);
}

/** Copies the impact analysis and the per-repository subtasks from the agent's reply onto the tracker. */
export async function publishDetailedSubtasks(input: {
  stories: Story[];
  analysis: string;
  subtasksMarkdown: string;
  workflow: Workflow;
  updateDescription: (key: string, text: string) => Promise<void>;
  createSubtask: (parentKey: string, summary: string, description: string, issueType: string | string[]) => Promise<{ key: string }>;
  log: (message: string) => void;
}): Promise<Record<string, string[]>> {
  const { subtask_titles: titles, subtask_issue_types: types, subtask_issue_type: fallbackType } = input.workflow.tracker;
  const byStory = subtasksByStory(input.subtasksMarkdown, input.stories.map((story) => story.key));
  /** The sub-tasks this call created or updated, by story: the work items of this run. */
  const touched: Record<string, string[]> = {};
  for (const story of input.stories) {
    const parentKey = stageSubtaskParent(story);
    if (!parentKey) {
      input.log(`${story.key} is already a sub-task, so no further issues are created for it.`);
      continue;
    }
    const impact = findSubtask(story.subtasks, "impact", titles);
    if (impact && input.analysis.trim()) {
      await input.updateDescription(impact.key, input.analysis);
      input.log(`Updated ${impact.key} with the impact analysis.`);
    }
    const blocks = parseDetailedSubtasks(byStory.get(story.key) ?? "");
    for (const block of blocks) {
      const description = `${block.summary}\n\n${block.description}`;
      const existing = story.subtasks.find((item) => item.summary.trim() === block.summary);
      if (existing) {
        await input.updateDescription(existing.key, description);
        input.log(`Updated ${existing.key}: ${block.summary}`);
        (touched[story.key] ??= []).push(existing.key);
        continue;
      }
      const testing = block.summary.toLowerCase().includes(titles.testing.toLowerCase());
      const preferred = testing ? types.testing : types.development;
      const created = await input.createSubtask(parentKey, block.summary, description, [...new Set([preferred, fallbackType].filter(Boolean))]);
      story.subtasks.push({ key: created.key, summary: block.summary, status: "To Do" });
      input.log(`Created ${created.key}: ${block.summary}`);
      (touched[story.key] ??= []).push(created.key);
    }
  }
  return touched;
}

/** True when the story already has per-repository subtasks ("repo – change"), so a generic Development subtask is not needed. */
export function hasDetailedDevelopmentSubtasks(story: Story, titles?: SubtaskTitles) {
  return story.subtasks.some((item) => {
    const summary = item.summary.trim();
    if (isStageSubtaskTitle(summary, titles)) return false;
    return summary.includes(" – ");
  });
}
