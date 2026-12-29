import fs from "node:fs";
import path from "node:path";

import { applicationById, applicationByProject, resolveApplication, resolveWorkflow, templateFile } from "../../platform/config/index.js";
import { applyToolSelection, resolveRunTools, ToolSelection } from "../../platform/config/tools.js";
import { usesLocalWorkspace } from "../../connectors/engines/cursor-cloud.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";
import { Application, CliOptions, Story, Workflow } from "../../types.js";

import { OrchestratorDeps, TrackerDeps } from "./deps.js";
import { resolveBrief } from "./run-context.js";
import { emptyState } from "./state.js";
import { loadWrittenStory, readStoryDraft, renderStoryMarkdown, saveWrittenStory, storyAuthorPrompt, storyDraftProblems, storyFromWritten, storyMarkdownPath, storyRewritePrompt, WrittenStory } from "./story-doc.js";

export interface PreparedStories {
  stories: Story[];
  context: Story[];
  tracker: TrackerDeps;
  app: Application;
  local: boolean;
  tools: ToolSelection;
}

function toolsForApplication(app: Application, options: CliOptions, deps: OrchestratorDeps) {
  const tools = resolveRunTools(app, options, deps.config);
  return { tools, app: applyToolSelection(app, tools, deps.config.toolFiles) };
}

export async function prepareStories(options: CliOptions, deps: OrchestratorDeps, log: (message: string) => void): Promise<PreparedStories> {
  if (options.writeStory || options.fromStory) return prepareWrittenStory(options, deps, log);
  const storyKeys = options.storyKeys?.length ? options.storyKeys : [options.storyKey];
  let tracker = trackerForIssue(deps, storyKeys[0]);
  const stories: Story[] = [];
  for (const key of storyKeys) stories.push(await tracker.getStory(key));
  let context = await loadContext(options, tracker);
  const resolved = resolveApplication(deps.config.applications, stories[0]);
  const prepared = toolsForApplication(resolved, options, deps);
  if (!sameTrackerSettings(resolved.tracker, prepared.app.tracker)) {
    tracker = trackerForApplicationRun(deps, prepared.app);
    stories.length = 0;
    for (const key of storyKeys) stories.push(await tracker.getStory(key));
    context = await loadContext(options, tracker);
  }
  return { stories, context, tracker, app: prepared.app, local: false, tools: prepared.tools };
}

async function prepareWrittenStory(options: CliOptions, deps: OrchestratorDeps, log: (message: string) => void): Promise<PreparedStories> {
  const { paths } = deps.config;
  const existing = options.fromStory ? loadWrittenStory(paths, options.fromStory) : undefined;
  const found = applicationById(deps.config.applications, options.applicationId || existing?.applicationId || "");
  const prepared = toolsForApplication(found, options, deps);
  const { app, tools } = prepared;
  if (options.publish && tools.tracker === "off") {
    throw new Error("Publishing creates a tracker issue. Choose the Jira tool, or leave the story on this machine.");
  }
  const tracker = trackerForApplicationRun(deps, app);
  if (options.planOnly && options.writeStory) {
    const summary = (options.requirement || "New story").split("\n")[0].slice(0, 120);
    return {
      stories: [{
        key: options.storyKey,
        summary,
        description: options.requirement || "",
        projectKey: projectFor(app, options.project),
        comments: [],
        subtasks: [],
        local: true,
        storyId: options.storyKey,
      }],
      context: await loadContext(options, tracker),
      tracker,
      app,
      local: true,
      tools,
    };
  }

  let written = existing ?? (await authorStory(options, app, tools, deps, log));
  if (options.publish) written = await publishWrittenStory(written, app, tracker, deps, log);
  const local = !written.publishedKey;
  const story = storyFromWritten(written);
  if (written.publishedKey && options.fromStory && !options.writeStory) {
    const live = await tracker.getStory(written.publishedKey);
    live.storyId = written.id;
    return { stories: [live], context: await loadContext(options, tracker), tracker, app, local: false, tools };
  }
  return { stories: [story], context: await loadContext(options, tracker), tracker, app, local, tools };
}

async function loadContext(options: CliOptions, tracker: TrackerDeps) {
  const context: Story[] = [];
  for (const key of options.contextKeys ?? []) context.push(await tracker.getStory(key));
  return context;
}

