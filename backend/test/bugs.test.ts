import assert from "node:assert/strict";
import test from "node:test";
import { normalizeWorkflowConfig, resolveWorkflow } from "../src/platform/config/index.js";
import { planPhases, phaseIsReadOnly, phaseLabels } from "../src/platform/run/phases.js";
import { liveView } from "../src/pipeline/live/progress.js";
import { markdownToAdf } from "../src/connectors/trackers/jira/markdown.js";
import { readRootCause, reportBody, rootCauseComment } from "../src/pipeline/stages/investigator.js";

const workflowConfig = normalizeWorkflowConfig({ defaults: { story_writing: false, impact_analysis: true, create_impact_analysis_subtask: true, development: true, create_development_subtask: true, unit_tests: true, developer_testing: false, create_developer_testing_subtask: false, integration_testing: true, create_integration_testing_subtask: true, create_pr: true, tracker_updates: true } });

test("investigating a bug plans one read-only stage, and resolving it plans the fix and the pull request", () => {
  const investigate = planPhases(resolveWorkflow(workflowConfig, "investigate-bug", [], {}, {}));
  assert.deepEqual(investigate, ["bug_investigation", "tracker_closeout"]);
  const resolve = planPhases(resolveWorkflow(workflowConfig, "resolve-bug", [], {}, {}));
  assert.deepEqual(resolve, ["bug_investigation", "development", "integration_testing", "pull_request", "tracker_closeout"]);
  assert.ok(!resolve.includes("impact_analysis"), "the investigation replaces the impact analysis");
  assert.ok(phaseIsReadOnly("bug_investigation"));
  assert.equal(phaseLabels("Jira").bug_investigation, "Investigate bug");
  assert.ok(!planPhases(resolveWorkflow(workflowConfig, "full", [], {}, {})).includes("bug_investigation"), "a story run never investigates");
});

test("a command of the same name in workflow.yaml replaces the built-in bug mode", () => {
  const own = normalizeWorkflowConfig({ defaults: { story_writing: false, impact_analysis: true, create_impact_analysis_subtask: true, development: true, create_development_subtask: true, unit_tests: true, developer_testing: false, create_developer_testing_subtask: false, integration_testing: true, create_integration_testing_subtask: true, create_pr: true, tracker_updates: true }, commands: { "resolve-bug": { all: true, bug_investigation: true, create_pr: false } } });
  assert.ok(!planPhases(resolveWorkflow(own, "resolve-bug", [], {}, {})).includes("pull_request"));
});

test("the report is the reply without its closing json, and the root cause is read from that json", () => {
  const reply = [
    "# Root cause report: B-1 – Invoice total is wrong",
    "## Summary\nRounding happens before tax.",
    "```json",
    JSON.stringify({ implementationSummary: "Rounds before tax", rootCause: { summary: "Total is rounded before tax is added", confidence: "HIGH", suspectFiles: ["api/src/invoice.js:88", ""], proposedFix: "Round after tax" } }),
    "```",
  ].join("\n");
  assert.equal(reportBody(reply), "# Root cause report: B-1 – Invoice total is wrong\n## Summary\nRounding happens before tax.");
  const cause = readRootCause(reply, "/r/ROOT_CAUSE_B-1.md", new Date("2026-10-28T10:00:00Z"));
  assert.deepEqual(cause, { file: "/r/ROOT_CAUSE_B-1.md", summary: "Total is rounded before tax is added", confidence: "high", suspectFiles: ["api/src/invoice.js:88"], proposedFix: "Round after tax", at: "2026-10-28T10:00:00.000Z" });
  const thin = readRootCause("# Report\n```json\n" + JSON.stringify({ implementationSummary: "Only a guess", rootCause: { confidence: "certain" } }) + "\n```", "/r/x.md");
  assert.equal(thin.summary, "Only a guess");
  assert.equal(thin.confidence, "low", "an unknown confidence is treated as low");
  assert.equal(reportBody("No json here"), "No json here");
});

test("the comment on the bug leads with the root cause, then the full report", () => {
  const comment = rootCauseComment("Agent", "B-1", { file: "f", summary: "Rounds before tax", confidence: "medium", suspectFiles: ["a.js:1"], proposedFix: "Round after tax", at: "" }, "# Report body");
  assert.ok(comment.startsWith("## Root cause found: B-1\n\n**Confidence: medium.** Rounds before tax"));
  assert.match(comment, /\*\*Proposed fix:\*\* Round after tax/);
  assert.match(comment, /- `a\.js:1`/);
  assert.match(comment, /attached to this bug as ROOT_CAUSE_B-1\.md/);
  assert.ok(comment.endsWith("# Report body"));
});

test("a report becomes a Jira document with real headings, lists, code, and bold", () => {
  const doc = markdownToAdf(["# Title", "A **bold** word and `code`.", "", "- one", "- two", "", "1. first", "2. second", "", "```js", "const a = 1;", "```", "", "| A | B |", "|---|---|", "| 1 | 2 |"].join("\n")) as { content: Array<Record<string, unknown>> };
  const types = doc.content.map((node) => node.type);
  assert.deepEqual(types, ["heading", "paragraph", "bulletList", "orderedList", "codeBlock", "codeBlock"]);
  const paragraph = doc.content[1].content as Array<{ text: string; marks?: Array<{ type: string }> }>;
  assert.deepEqual(paragraph.map((part) => [part.text, part.marks?.[0]?.type]), [["A ", undefined], ["bold", "strong"], [" word and ", undefined], ["code", "code"], [".", undefined]]);
  assert.equal(((doc.content[4].attrs as { language: string }).language), "js");
  assert.equal(((doc.content[5].content as Array<{ text: string }>)[0].text), "A  |  B\n1  |  2");
});

test("a bug investigation shows the root cause in the live comment, and no branch, tests, or criteria", () => {
  const run = {
    state: { completedPhases: [], pullRequests: [], rootCause: { summary: "Rounds before tax", confidence: "high", suspectFiles: ["a.js:1"], proposedFix: "Round after tax" }, evidence: { summary: { verified: 0, total: 5 }, risk: { level: "medium" } } },
    stories: [{ key: "B-1" }],
    config: { product: { name: "Agent" } },
    scope: { branch: "B-1" },
    deps: { tracker: { label: "Jira" } },
    workflow: { bug_investigation: true, development: false },
  };
  const view = liveView(run as never, ["bug_investigation"], "completed", { tests: "4 passed, 0 failed (unit)" });
  const labels = view.facts.map((fact) => fact.label);
  assert.deepEqual(labels, ["Root cause (high confidence)", "Proposed fix", "Look at", "Full report"]);
  const fix = liveView({ ...run, workflow: { bug_investigation: true, development: true } } as never, ["development"], "running", {});
  assert.ok(fix.facts.some((fact) => fact.label === "Branch"));
});
