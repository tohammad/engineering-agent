import fs from "node:fs";
import path from "node:path";

import { impactAnalysisFile, testPlanFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { criteriaOf } from "../evidence/criteria.js";
import { gapPrompt, parseTestPlan, testDesignPrompt, testPlanComment, testPlanMarkdown } from "../testing/plan.js";
import { scenarioPrompt } from "../scenarios/index.js";
import { TestPlan } from "../../types.js";

import { followUpAgent, runAgent } from "./agent.js";
import { commentsEnabled } from "./comments.js";
import { publishTestPlan } from "./test-management.js";

/**
 * Test designer: before any code is written, turns each acceptance criterion into test cases (positive and negative,
 * the level to automate each at, and the data each needs), and lists the existing tests the change could break.
 * Read-only. The plan is checked here: a criterion with no negative case is asked for once more, then reported as a gap.
 */
export async function testDesignStage(run: RunContext) {
  const { app, config, stories, state, scope, log } = run;
  const criteria = criteriaOf(stories);
  const key = stories.length === 1 ? stories[0].key : scope.branch;
  const impact = impactAnalysisFile(config.paths, key);
  const prompt = testDesignPrompt({
    app,
    stories,
    criteria,
    branch: scope.branch,
    impactAnalysis: fs.existsSync(impact) ? path.relative(config.paths.workspaceRoot, impact) : undefined,
    testData: app.integration.testData ? { prefix: app.integration.testData.prefix, seed: app.integration.testData.seed.map((step) => step.command) } : undefined,
    suites: app.integration.suites.map((suite) => ({ name: suite.name, repository: suite.repository, command: suite.command })),
    scenarios: scenarioPrompt(run.scope.scenarioPicked ?? { chosen: [], others: [] }, "designer"),
  });
  const storyKeys = stories.map((story) => story.key);

  let snapshot = await runAgent(run, "test_design", prompt);
  let plan = parseTestPlan(snapshot.result ?? "", criteria, storyKeys);
  if (!plan) {
    log("The test plan was not readable. Asking again.");
    snapshot = await followUpAgent(run, "test_design", `${prompt}\n\nYour last reply had no readable json block. Reply again with the summary and the json block in the format above.`);
    plan = parseTestPlan(snapshot.result ?? "", criteria, storyKeys);
  }
  if (!plan) throw new Error("The agent did not return a readable test plan twice. Run the stage again, or turn off workflow.test_design.");

  if (plan.gaps.length > 0) {
    log(`The test plan has gaps: ${plan.gaps.join(" ")} Asking for them.`);
    snapshot = await followUpAgent(run, "test_design", gapPrompt(plan.gaps));
    const better = parseTestPlan(snapshot.result ?? "", criteria, storyKeys);
    if (better && better.gaps.length <= plan.gaps.length && better.cases.length >= plan.cases.length) plan = better;
  }
  if (plan.gaps.length > 0) log(`Still not covered: ${plan.gaps.join(" ")}`);

  // Count the scenarios the cases rely on, so QA can see which ones are used and which are not.
  const used = [...new Set(plan.cases.map((item) => item.scenario ?? "").filter((id) => id && !id.startsWith("new:")))];
  if (used.length > 0) await run.deps.scenarios?.touch(app.id, used).catch((error) => log(`Could not count the use of test data scenarios: ${error instanceof Error ? error.message : String(error)}`));

  state.testPlan = plan;
  run.scope.testPlan = plan;
  saveState(config.paths.stateDir, state);
  writePlan(run, key, plan);
  const automated = plan.cases.filter((item) => item.automation !== "manual").length;
  log(`Test plan: ${plan.cases.length} cases for ${criteria.length} criteria (${automated} to automate).`);

  if (commentsEnabled(run.workflow)) {
    const body = testPlanComment(config.product.name, plan);
    for (const story of stories.filter((item) => !item.local)) await run.deps.tracker.addComment(story.key, body).catch(() => {});
  }
  await publishTestPlan(run, plan);
}

function writePlan(run: RunContext, key: string, plan: TestPlan) {
  const md = testPlanFile(run.config.paths, key);
  fs.mkdirSync(path.dirname(md), { recursive: true });
  fs.writeFileSync(md, `${testPlanMarkdown(plan)}\n`);
  fs.writeFileSync(testPlanFile(run.config.paths, key, "json"), JSON.stringify(plan, null, 2));
  run.log(`Test plan: ${path.relative(run.config.paths.workspaceRoot, md)}`);
}