async function authorStory(options: CliOptions, app: Application, tools: ToolSelection, deps: OrchestratorDeps, log: (message: string) => void) {
  const template = fs.readFileSync(templateFile(deps.config, app, "jira-story.md"), "utf8");
  const localWorkspace = usesLocalWorkspace(app.execution, options.runtime);
  const brief = resolveBrief(options, emptyState(options.storyKey, app.id), app, deps.config.paths.workspaceRoot, path.join(deps.config.paths.outputs.attachments, "extracted"));
  const prompt = storyAuthorPrompt({
    app,
    template,
    requirement: options.requirement || "",
    brief,
    localWorkspace,
    workspaceRoot: deps.config.paths.workspaceRoot,
    database: tools.databasePrompt,
  });
  log(`Writing a story for ${app.name}.`);
  const launched = await deps.agent.launch(app, prompt, "story_writing");
  let snapshot = await deps.agent.waitForRun(launched.agentId, launched.runId);
  let draft = readStoryDraft(snapshot.result ?? "");
  const problems = draft ? storyDraftProblems(draft) : ["a json story"];
  if (!draft || problems.length > 0) {
    log(`Story draft needs another pass (${problems.join(", ")}).`);
    const again = await deps.agent.followUp(launched.agentId, storyRewritePrompt(problems), "story_writing");
    snapshot = await deps.agent.waitForRun(again.agentId, again.runId);
    draft = readStoryDraft(snapshot.result ?? "");
  }
  if (!draft) throw new Error("The agent did not return a story. Expected a json fence with summary, description, and acceptanceCriteria.");
  const remaining = storyDraftProblems(draft);
  if (remaining.length > 0) throw new Error(`The story is still missing ${remaining.join(", ")}.`);
  const now = new Date().toISOString();
  const saved = saveWrittenStory(deps.config.paths, {
    id: options.storyKey,
    applicationId: app.id,
    projectKey: projectFor(app, options.project),
    summary: draft.summary,
    description: draft.description,
    acceptanceCriteria: draft.acceptanceCriteria,
    requirement: options.requirement || "",
    createdAt: now,
    updatedAt: now,
  });
  log(`Story written: ${path.relative(deps.config.paths.workspaceRoot, storyMarkdownPath(deps.config.paths, saved.id))}`);
  return saved;
}

async function publishWrittenStory(
  story: WrittenStory,
  app: Application,
  tracker: TrackerDeps,
  deps: OrchestratorDeps,
  log: (message: string) => void
) {
  if (story.publishedKey) {
    log(`Already published as ${story.publishedKey}.`);
    return story;
  }
  if (!tracker.createIssue) throw new Error(`${tracker.label} cannot create stories.`);
  const workflow = resolveWorkflow(deps.config.workflowConfig, "full");
  const preferred = [...(story.issueType ? [story.issueType] : []), workflow.tracker.story_issue_type, "Story", "User Story"];
  const created = await tracker.createIssue(projectFor(app, story.projectKey), story.summary, renderStoryMarkdown(story), preferred, story.issueType ? { markdown: true } : undefined);
  const saved = saveWrittenStory(deps.config.paths, { ...story, publishedKey: created.key, updatedAt: new Date().toISOString() });
  log(`Published ${created.key}: ${tracker.browseUrl(created.key)}`);
  log(`Implement it with npm run agent -- ${created.key}, or with --from-story=${saved.id}.`);
  return saved;
}

function projectFor(app: Application, project?: string) {
  if (!project) return app.projects[0];
  const match = app.projects.find((item) => item.toLowerCase() === project.toLowerCase());
  if (!match) throw new Error(`${app.name} does not include project ${project}. Projects: ${app.projects.join(", ")}.`);
  return match;
}

function trackerForApplicationRun(deps: OrchestratorDeps, app: Application) {
  return deps.trackerFor ? deps.trackerFor(app) : trackerForApplication(deps.config.tracker, app, deps.tracker);
}

/** A story that was not published has no tracker issue, so the run does not create or update one. */
export function muteTracker(workflow: Workflow) {
  workflow.tracker_updates = false;
  workflow.tracker = { ...workflow.tracker, create_subtasks: false, add_comments: false, update_status: false };
  workflow.create_impact_analysis_subtask = false;
  workflow.create_development_subtask = false;
  workflow.create_developer_testing_subtask = false;
  workflow.create_integration_testing_subtask = false;
}

function sameTrackerSettings(left?: Application["tracker"], right?: Application["tracker"]) {
  return (left?.baseUrl || "") === (right?.baseUrl || "") && (left?.emailEnv || "") === (right?.emailEnv || "") && (left?.tokenEnv || "") === (right?.tokenEnv || "");
}

export function trackerForIssue(deps: OrchestratorDeps, issueKey: string): TrackerDeps {
  const app = applicationByProject(deps.config.applications, issueKey);
  if (!app?.tracker) return deps.tracker;
  const build = deps.trackerFor ?? ((item: Application) => trackerForApplication(deps.config.tracker, item, deps.tracker));
  return build(app);
}
