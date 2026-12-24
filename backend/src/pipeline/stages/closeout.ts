import path from "node:path";

import { RunContext } from "../core/deps.js";

import { closeoutComment, commentsEnabled } from "./comments.js";
import { evidenceFieldValues, writeFields } from "../grooming/fields.js";
import { stampDate } from "../grooming/dates.js";
import { buildReleaseReport, evidenceComment } from "./evidence.js";
import { pushTestResults } from "./test-management.js";

/**
 * Closes out the story: writes the release notes and evidence report, then moves the tracker status and comments the
 * result, when the workflow asks for it. The report is written even when tracker updates are off.
 */
export async function closeoutStage(run: RunContext) {
  const { workflow, stories, state, deps, log } = run;
  const { tracker } = deps;
  const keys = stories.map((story) => story.key).join(", ");

  // A bug investigation changes no code, so there are no test results, release notes, or criteria to report.
  const investigateOnly = Boolean(workflow.bug_investigation) && !workflow.development;
  if (!investigateOnly) await pushTestResults(run);
  let report: Awaited<ReturnType<typeof buildReleaseReport>> | undefined;
  try {
    if (!investigateOnly) report = await buildReleaseReport(run);
    if (report) log(`Release notes and evidence report: ${path.relative(run.config.paths.workspaceRoot, report.file)}`);
  } catch (error) {
    // The report is a record of the run. Failing to write it must not undo a finished run.
    log(`Could not write the evidence report: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (!workflow.tracker_updates) return;
  for (const story of stories) await stampDate({ app: run.app, tracker, fillFields: run.config.intake.fillFields, log }, story, "endDate");
  if (state.evidence) for (const story of stories.filter((item) => !item.local)) await writeFields(tracker, story.key, evidenceFieldValues(state.evidence, run.config.intake.fields), log);
  const links = state.pullRequests.filter((pr) => pr.url).map((pr) => pr.url);
  if (links.length > 0 && workflow.tracker.update_status) {
    for (const story of stories) await tracker.transitionTo(story.key, workflow.tracker.pull_request_status);
  }
  if (commentsEnabled(workflow)) {
    const comment = [closeoutComment(run, keys), report ? evidenceComment(report) : ""].filter(Boolean).join("\n\n");
    for (const story of stories) await tracker.addComment(story.key, comment);
    if (report && run.scm.commentOnPullRequest) {
      for (const pr of state.pullRequests.filter((item) => item.url)) {
        await run.scm.commentOnPullRequest(pr.url!, report.markdown).catch((error) => log(`Could not post the evidence report on ${pr.url}: ${error instanceof Error ? error.message : String(error)}`));
      }
    }
  }
}
