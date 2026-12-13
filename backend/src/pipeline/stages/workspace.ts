import fs from "node:fs";
import path from "node:path";
import { subtaskFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { loadDesignSystem } from "../design/index.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { prepareWorkspace, remoteHasBranch, removeWorktreeIfSafe, repositoriesInSubtasks } from "../../platform/workspace/worktrees.js";

/** Stages that read or change the product code. Planning, merging, and deploying work from the main checkouts or from Jenkins. */
const codeStages = new Set(["development", "developer_testing", "integration_testing", "pull_request", "pr_review"]);

export function touchesCode(phase: string) {
  return codeStages.has(phase);
}

/** The application's own default branch, before a run's explicit base (a Target branch, or --base) replaced it. */
function applicationDefault(run: RunContext) {
  return run.config.applications.find((item) => item.id === run.app.id)?.default_branch ?? run.app.default_branch;
}

/**
 * Whether this stage needs the run's own checkouts. Planning normally reads the main checkouts, but a run that starts from another branch
 * (a story stacked on the one before it) must be planned on that branch's code, which the main checkouts do not have.
 */
export function needsWorkspace(phase: string, run: RunContext) {
  return touchesCode(phase) || (phase === "impact_analysis" && (run.app.default_branch !== applicationDefault(run) || Boolean(run.scope.startFrom)));
}

/**
 * The application with each repository's base set to the branch its story branch was started from. "What this story changed" is the diff
 * against it, which the reviewer, the related tests and the prompt use. The pull request still goes to the real base (run.app).
 */
export function changeBaseApp(run: Pick<RunContext, "app" | "state">) {
  const starts = run.state.workspace?.starts;
  if (!starts || Object.keys(starts).length === 0) return run.app;
  return { ...run.app, repositories: run.app.repositories.map((repo) => (starts[repo.name] ? { ...repo, baseBranch: starts[repo.name] } : repo)) };
}

/** Where each repository's story branch starts: the run's start point where that repository has it, otherwise the base. */
async function startsFor(run: RunContext, main: string, repositories: string[]) {
  const starts: Record<string, string> = { ...(run.state.workspace?.starts ?? {}) };
  const from = run.scope.startFrom;
  if (!from) return starts;
  for (const name of repositories) {
    const repo = run.app.repositories.find((item) => item.name === name);
    if (!repo || name in starts) continue;
    if (await remoteHasBranch(path.join(main, repo.path), from)) starts[name] = from;
    else run.log(`${name} has no ${from} branch, so its story branch starts from ${repo.baseBranch || run.app.default_branch}.`);
  }
  return starts;
}

/**
 * A run that starts from another story's branch uses it in every repository, but that branch exists only where the other story changed
 * something. A repository without it starts from the application's default branch, and its pull request goes there.
 */
async function withMissingBasesReplaced(run: RunContext, main: string, repositories: string[]) {
  const { app, log } = run;
  const fallback = applicationDefault(run);
  if (fallback === app.default_branch) return app;
  const replaced = new Map<string, string>();
  for (const name of repositories) {
    const repo = app.repositories.find((item) => item.name === name);
    if (!repo || repo.baseBranch) continue;
    if (!(await remoteHasBranch(path.join(main, repo.path), app.default_branch))) replaced.set(name, fallback);
  }
  if (replaced.size === 0) return app;
  log(`${[...replaced.keys()].join(", ")} has no ${app.default_branch} branch, so it starts from ${fallback}.`);
  return { ...app, repositories: app.repositories.map((repo) => (replaced.has(repo.name) ? { ...repo, baseBranch: replaced.get(repo.name) } : repo)) };
}

/** Folders outside a run's worktrees that its agents still need to read: attachments, the plan, written stories. */
function readableFolders(run: RunContext) {
  const { outputs } = run.config.paths;
  // The application's design system lives in its config folder, outside the worktrees, and the agent follows it.
  const design = loadDesignSystem(run.app)?.dir;
  return [outputs.attachments, outputs.impactAnalysis, outputs.stories, outputs.testPlans, outputs.rootCause, ...(design ? [design] : [])].filter((folder) => fs.existsSync(folder));
}

/**
 * Gives the run its own checkouts before its first code stage, when the application isolates runs. From then on
 * run.config and the agent point at them, so every prompt, suite, and review names the run's worktrees. The saved
 * run remembers them, so a resumed run goes back to the same ones.
 */
export async function ensureWorkspace(run: RunContext) {
  const { state, deps, log } = run;
  if (run.app.isolation.mode !== "worktree") return;
  if (!run.scope.isolated && !run.scope.localWorkspace) {
    log("Isolation needs the agent to run on this machine. This run edits the repositories where it works.");
    return;
  }
  if (!run.scope.isolated && !deps.agent.inWorkspace) {
    log("This agent cannot work in another folder, so the run uses the shared checkouts.");
    return;
  }
  const main = state.workspace?.main ?? run.config.paths.workspaceRoot;
  const root = state.workspace?.root ?? path.resolve(main, run.app.isolation.root, state.storyKey);
  // A run planned in its own checkouts got them before the plan named its repositories. The ones the plan adds join them here.
  const repositories = [...new Set([...(state.workspace?.repositories ?? []), ...chooseRepositories(run)])];
  if (run.scope.isolated && repositories.every((name) => run.scope.isolated!.repositories.includes(name))) return;
  run.app = await withMissingBasesReplaced(run, main, repositories);
  const starts = await startsFor(run, main, repositories);
  const ready = await prepareWorkspace({
    // A new story branch is created from its start point; an existing one is reused as it is.
    app: changeBaseApp({ app: run.app, state: { ...state, workspace: { root, main, repositories, ready: [], starts } } }),
    workspaceRoot: main,
    root,
    repositories,
    branch: run.scope.branch,
    base: run.app.default_branch,
    ready: state.workspace?.ready ?? [],
    log,
  });
  if (!state.workspace) {
    // The agent that planned worked in the main checkouts. Its session cannot follow the run into the worktrees.
    state.agentId = undefined;
    state.latestRunId = undefined;
  }
  state.workspace = { root, main, repositories, ready, ...(Object.keys(starts).length ? { starts } : {}) };
  saveState(run.config.paths.stateDir, state);
  if (!run.scope.isolated) {
    run.config = { ...run.config, paths: { ...run.config.paths, workspaceRoot: root } };
    run.deps = { ...deps, agent: deps.agent.inWorkspace!(root, readableFolders(run)) };
    log(`Workspace for this run: ${root}`);
  }
  run.scope.isolated = { repositories };
}

/** The same agent, in the run's worktrees when it has them. Used for a second reviewer built before the run had a workspace. */
export function inRunWorkspace(run: RunContext, runners: AgentRunners) {
  return run.scope.isolated && runners.inWorkspace ? runners.inWorkspace(run.config.paths.workspaceRoot, readableFolders(run)) : runners;
}

/**
 * Which repositories get a worktree: the ones the plan's subtasks name, plus the ones the operator tagged files in.
 * Without either, the application's isolation.repositories, and then every repository.
 */
function chooseRepositories(run: RunContext) {
  const { app, stories, state, log } = run;
  const chosen = new Set<string>();
  for (const story of stories) {
    const file = subtaskFile(run.config.paths, story.key);
    if (fs.existsSync(file)) for (const name of repositoriesInSubtasks(fs.readFileSync(file, "utf8"), app.repositories)) chosen.add(name);
  }
  for (const tagged of state.brief?.files ?? []) chosen.add(tagged.repository);
  if (chosen.size === 0) {
    const fallback = app.isolation.repositories.length ? app.isolation.repositories : app.repositories.map((repo) => repo.name);
    log(`The plan names no repository. Preparing ${fallback.join(", ")}.`);
    return fallback;
  }
  return app.repositories.map((repo) => repo.name).filter((name) => chosen.has(name));
}

/** After the last merge, removes the run's worktrees that hold nothing the remote lacks. The branches stay. */
export async function cleanupWorkspace(run: RunContext) {
  const { app, state, log } = run;
  const workspace = state.workspace;
  if (!workspace || workspace.removed || app.isolation.cleanup !== "merged") return;
  const urls = state.pullRequests.filter((pr) => pr.url).map((pr) => pr.url);
  const merged = new Set((state.merges ?? []).filter((merge) => merge.merged).map((merge) => merge.url));
  if (urls.length === 0 || !urls.every((url) => merged.has(url!))) return;
  let kept = 0;
  for (const name of workspace.repositories) {
    const repo = app.repositories.find((item) => item.name === name);
    if (!repo) continue;
    const removed = await removeWorktreeIfSafe(path.join(workspace.main, repo.path), path.join(workspace.root, repo.path), run.scope.branch);
    if (!removed) kept += 1;
  }
  if (kept === 0) {
    workspace.removed = true;
    saveState(run.config.paths.stateDir, state);
    try {
      fs.rmdirSync(workspace.root);
    } catch {
      // Left in place when something else is in it.
    }
    log(`Removed the run's worktrees. The branch ${run.scope.branch} stays.`);
  } else {
    log(`Left ${kept} worktree${kept === 1 ? "" : "s"} in ${workspace.root}: they hold changes the remote does not have.`);
  }
}
