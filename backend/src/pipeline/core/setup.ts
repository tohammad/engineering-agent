import fs from "node:fs";
import { baseOf, runBase, withExplicitBase } from "../../platform/workspace/bases.js";
import path from "node:path";

import { pullRequestBranch } from "./branch.js";
import { stampDate } from "../grooming/dates.js";
import { targetBranchFromDescription } from "../intake/target-branch.js";
import { AgentConfig, applyApplicationIssueTypes, assertRepositoryLimit, resolveApplication, resolveWorkflow } from "../../platform/config/index.js";
import { subtaskFile } from "../../platform/config/paths.js";
import { resolveEnvironment } from "../delivery/deploy.js";
import { applyDelivery } from "../delivery/options.js";
import { usesLocalWorkspace } from "../../connectors/engines/cursor-cloud.js";
import { jenkinsCredentialHint, jenkinsCredentials } from "../../connectors/jenkins/client.js";
import { scmFor as defaultScmFor } from "../../connectors/scm/index.js";
import type { ScmProvider } from "../../connectors/scm/types.js";
import { commentsEnabled } from "../stages/comments.js";
import { Application, CliOptions, DeliveryOptions, noDelivery, Phase, PrMode, RunBrief, RunProfile, RunState, Story, Workflow } from "../../types.js";

import { clearCancel, clearPause } from "./control.js";
import { OrchestratorDeps, RunContext, TrackerDeps } from "./deps.js";
import { RunResult } from "./loop.js";
import { planPhases } from "../../platform/run/phases.js";
import { chooseScenarios, scenarioPrompt } from "../scenarios/index.js";
import { describeBrief, resolveBrief } from "./run-context.js";
import { emitRunEvent } from "../../platform/run/events.js";
import { emptyState, loadState, saveState } from "./state.js";
import { PreparedStories, muteTracker, prepareStories } from "./stories.js";
import { storyMarkdownPath } from "./story-doc.js";
import type { IssueLinks } from "./pull-request-doc.js";

/** What preparing a run produced: the run to execute, or the answer when the run only asked for its plan. */
export type PreparedRun = { result: RunResult } | { run: RunContext; phases: Phase[] };

/**
 * Everything before the first stage: reads the stories, picks the application, workflow, branch and tools,
 * loads or creates the saved run state, and checks that the run can start. Changes nothing but the saved state.
 */
