import { RunContext } from "../core/deps.js";

import { describePullRequests } from "./pull-request.js";
import { runAgentStage } from "./stage.js";
import { ensureSubtasks } from "./subtasks.js";
import { gatherAwsEvidence } from "./aws-evidence.js";

/** Coder: implements the story on a branch and adds unit tests for the logic it changes. */
export async function developStage(run: RunContext) {
  const { app, workflow, stories } = run;
  const keys = stories.map((story) => story.key).join(", ");
  await ensureSubtasks(
    run,
    "development",
    workflow.create_development_subtask,
    `Implement ${keys} in the affected ${app.name} repositories and add unit tests for changed business logic.`
  );
  if (!workflow.development && !workflow.unit_tests) return;
  await gatherAwsEvidence(run);
  await runAgentStage(run, "development", { save: (snapshot) => void describePullRequests(run, snapshot) });
}
