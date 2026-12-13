import fs from "node:fs";
import path from "node:path";
import { groomingReportFile, impactAnalysisFile, integrationReportFile, releaseReportFile, rootCauseFile, subtaskFile, testPlanFile } from "../../platform/config/paths.js";
import type { AgentPaths } from "../../platform/config/paths.js";

export interface StoryDocument {
  /** Stable for one story; the page asks for a document by this, never by a path. */
  id: string;
  kind: string;
  title: string;
  /** Relative to the workspace, for showing only. */
  file: string;
  updatedAt: string;
  size: number;
}

const maxBytes = 1_000_000;
const maxDepth = 4;

/** Markdown files under a folder, to a few levels. Missing folders are an empty list. */
function markdownIn(folder: string, depth = maxDepth): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return depth > 0 && entry.name !== "node_modules" ? markdownIn(full, depth - 1) : [];
    return entry.isFile() && /\.md$/i.test(entry.name) ? [full] : [];
  });
}

/**
 * Every markdown document the agent wrote for a story: grooming report, impact analysis, root cause, sub-tasks, test plan, integration report,
 * pull request descriptions and release report. Found from the folders the paths module names, so a document is shown wherever it was configured to
 * go. Nothing outside those folders is ever listed.
 */
export function listStoryDocuments(paths: AgentPaths, key: string): Array<StoryDocument & { absolute: string }> {
  const safe = path.basename(key);
  const folders = Object.values(paths.outputs);
  const candidates: Array<{ kind: string; title: string; file: string }> = [
    { kind: "grooming", title: "Grooming report", file: groomingReportFile(paths, safe) },
    { kind: "impact", title: "Impact analysis", file: impactAnalysisFile(paths, safe) },
    { kind: "root-cause", title: "Root cause report", file: rootCauseFile(paths, safe) },
    { kind: "tests", title: "Integration test report", file: integrationReportFile(paths, safe) },
    { kind: "release", title: "Release report", file: releaseReportFile(paths, safe) },
    ...[testPlanFile(paths, safe)].map((file) => ({ kind: "test-plan", title: "Test plan", file })),
    ...markdownIn(path.dirname(subtaskFile(paths, safe))).map((file) => ({ kind: "subtasks", title: /_SUBTASKS/.test(file) ? `Sub-tasks${path.basename(file).replace(new RegExp(`^${safe}_SUBTASKS|\\.md$`, "gi"), "").replace(/[_-]+/g, " ").trim() ? ` (${path.basename(file).replace(new RegExp(`^${safe}_SUBTASKS|\\.md$`, "gi"), "").replace(/[_-]+/g, " ").trim()})` : ""}` : path.basename(file), file })),
    ...markdownIn(paths.outputs.pullRequests)
      .filter((file) => path.relative(paths.outputs.pullRequests, file).toLowerCase().includes(safe.toLowerCase()))
      .map((file) => ({ kind: "pull-request", title: `Pull request: ${path.basename(path.dirname(file))}`, file })),
  ];
  const seen = new Set<string>();
  const found: Array<StoryDocument & { absolute: string }> = [];
  for (const candidate of candidates) {
    const absolute = path.resolve(candidate.file);
    if (seen.has(absolute) || !folders.some((folder) => absolute.startsWith(path.resolve(folder) + path.sep))) continue;
    try {
      const stat = fs.statSync(absolute);
      if (!stat.isFile()) continue;
      seen.add(absolute);
      found.push({ id: String(found.length + 1) + "-" + candidate.kind, kind: candidate.kind, title: candidate.title, file: path.relative(paths.workspaceRoot, absolute), updatedAt: stat.mtime.toISOString(), size: stat.size, absolute });
    } catch {
      // Not written yet.
    }
  }
  return found;
}

/** One document's text, found by id from the list above, so the page never names a path. Over a megabyte is cut. */
export function readStoryDocument(paths: AgentPaths, key: string, id: string): (StoryDocument & { markdown: string; truncated: boolean }) | null {
  const item = listStoryDocuments(paths, key).find((entry) => entry.id === id);
  if (!item) return null;
  const { absolute, ...document } = item;
  const text = fs.readFileSync(absolute, "utf8");
  return { ...document, markdown: text.length > maxBytes ? text.slice(0, maxBytes) : text, truncated: text.length > maxBytes };
}