export async function prepareRun(options: CliOptions, deps: OrchestratorDeps): Promise<PreparedRun> {
  const { config } = deps;
  const storyKeys = options.storyKeys?.length ? options.storyKeys : [options.storyKey];
  const { paths } = config;
  const baseLog = deps.log ?? console.log;
  // Inside a run the lines also go to its timeline; before the run starts there is none and only the log gets them.
  const log = (message: string) => {
    baseLog(message);
    emitRunEvent({ type: "log", text: message, level: /\b(fail|failed|fails|error|cannot|could not|missing|not found|stalled)\b/i.test(message) ? "warn" : "info" });
  };
  const prepared = await prepareStories(options, deps, log);
  const stories = prepared.stories;
  const context = prepared.context;
  let tracker = prepared.tracker;
  const localStory = prepared.local;
  if (localStory) {
    log(
      options.planOnly && options.publish
        ? `Plan only. --publish would create the ${tracker.label} issue after the story is written.`
        : `Local story ${stories[0].storyId ?? stories[0].key} is not in ${tracker.label}. Implementation uses the written story. Pass --publish to create the issue.`
    );
  } else {
    log(`${tracker.label}: ${tracker.browseUrl(stories[0].key).replace(/\/browse\/.*$/, "")}`);
  }

  const resolved = prepared.app;
  for (const story of stories.slice(1)) {
    const other = resolveApplication(config.applications, story);
    if (other.id !== resolved.id) {
      throw new Error(
        `${story.key} resolves to ${other.name}, while ${stories[0].key} resolves to ${resolved.name}. Run those applications as separate commands.`
      );
    }
  }

  deps.agent.useApplication?.(resolved);
  let workflow = applyApplicationIssueTypes(resolveWorkflow(config.workflowConfig, options.only, options.skip, {
    updateStatus: options.updateStatus,
    skipSubtasks: options.skipSubtasks,
    enables: options.enable,
    gates: options.gates,
  }), resolved);
  if (options.writeStory) workflow.story_writing = true;
  if (workflow.tracker_comments === false) {
    deps = { ...deps, tracker: withoutComments(deps.tracker) };
    tracker = withoutComments(tracker);
  }
  if (localStory || prepared.tools.tracker === "off") muteTracker(workflow);
  const delivery = options.delivery ?? noDelivery;
  const environment = delivery.deployEnv ? resolveEnvironment(resolved, delivery.deployEnv) : undefined;
  workflow = applyDelivery(workflow, delivery, options.only, environment);
  const deployOnly = options.only === "deploy";
  const prMode = options.prMode ?? "separate";
  const implementationKeys = stories.map((story) => story.key);
  const stateKey = stateKeyFor(options, stories, delivery.deployEnv);
  const keys = implementationKeys.join(", ");
  const state = options.fresh
    ? emptyState(stateKey, resolved.id)
    : loadState(paths.stateDir, stateKey) ?? emptyState(stateKey, resolved.id);
  if (state.applicationId !== resolved.id) {
    throw new Error(`Saved run for ${stateKey} belongs to ${state.applicationId}, not ${resolved.id}. Re-run with --fresh.`);
  }
  const earlier = deployOnly ? loadState(paths.stateDir, stories[0].key) : null;
  const branch = options.branch || state.branch || earlier?.branch || pullRequestBranch(implementationKeys, prMode, undefined, resolved.conventions.branch);
  state.branch = branch;
  if (deployOnly) {
    // Deploying again is a new action every time. Only a build still running from the last attempt is followed.
    state.completedPhases = [];
    if (state.pullRequests.length === 0 && earlier) state.pullRequests = earlier.pullRequests;
    state.review ??= earlier?.review;
  }
  state.tools = { tracker: prepared.tools.tracker, scm: prepared.tools.scm, database: prepared.tools.database };
  const targets = stories.map((story) => targetBranchFromDescription(story.description ?? "").branch).filter((name): name is string => Boolean(name));
  const { base, explicit: explicitBase } = runBase({ option: options.base, saved: state.base, defaultBranch: resolved.default_branch, targets });
  state.base = explicitBase ? base : undefined;
  // A story stacked on another one starts from that story's branch, while its pull request still goes to the base.
  const startFrom = options.startFrom || state.startFrom;
  state.startFrom = startFrom && !(explicitBase && startFrom === base) ? startFrom : undefined;
  const app: Application = explicitBase ? { ...withExplicitBase(resolved), default_branch: base } : { ...resolved, default_branch: base };
  // Commits must never land straight on the branch the work is cut from or goes into.
  if (options.branch && workflow.development && (branch === startFrom || app.repositories.some((repo) => baseOf(app, repo.name) === branch))) {
    throw new Error(`${branch} is the branch the work starts from or goes into. Choose another name for the work's own branch.`);
  }
  const scm = (deps.scmFor ?? ((item: Application) => defaultScmFor(item)))(app);
  const localWorkspace = usesLocalWorkspace(app.execution, options.runtime);
  const engine = deps.agent.engine;
  const runsLocally = localWorkspace || engine === "claude";
  if (!runsLocally) assertRepositoryLimit(app);
  const targetKey = `${engine}:${runsLocally ? `local:${paths.workspaceRoot}` : "cloud"}`;
  log(
    engine === "claude"
      ? `Runtime: Claude Agent SDK in ${paths.workspaceRoot}${deps.agent.auth ? `, signed in with the ${deps.agent.auth}` : ""}.`
      : localWorkspace
        ? `Runtime: local Cursor agent in ${paths.workspaceRoot}.`
        : `Runtime: Cursor Cloud Agent on ${scm.label}.`
  );
  if (state.agentId && state.executionTarget && state.executionTarget !== targetKey) {
    log(`Saved agent ${state.agentId} ran on ${state.executionTarget}. A new agent will be started.`);
    state.agentId = undefined;
    state.latestRunId = undefined;
    state.activePhase = undefined;
  }
  state.executionTarget = targetKey;

  const brief = resolveBrief(options, state, app, paths.workspaceRoot, path.join(paths.outputs.attachments, "extracted"));
  state.brief = brief;
  logRunSetup(log, { options, stories, context, tools: prepared.tools, prMode, branch, base, app, scm, runsLocally, brief, tracker, workflow, paths });

  const productName = config.product.name;
  if (options.planOnly) {
    const phases = planPhases(workflow);
    log(`Plan: ${phases.join(" → ") || "(no stages)"}`);
    if (commentsEnabled(workflow)) {
      const message = `${productName} prepared ${app.name} (${scm.label}) for ${keys}. Stages: ${phases.join(" → ") || "none"}. Branch: ${branch}. No code execution requested.`;
      for (const story of stories) await tracker.addComment(story.key, message);
    }
    return { result: { story: stories[0], stories, app, workflow, phases, state: null, approvalsConsumed: 0 } };
  }

  checkDeliveryReady(deps, resolved, workflow, delivery, scm);

  await startInTracker(workflow, stories, tracker, state, log);
  // The start date goes on the story however the work was started, not only when the tracker's status started it.
  if (workflow.tracker_updates && state.completedPhases.length === 0) for (const story of stories) await stampDate({ app, tracker, fillFields: config.intake.fillFields, log }, story, "devStart");

  const phases = planPhases(workflow);
  recordLaunch(state, options, phases, stories, prMode, delivery);
  clearPause(paths.stateDir, state.storyKey);
  clearCancel(paths.stateDir, state.storyKey);
  saveState(paths.stateDir, state);
  // The test data scenarios worth showing the agents for these stories, from the catalogue every run shares.
  const picked = chooseScenarios(deps.scenarios ? await deps.scenarios.list(resolved.id) : [], stories.map((story) => `${story.summary}\n${story.description}`).join("\n"));
  const run: RunContext = {
    config,
    app,
    workflow,
    scm,
    tracker,
    links: linksFor(stories, tracker, localStory, paths),
    stories,
    context,
    state,
    delivery,
    environment,
    deployOnly,
    scope: {
      prMode,
      branch,
      batchKeys: options.writeStory || options.fromStory ? implementationKeys : options.batchKeys?.length ? options.batchKeys : storyKeys,
      localWorkspace: runsLocally,
      orchestratorOpensPr: scm.canOpenPullRequests(),
      ...(state.startFrom ? { startFrom: state.startFrom } : {}),
      brief,
      testPlan: state.testPlan,
      scenarios: scenarioPrompt(picked, "coder") || undefined,
      scenarioPicked: picked,
      ...(state.rootCause ? { rootCause: { file: state.rootCause.file, summary: state.rootCause.summary, confidence: state.rootCause.confidence } } : {}),
      testData: app.integration.testData
        ? { prefixEnv: app.integration.testData.prefixEnv, prefix: app.integration.testData.prefix, seed: app.integration.testData.seed.map((step) => step.command) }
        : undefined,
      ...(app.policy?.testing.data?.contract ? { dataContract: app.policy.testing.data.contract } : {}),
      database: prepared.tools.databasePrompt,
    },
    deps,
    log,
  };


  return { run, phases };
}

