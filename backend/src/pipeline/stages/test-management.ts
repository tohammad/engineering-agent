import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { combinedCaseResults } from "./evidence.js";
import { createXray, statusOf, TestManager } from "../testing/xray.js";
import { TestPlan } from "../../types.js";

import { commentsEnabled } from "./comments.js";
import { moveThrough } from "./subtasks.js";

function managerFor(run: RunContext): TestManager | undefined {
  const { app, deps } = run;
  if (deps.testManagerFor) return deps.testManagerFor(app);
  return app.testManagement ? createXray(app.testManagement) : undefined;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Creates a Test for each designed case in the test management tool and links it to its story. A failure is logged
 * and never stops the run: the plan is also saved as files, and the tool is a place to see it, not a dependency.
 */
export async function publishTestPlan(run: RunContext, plan: TestPlan) {
  const { app, state, stories, deps, log } = run;
  const settings = app.testManagement;
  const manager = managerFor(run);
  if (!manager || !settings?.publish || plan.cases.length === 0) return;
  const project = settings.project ?? stories[0]?.projectKey;
  if (!project) return;
  try {
    const keys = await manager.createTests(plan, project);
    for (const item of plan.cases) item.testKey = keys[item.id] ?? item.testKey;
    // The test management tool makes the Test as its own user, so the Test is given to the signed-in Jira account here.
    for (const item of plan.cases) if (item.testKey && deps.tracker.assignToMe) await deps.tracker.assignToMe(item.testKey);
    const linked: string[] = [];
    for (const item of plan.cases) {
      const storyKey = item.criterion.split("#")[0];
      if (!item.testKey || !deps.tracker.linkIssues || stories.find((story) => story.key === storyKey)?.local) continue;
      await deps.tracker.linkIssues(settings.linkType, item.testKey, storyKey).then(
        () => void linked.push(item.testKey!),
        (error) => log(`Could not link ${item.testKey} to ${storyKey}: ${message(error)}`)
      );
    }
    // Everything the agent makes for a story sits under the story's epic too, so an epic shows its tests as well. This is
    // best effort: if the tracker will not take a test under an epic, the tests stay linked to their stories.
    if (deps.tracker.setParent) {
      for (const story of stories.filter((item) => item.epicKey && !item.local)) {
        for (const item of plan.cases.filter((candidate) => candidate.testKey && candidate.criterion.startsWith(`${story.key}#`))) {
          await deps.tracker.setParent(item.testKey!, story.epicKey!).catch((error) => log(`Could not put ${item.testKey} under epic ${story.epicKey}: ${message(error)}. It stays linked to ${story.key}.`));
        }
      }
    }
    state.testPlan = plan;
    state.testManagement = { ...state.testManagement, tool: manager.label, publishedAt: new Date().toISOString() };
    saveState(run.config.paths.stateDir, state);
    log(`${manager.label}: created ${Object.keys(keys).length} test${Object.keys(keys).length === 1 ? "" : "s"} (${Object.values(keys).slice(0, 6).join(", ")}${Object.keys(keys).length > 6 ? ", ..." : ""}) and linked ${linked.length}.`);
    if (commentsEnabled(run.workflow)) {
      for (const story of stories.filter((item) => !item.local)) {
        const own = plan.cases.filter((item) => item.testKey && item.criterion.startsWith(`${story.key}#`));
        if (own.length) await deps.tracker.addComment(story.key, `${manager.label} tests created for ${story.key}: ${own.map((item) => `${item.testKey} (${item.id})`).join(", ")}`).catch(() => {});
      }
    }
  } catch (error) {
    log(`${manager.label}: could not publish the test cases: ${message(error)}`);
  }
}

/** Sends each case's result to a Test Execution at the end of the run. Cases with no run are sent as TODO, never as passed. */
export async function pushTestResults(run: RunContext) {
  const { app, state, stories, deps, log } = run;
  const settings = app.testManagement;
  const plan = state.testPlan;
  const manager = managerFor(run);
  if (!manager || !settings?.pushResults || !plan) return;
  const project = settings.project ?? stories[0]?.projectKey;
  const results = plan.cases
    .filter((item) => item.testKey)
    .map((item) => {
      const result = combinedCaseResults(state)?.[item.id];
      return { testKey: item.testKey!, status: statusOf(result), comment: result === "passed" ? `Passed in the suites the orchestrator ran (branch ${run.scope.branch}).` : result === "failed" ? "Failed in the suites the orchestrator ran." : item.automation === "manual" ? "Manual case: no result recorded." : "No automated test with this case id ran." };
    });
  if (!project || results.length === 0) return;
  try {
    const execution = await manager.importResults({
      project,
      summary: `Execution of ${stories.map((story) => story.key).join(", ")} on ${run.scope.branch}`,
      description: `Run by ${run.config.product.name}. Results are from the suites the orchestrator ran; a case with no matching automated test is TODO.`,
      executionKey: state.testManagement?.executionKey,
      results,
    });
    if (run.workflow.tracker_updates && run.workflow.tracker.test_case_status_path) {
      for (const item of results) {
        const path = item.status === "PASSED" ? run.workflow.tracker.test_case_status_path.passed : item.status === "FAILED" ? run.workflow.tracker.test_case_status_path.failed : [];
        await moveThrough(run, item.testKey, path);
      }
    }
    state.testManagement = { tool: manager.label, ...state.testManagement, executionKey: execution.key, resultsAt: new Date().toISOString() };
    saveState(run.config.paths.stateDir, state);
    log(`${manager.label}: results sent to ${execution.key} (${results.filter((item) => item.status === "PASSED").length} passed, ${results.filter((item) => item.status === "FAILED").length} failed, ${results.filter((item) => item.status === "TODO").length} to do).`);
    if (commentsEnabled(run.workflow)) {
      for (const story of stories.filter((item) => !item.local)) await deps.tracker.addComment(story.key, `${manager.label} test execution ${execution.key}: ${results.filter((item) => item.status === "PASSED").length} of ${results.length} cases passed.`).catch(() => {});
    }
  } catch (error) {
    log(`${manager.label}: could not send the results: ${message(error)}`);
  }
}
