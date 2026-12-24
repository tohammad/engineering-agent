import path from "node:path";

import { RunContext } from "../core/deps.js";
import { storyMarkdownPath } from "../core/story-doc.js";
import { Phase } from "../../types.js";
import { withUsageContext } from "../../platform/usage/context.js";

import { closeoutStage } from "./closeout.js";
import { developStage } from "./coder.js";
import { investigateBugStage } from "./investigator.js";
import { planStage } from "./planner.js";
import { pullRequestStage } from "./pull-request.js";
import { deployStage, mergeStage } from "./releaser.js";
import { deployTestStage } from "./deploy-tests.js";
import { reviewStage } from "./reviewer.js";
import { testDesignStage } from "./test-design.js";
import { ensureWorkspace, needsWorkspace } from "./workspace.js";
import { developerTestStage, integrationTestStage } from "./tester.js";
import { testKitStage } from "./test-kit.js";

/** Runs one stage of a run. Gates are handled by the run loop and never reach here. */
export function executeStage(phase: Phase, run: RunContext) {
  // Every agent call this stage makes is counted against the story and application it is for.
  return withUsageContext({ runKey: run.state.storyKey, applicationId: run.app.id }, () => executeStageInner(phase, run));
}

async function executeStageInner(phase: Phase, run: RunContext) {
  if (needsWorkspace(phase, run)) await ensureWorkspace(run);
  switch (phase) {
    case "story_writing":
      return announceStory(run);
    case "bug_investigation":
      return investigateBugStage(run);
    case "impact_analysis":
      return planStage(run);
    case "test_design":
      return testDesignStage(run);
    case "development":
      return developStage(run);
    case "developer_testing":
      return developerTestStage(run);
    case "integration_testing":
      return integrationTestStage(run);
    case "test_kit":
      return testKitStage(run);
    case "pull_request":
      return pullRequestStage(run);
    case "pr_review":
      return reviewStage(run);
    case "merge":
      return mergeStage(run);
    case "deploy":
      return deployStage(run);
    case "deploy_tests":
      return deployTestStage(run);
    case "tracker_closeout":
      return closeoutStage(run);
    default:
      throw new Error(`Stage ${phase} has nothing to run.`);
  }
}

function announceStory(run: RunContext) {
  const { config, stories, log } = run;
  const id = stories[0]?.storyId;
  const keys = stories.map((story) => story.key).join(", ");
  log(id ? `Story file: ${path.relative(config.paths.workspaceRoot, storyMarkdownPath(config.paths, id))}` : `Story: ${keys}`);
}