/** The run key: the story key, the draft id of a written story, KEY+KEY for a shared pull request, or KEY.deploy-ENV for a deploy-only run. */
function stateKeyFor(options: CliOptions, stories: Story[], deployEnv: string | undefined) {
  const storyKeys = options.storyKeys?.length ? options.storyKeys : [options.storyKey];
  // A story born in this tool keeps its draft id as the run key, including after publish, so a gate can resume.
  if (options.writeStory || options.fromStory) return options.storyKey;
  if (options.only === "deploy") return `${stories[0].key}.deploy-${deployEnv}`;
  if ((options.prMode ?? "separate") === "one" && stories.length > 1) return storyKeys.join("+");
  return stories[0].key;
}

interface SetupSummary {
  options: CliOptions;
  stories: Story[];
  context: Story[];
  tools: PreparedStories["tools"];
  prMode: PrMode;
  branch: string;
  base: string;
  app: Application;
  scm: ScmProvider;
  runsLocally: boolean;
  brief: RunBrief | undefined;
  tracker: TrackerDeps;
  workflow: Workflow;
  paths: AgentConfig["paths"];
}

/** What the run is about to do, in the run log. */
function logRunSetup(log: (message: string) => void, s: SetupSummary) {
  const { options, stories, context, tools, prMode, branch, base, app, scm, runsLocally, brief, tracker, workflow, paths } = s;
  log(`Story: ${stories.map((story) => `${story.key} — ${story.summary}`).join(" | ")}`);
  if (context.length) log(`Context: ${context.map((story) => `${story.key} — ${story.summary}`).join(" | ")}`);
  log(`Pull requests: ${prMode === "one" ? `one branch ${branch}` : `branch ${branch}`} into ${base}`);
  log(`Application: ${app.name}`);
  log(`Tools: ${tools.summary}`);
  if (tools.databasePrompt && !process.env[tools.databasePrompt.urlEnv]?.trim()) {
    log(`${tools.databasePrompt.label} is selected and ${tools.databasePrompt.urlEnv} is empty. The agent is told the variable name only.`);
  }
  log(`Source control: ${scm.label} (${scm.location})`);
  log(`Execution: ${runsLocally ? "local" : "cloud"}`);
  log(`Repositories: ${app.repositories.length}`);
  log(`Workflow mode: ${options.only}`);
  log(`Workspace: ${paths.workspaceRoot}`);
  if (brief) {
    log(`Operator context: ${describeBrief(brief)}.`);
    for (const file of brief.files.filter((item) => item.exists === false)) log(`Tagged file not in the local checkout: ${file.repository}/${file.path}`);
  }
  if (!workflow.tracker.create_subtasks) {
    for (const story of stories) {
      const file = subtaskFile(paths, story.key);
      log(
        fs.existsSync(file)
          ? `${tracker.label} subtasks left for manual copy: ${file}`
          : `${tracker.label} subtasks were not created. Impact analysis must write ${file} with one titled subtask per repository change.`
      );
    }
  }
}

