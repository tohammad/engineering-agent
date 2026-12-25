import { AgentRunSnapshot, CompletionReport, PullRequestRef } from "../../types.js";

export function extractCompletion(text: string): CompletionReport | null {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/g)];
  for (let index = blocks.length - 1; index >= 0; index -= 1) {
    try {
      const parsed = JSON.parse(blocks[index][1]);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      if (
        "implementationSummary" in parsed ||
        "pullRequests" in parsed ||
        "repositoriesChanged" in parsed ||
        "testsExecuted" in parsed ||
        "integrationResults" in parsed
      ) {
        return parsed as CompletionReport;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function pullRequestsFromRun(snapshot: AgentRunSnapshot, report: CompletionReport | null): PullRequestRef[] {
  const fromGit = (snapshot.git?.branches ?? [])
    .filter((branch) => branch.prUrl || branch.branch)
    .map((branch) => ({
      repository: branch.repoUrl ?? "",
      url: branch.prUrl,
      branch: branch.branch,
    }));
  const fromReport = (report?.pullRequests ?? []).map((pr) => ({
    repository: pr.repository ?? "",
    url: pr.url,
    branch: pr.branch,
  }));

  const merged: PullRequestRef[] = [];
  for (const item of [...fromGit, ...fromReport]) {
    const key = `${item.repository}|${item.url ?? ""}|${item.branch ?? ""}`;
    if (!merged.some((existing) => `${existing.repository}|${existing.url ?? ""}|${existing.branch ?? ""}` === key)) {
      merged.push(item);
    }
  }
  return merged;
}

export function markdownBeforeCompletion(text: string) {
  const marker = text.lastIndexOf("```json");
  return (marker >= 0 ? text.slice(0, marker) : text).trim();
}

export const subtasksMarker = "--- SUBTASKS ---";
// Replies written for the earlier Jira-only prompt use this marker.
const legacySubtasksMarker = "--- JIRA SUBTASKS ---";

export function splitWorkspaceDocuments(text: string) {
  const body = markdownBeforeCompletion(text);
  for (const marker of [legacySubtasksMarker, subtasksMarker]) {
    const index = body.indexOf(marker);
    if (index < 0) continue;
    return {
      analysis: fromFirstHeading(body.slice(0, index)),
      subtasks: body.slice(index + marker.length).trim(),
    };
  }
  return { analysis: fromFirstHeading(body), subtasks: "" };
}

/** Drops what the agent says before the document starts, such as "Writing the analysis now." */
function fromFirstHeading(text: string) {
  const start = text.search(/^#{1,2}\s/m);
  return (start > 0 ? text.slice(start) : text).trim();
}

export function subtasksByStory(markdown: string, storyKeys: string[]) {
  const body = markdown.trim();
  if (!body) return new Map<string, string>();
  if (storyKeys.length === 1) return new Map([[storyKeys[0], body]]);
  const keys = storyKeys.map((key) => key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const matches = [...body.matchAll(new RegExp(`^#\\s+(${keys})\\b.*$`, "gm"))];
  const sections = new Map<string, string>();
  for (let index = 0; index < matches.length; index += 1) {
    const key = matches[index][1];
    if (!storyKeys.includes(key)) continue;
    const start = matches[index].index ?? 0;
    const end = index + 1 < matches.length ? matches[index + 1].index ?? body.length : body.length;
    sections.set(key, body.slice(start, end).trim());
  }
  return sections;
}
