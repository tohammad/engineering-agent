import fs from "node:fs";
import path from "node:path";
import type { AgentPaths } from "../../platform/config/paths.js";
import type { Application, CliOptions, RunBrief, Story } from "../../types.js";
import { briefPromptSection } from "./run-context.js";

/** A story written by this agent and saved under outputs.stories. */
export interface WrittenStory {
  id: string;
  applicationId: string;
  projectKey: string;
  /** The tracker issue type it is, such as Bug. Left out for a story. */
  issueType?: string;
  summary: string;
  description: string;
  acceptanceCriteria: string[];
  /** The requirement the operator asked for, before the agent drafted the story. */
  requirement: string;
  /** Set once the story has been created in the tracker. */
  publishedKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface StoryDraft {
  summary: string;
  description: string;
  acceptanceCriteria: string[];
}

const storyIdPattern = /^draft-[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isWrittenStoryId(value: string) {
  return storyIdPattern.test(value);
}

export function storyDirectory(paths: AgentPaths, id: string) {
  assertStoryId(id);
  return path.join(paths.outputs.stories, id);
}

export function storyJsonPath(paths: AgentPaths, id: string) {
  return path.join(storyDirectory(paths, id), "story.json");
}

export function storyMarkdownPath(paths: AgentPaths, id: string) {
  return path.join(storyDirectory(paths, id), "STORY.md");
}

/** Stable id from the requirement's first line, before checking for an existing file. */
export function storyIdFromText(text: string) {
  const line = text.trim().split("\n")[0] ?? "";
  const slug = line.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48);
  return `draft-${slug || "story"}`;
}

/** The first free id. Calling it twice before the file is written returns the same id. */
export function allocateStoryId(paths: AgentPaths, base: string) {
  const id = isWrittenStoryId(base) ? base : storyIdFromText(base);
  if (!fs.existsSync(storyJsonPath(paths, id))) return id;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const next = `${id}-${suffix}`;
    if (!fs.existsSync(storyJsonPath(paths, next))) return next;
  }
  throw new Error(`Could not allocate a story id for ${id}.`);
}

/**
 * Gives a write or from-story run its stable key before work starts.
 * A written story keeps its draft id even after it is published, so the saved run can resume.
 */
export function bindStoryKey(options: CliOptions, paths: AgentPaths): CliOptions {
  if (options.fromStory) {
    const doc = loadWrittenStory(paths, options.fromStory);
    return { ...options, fromStory: doc.id, storyKey: doc.id, storyKeys: [doc.id] };
  }
  if (options.writeStory) {
    const base = options.storyKey && isWrittenStoryId(options.storyKey) ? options.storyKey : storyIdFromText(options.requirement || "story");
    const id = allocateStoryId(paths, base);
    return { ...options, storyKey: id, storyKeys: [id] };
  }
  return options;
}

/** A normal tracker run needs the tracker. A local story does not, until it is published. */
export function runNeedsTracker(options: CliOptions, paths?: AgentPaths) {
  if (options.contextKeys.length > 0 || options.publish) return true;
  if (options.fromStory && paths) {
    try {
      return Boolean(loadWrittenStory(paths, options.fromStory).publishedKey);
    } catch {
      return true;
    }
  }
  if (options.writeStory || options.fromStory) return false;
  return true;
}

export function listWrittenStories(paths: AgentPaths): WrittenStory[] {
  const root = paths.outputs.stories;
  if (!fs.existsSync(root)) return [];
  const stories: WrittenStory[] = [];
  for (const name of fs.readdirSync(root)) {
    if (!isWrittenStoryId(name)) continue;
    try {
      stories.push(loadWrittenStory(paths, name));
    } catch {
      // A half-written folder is skipped.
    }
  }
  return stories.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function loadWrittenStory(paths: AgentPaths, idOrKey: string): WrittenStory {
  const id = resolveStoryId(paths, idOrKey);
  const file = storyJsonPath(paths, id);
  if (!fs.existsSync(file)) {
    throw new Error(`No written story "${idOrKey}". Write one with --write-story, or pass a tracker issue key.`);
  }
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as WrittenStory;
  if (!parsed || typeof parsed.summary !== "string" || !isWrittenStoryId(parsed.id)) {
    throw new Error(`Story file ${file} is not a written story.`);
  }
  return parsed;
}

export function saveWrittenStory(paths: AgentPaths, story: WrittenStory) {
  assertStoryId(story.id);
  const dir = storyDirectory(paths, story.id);
  fs.mkdirSync(dir, { recursive: true });
  const next = { ...story, updatedAt: story.updatedAt || new Date().toISOString() };
  fs.writeFileSync(storyJsonPath(paths, story.id), `${JSON.stringify(next, null, 2)}\n`);
  fs.writeFileSync(storyMarkdownPath(paths, story.id), renderStoryMarkdown(next));
  return next;
}

export function renderStoryMarkdown(story: Pick<WrittenStory, "summary" | "description" | "acceptanceCriteria" | "requirement">) {
  const description = story.description.trim();
  const criteria =
    /acceptance criteria/i.test(description) || story.acceptanceCriteria.length === 0
      ? ""
      : `\n\n## Acceptance criteria\n\n${story.acceptanceCriteria.map((item) => `- [ ] ${item}`).join("\n")}`;
  const requirement = story.requirement.trim()
    ? `\n\n## Source requirement\n\n${story.requirement.trim()}`
    : "";
  return `# ${story.summary.trim()}\n\n${description}${criteria}${requirement}\n`;
}

/** The story the rest of the workflow implements. Unpublished stories stay local. */
export function storyFromWritten(story: WrittenStory): Story {
  const published = Boolean(story.publishedKey);
  return {
    key: published ? story.publishedKey! : story.id,
    summary: story.summary,
    description: renderStoryMarkdown(story),
    projectKey: story.projectKey,
    ...(story.issueType ? { issueType: story.issueType } : {}),
    comments: [],
    subtasks: [],
    local: !published,
    storyId: story.id,
  };
}

export function parseStoryDraft(text: string): StoryDraft {
  const draft = readStoryDraft(text);
  if (!draft) {
    throw new Error("The story reply did not include a json fence with summary, description, and acceptanceCriteria.");
  }
  return draft;
}

export function readStoryDraft(text: string): StoryDraft | undefined {
  const blocks = [...text.matchAll(/```json\s*([\s\S]*?)```/gi)].map((match) => match[1]);
  if (blocks.length === 0) {
    const bare = text.match(/\{[\s\S]*"summary"[\s\S]*\}/);
    if (bare) blocks.push(bare[0]);
  }
  for (const block of blocks) {
    try {
      const parsed = JSON.parse(block) as { summary?: unknown; description?: unknown; acceptanceCriteria?: unknown };
      if (typeof parsed.summary !== "string" || !parsed.summary.trim()) continue;
      const description = typeof parsed.description === "string" ? parsed.description.trim() : "";
      const listed = Array.isArray(parsed.acceptanceCriteria)
        ? parsed.acceptanceCriteria.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean)
        : [];
      return {
        summary: parsed.summary.replace(/\s+/g, " ").trim().slice(0, 240),
        description,
        acceptanceCriteria: listed.length > 0 ? listed : criteriaFrom(description),
      };
    } catch {
      // The next fence may be the one.
    }
  }
  return undefined;
}

