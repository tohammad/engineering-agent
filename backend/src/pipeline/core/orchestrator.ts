import { resolveApplication } from "../../platform/config/index.js";
import { usesLocalWorkspace } from "../../connectors/engines/cursor-cloud.js";
import { CliOptions } from "../../types.js";

import { clearPause } from "./control.js";
import { OrchestratorDeps } from "./deps.js";
import { RunResult, executeRun } from "./loop.js";
import { prepareRun } from "./setup.js";
import { trackerForIssue } from "./stories.js";
import { bindStoryKey } from "./story-doc.js";

export type { OrchestratorDeps, TrackerDeps } from "./deps.js";
export type { RunResult } from "./loop.js";

export async function runOrchestrator(options: CliOptions, deps: OrchestratorDeps): Promise<RunResult> {
  const bound = bindStoryKey(options, deps.config.paths);
  const storyKeys = bound.storyKeys?.length ? bound.storyKeys : [bound.storyKey];
  const prMode = options.prMode ?? "separate";
  if (options.order === "parallel" && prMode === "separate" && storyKeys.length > 1) {
    return runParallel(bound, deps);
  }
  if (prMode === "separate" && storyKeys.length > 1) {
    return runSeparate(options, deps);
  }
  return runSingle(
    {
      ...bound,
      storyKey: storyKeys[0],
      storyKeys,
      contextKeys: options.contextKeys ?? [],
      batchKeys: options.batchKeys?.length ? options.batchKeys : storyKeys,
      prMode,
    },
    deps
  );
}

async function runSeparate(options: CliOptions, deps: OrchestratorDeps): Promise<RunResult> {
  const log = deps.log ?? console.log;
  const storyKeys = options.storyKeys;
  log(`Implementing ${storyKeys.join(", ")} as separate branches and pull requests.`);
  if (options.contextKeys.length) log(`Context: ${options.contextKeys.join(", ")}`);

  clearPause(deps.config.paths.stateDir, storyKeys.join("+"));
  let approve = options.approve;
  let last: Awaited<ReturnType<typeof runSingle>> | undefined;
  for (let index = 0; index < storyKeys.length; index += 1) {
    const storyKey = storyKeys[index];
    log(`Story ${index + 1} of ${storyKeys.length}: ${storyKey}`);
    last = await runSingle(
      {
        ...options,
        storyKey,
        storyKeys: [storyKey],
        batchKeys: storyKeys,
        prMode: "separate",
        branch: undefined,
        approve,
        approveAll: options.approveAll,
      },
      deps
    );
    if (!options.approveAll && last.approvalsConsumed) approve = false;
    if (last.state?.pendingGate) {
      const rest = storyKeys.slice(index + 1);
      if (rest.length) log(`Not started: ${rest.join(", ")}. Re-run the same command after approving ${storyKey}.`);
      break;
    }
  }
  return last!;
}

/** Why these stories cannot run at the same time, or null when they can. */
export async function parallelBlockReason(options: CliOptions, deps: OrchestratorDeps): Promise<string | null> {
  if (options.order !== "parallel" || options.storyKeys.length < 2 || options.prMode === "one") return null;
  if (deps.agent.engine === "claude" || options.runtime === "local") {
    return "These stories would share the checkouts on this machine, so they run one at a time. Choose a Cursor account and Cursor Cloud to run them at the same time, each in its own clone.";
  }
  if (options.runtime === "cloud") return null;
  const tracker = trackerForIssue(deps, options.storyKeys[0]);
  const story = await tracker.getStory(options.storyKeys[0]);
  const app = resolveApplication(deps.config.applications, story);
  if (usesLocalWorkspace(app.execution, "auto")) {
    return `${app.name} runs on this machine's checkouts, so these stories cannot run at the same time. Run them one at a time, or set where the agent runs to Cursor Cloud.`;
  }
  return null;
}

/**
 * Whether several stories started together can each be its own run, one task apiece, without getting in each other's way: reading and
 * planning change nothing, and an application that gives every run its own worktrees keeps the code apart. Otherwise they stay one run that
 * goes through them in turn, because they would share the checkouts on this machine.
 */
export async function canRunSeparately(options: CliOptions, deps: OrchestratorDeps): Promise<boolean> {
  if (options.storyKeys.length < 2 || options.prMode === "one" || options.writeStory) return false;
  if (options.planOnly || options.only === "investigate-bug" || options.only === "analysis") return true;
  try {
    const story = await trackerForIssue(deps, options.storyKeys[0]).getStory(options.storyKeys[0]);
    return resolveApplication(deps.config.applications, story).isolation.mode === "worktree";
  } catch {
    return false;
  }
}

async function runParallel(options: CliOptions, deps: OrchestratorDeps): Promise<RunResult> {
  const reason = await parallelBlockReason(options, deps);
  if (reason) throw new Error(reason);
  const log = deps.log ?? console.log;
  const storyKeys = options.storyKeys;
  log(`Starting ${storyKeys.join(", ")} at the same time. Each story has its own branch, progress, and approval.`);
  const settled = await Promise.allSettled(
    storyKeys.map((storyKey) =>
      runOrchestrator(
        { ...options, storyKey, storyKeys: [storyKey], order: "sequence", branch: undefined, batchKeys: [storyKey] },
        { ...deps, log: (line) => log(`${storyKey}: ${line}`) }
      )
    )
  );
  const failed = settled.flatMap((result, index) =>
    result.status === "rejected" ? [`${storyKeys[index]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`] : []
  );
  if (failed.length) throw new Error(failed.join("\n"));
  const finished = settled.filter((result): result is PromiseFulfilledResult<RunResult> => result.status === "fulfilled");
  return finished[finished.length - 1].value;
}

async function runSingle(options: CliOptions, deps: OrchestratorDeps): Promise<RunResult> {
  const prepared = await prepareRun(options, deps);
  if ("result" in prepared) return prepared.result;
  return executeRun(prepared.run, prepared.phases, options);
}
