import { writeFields } from "../grooming/fields.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";
import { testRunComment, type TestRunRecord } from "./store.js";

/** What a run's results are told to a story's readers: a comment, and the "AI Test results" field when the installation has one. */
export function testRunFieldValue(record: TestRunRecord): string {
  const t = record.totals;
  return `${record.verdict.toUpperCase()}: ${t.passed} passed, ${t.failed} failed${t.errored ? `, ${t.errored} could not run` : ""} (${record.stage === "deploy" ? record.environment ?? "deployed" : "local"}, ${record.finishedAt.slice(0, 16).replace("T", " ")} UTC)`;
}

/**
 * Tells the story how a test run went, in the same words whoever ran it (the pipeline, or a person from the console), so Jira and the
 * console show the same cases and results. A story that exists only here (a draft) has no Jira issue to tell.
 */
export async function announceTestRun(record: TestRunRecord, deps: { tracker: Pick<IssueTracker, "addComment"> & Partial<Pick<IssueTracker, "setFields">>; stories: Array<{ key: string; local?: boolean }>; fieldName?: string; consoleUrl?: string; link?: string; log: (line: string) => void }) {
  const real = deps.stories.filter((item) => !item.local);
  const text = testRunComment(record, deps.consoleUrl ? `${deps.consoleUrl.replace(/\/+$/, "")}/${deps.link ?? ""}` : undefined);
  for (const story of real) await deps.tracker.addComment(story.key, text).catch((error) => deps.log(`Could not post the test results on ${story.key}: ${error instanceof Error ? error.message : String(error)}`));
  if (deps.fieldName) {
    const value = testRunFieldValue(record);
    for (const story of real) await writeFields(deps.tracker as IssueTracker, story.key, { [deps.fieldName]: value }, deps.log);
  }
}