export function storyDraftProblems(draft: StoryDraft) {
  const problems: string[] = [];
  if (draft.summary.trim().length < 8) problems.push("a one-line summary");
  if (draft.description.trim().length < 80) problems.push("a description that covers the user story, why it matters, and the context");
  if (draft.acceptanceCriteria.length < 2) problems.push("at least two acceptance criteria");
  return problems;
}

export function storyAuthorPrompt(input: {
  app: Application;
  template: string;
  requirement: string;
  brief?: RunBrief;
  localWorkspace: boolean;
  workspaceRoot: string;
  database?: { label: string; driver: string; summary: string; urlEnv: string };
}) {
  const repos = input.app.repositories.map((repo) => `- ${repo.name} (${repo.stack}): ${repo.role}`).join("\n");
  const brief = briefPromptSection(input.brief, input.app, { localWorkspace: input.localWorkspace, workspaceRoot: input.workspaceRoot });
  return `You are writing one tracker story. Do not change product code, do not commit, and do not open a pull request.

Read the repositories below only to ground the story in the current application. Write the story the way a business analyst would: in the product's own words, with no repository, module, route or code names. The developers find those in the impact analysis. Do not invent a new service or framework.

APPLICATION:
${input.app.name} (${input.app.id})

REPOSITORIES:
${repos || "(none)"}
${input.database ? `\nDATABASE:\n${input.database.label} (${input.database.driver}). ${input.database.summary}\nThe connection string is in ${input.database.urlEnv}. Do not print it.\n` : ""}
${input.app.instructions?.trim() ? `\nAPPLICATION RULES:\n${input.app.instructions.trim()}\n` : ""}
${brief ? `\n${brief}\n` : ""}
REQUIREMENT:
${input.requirement.trim()}

Write the story in the shape of this template:
${input.template}

End the reply with one json fence and nothing after it:
\`\`\`json
{
  "summary": "one line a person can scan in a backlog",
  "description": "markdown with the user story, why it matters (only when the brief says why), context, acceptance criteria and out of scope",
  "acceptanceCriteria": ["observable outcome", "edge or failure case"]
}
\`\`\`
The description uses the template's sections. acceptanceCriteria repeats the checklist items as plain sentences.`;
}

export function storyRewritePrompt(problems: string[]) {
  return `The story is not ready. It is missing ${problems.join("; ")}.
Rewrite the whole story. Do not change product code.
End with one json fence: {"summary":"","description":"","acceptanceCriteria":[]}.`;
}

function resolveStoryId(paths: AgentPaths, idOrKey: string) {
  const value = idOrKey.trim();
  if (isWrittenStoryId(value)) return value;
  const found = listWrittenStories(paths).find((story) => story.publishedKey === value);
  if (found) return found.id;
  throw new Error(`No written story "${value}". Use the draft id, for example draft-export-invoices.`);
}

function assertStoryId(id: string) {
  if (!isWrittenStoryId(id)) throw new Error(`Story id "${id}" must look like draft-export-invoices.`);
}

function criteriaFrom(description: string) {
  const lines = description.split("\n");
  const start = lines.findIndex((line) => /acceptance criteria/i.test(line));
  const slice = start >= 0 ? lines.slice(start + 1) : [];
  const items: string[] = [];
  for (const line of slice) {
    if (/^#{1,3}\s/.test(line.trim())) break;
    const match = line.match(/^\s*(?:[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?(.+)/);
    if (match?.[1].trim()) items.push(match[1].trim());
  }
  return items;
}