/** The tracker for a run that must not comment. Several stages comment, so it is stopped here, once for all of them. */
function withoutComments(tracker: TrackerDeps): TrackerDeps {
  return { ...tracker, addComment: async () => {}, addRichComment: undefined, upsertProgress: undefined };
}

/** Stops a run that asked for a deploy, review, or merge that cannot work, before any stage starts. */
function checkDeliveryReady(deps: OrchestratorDeps, app: Application, workflow: Workflow, delivery: DeliveryOptions, scm: ScmProvider) {
  if (workflow.delivery.deploy && !deps.jenkinsFor) {
    const jenkins = app.delivery.deploy.jenkins;
    if (!jenkins) throw new Error(`Application ${app.id} has no delivery.deploy.jenkins settings.`);
    if (!jenkinsCredentials(jenkins)) throw new Error(`Jenkins credentials are missing. ${jenkinsCredentialHint(jenkins)}`);
  }
  if (workflow.delivery.review && delivery.reviewAccount) deps.reviewerFor?.(delivery.reviewAccount);
  if (workflow.delivery.merge && !scm.pullRequestStatus) {
    throw new Error(`${scm.label} cannot merge ${scm.requestNoun}s from here yet. Use --merge=off and merge in ${scm.label}.`);
  }
}

/** Moves the stories to their start status, when the workflow does that, and says what it leaves alone. */
async function startInTracker(workflow: Workflow, stories: Story[], tracker: TrackerDeps, state: RunState, log: (message: string) => void) {
  if (workflow.tracker_updates && workflow.tracker.update_status && state.completedPhases.length === 0) {
    for (const story of stories) await tracker.transitionTo(story.key, workflow.tracker.start_status);
  } else if (workflow.tracker_updates && !workflow.tracker.update_status) {
    log(`${tracker.label} status left unchanged. Pass --update-status to move it.`);
  }
  if (workflow.tracker_updates && !workflow.tracker.add_comments) {
    log(`${tracker.label} comments left unchanged.`);
  }
}

/** Saves what this run was asked to do, so it can be resumed without filling the form in again. */
function recordLaunch(state: RunState, options: CliOptions, phases: Phase[], stories: Story[], prMode: PrMode, delivery: DeliveryOptions) {
  state.plannedPhases = phases;
  state.mode = options.only;
  state.storyKeys = stories.map((story) => story.key);
  state.batchKeys = options.batchKeys?.length ? options.batchKeys : state.storyKeys;
  state.summary = stories.map((story) => story.summary).join(" | ");
  // Kept so the console can tell a bug from a story at a glance.
  if (stories[0]?.issueType) state.issueType = stories[0].issueType;
  state.hold = undefined;
  state.launch = {
    profile: profileOf(options),
    // The run keeps the source it first had, so resuming it from the console does not rewrite who started it.
    source: state.launch?.source ?? options.source ?? "cli",
    ...((state.launch?.startedBy ?? options.startedBy) ? { startedBy: state.launch?.startedBy ?? options.startedBy } : {}),
    account: options.account,
    runtime: options.runtime,
    updateStatus: options.updateStatus,
    skipSubtasks: options.skipSubtasks,
    prMode,
    delivery,
  };
}

/** How documents link to a story: its tracker page, or the written story's markdown file for a story not yet published. */
function linksFor(stories: Story[], tracker: TrackerDeps, local: boolean | undefined, paths: AgentConfig["paths"]): IssueLinks {
  if (!local) return { label: tracker.label, browseUrl: (key) => tracker.browseUrl(key) };
  return {
    label: "Story",
    browseUrl: (key) => {
      const story = stories.find((item) => item.key === key || item.storyId === key);
      return story?.storyId ? path.relative(paths.workspaceRoot, storyMarkdownPath(paths, story.storyId)) : key;
    },
  };
}

/** The shape of the run, kept with it so a resumed run is started with the same flags. */
function profileOf(options: CliOptions): RunProfile | undefined {
  const profile: RunProfile = {
    ...(options.effort ? { effort: options.effort } : {}),
    ...(options.enable?.length ? { enable: options.enable } : {}),
    ...(options.gates?.length ? { gates: options.gates } : {}),
    ...(options.withSuites?.length ? { withSuites: options.withSuites } : {}),
    ...(options.skipSuites?.length ? { skipSuites: options.skipSuites } : {}),
    ...(options.tiers?.length ? { tiers: options.tiers } : {}),
    ...(options.skip?.length ? { skip: options.skip } : {}),
    ...(options.writeTests ? { writeTests: true } : {}),
    ...(options.fixAttempts !== undefined ? { fixAttempts: options.fixAttempts } : {}),
  };
  return Object.keys(profile).length ? profile : undefined;
}
