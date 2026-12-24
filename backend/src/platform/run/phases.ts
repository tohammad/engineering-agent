import { Phase, SubtaskKind, SubtaskTitles, Workflow } from "../../types.js";

export function planPhases(workflow: Workflow): Phase[] {
  const phases: Phase[] = [];

  if (workflow.story_writing) phases.push("story_writing");
  if (workflow.bug_investigation) phases.push("bug_investigation");
  if (workflow.impact_analysis || workflow.create_impact_analysis_subtask) {
    phases.push("impact_analysis");
  }
  // Test design needs something to build or test, so an analysis-only run does not plan it, unless the run asked for it by name
  // (--with=test-design, as the console's "Design test cases" button does): that run is only meant to design the cases.
  if (workflow.test_design && (workflow.development || workflow.integration_testing || workflow.test_design_requested)) phases.push("test_design");
  if (workflow.gates.approve_before_implementation && (workflow.development || workflow.unit_tests)) {
    phases.push("gate_implementation");
  }
  if (workflow.development || workflow.unit_tests || workflow.create_development_subtask) {
    phases.push("development");
  }
  if (workflow.developer_testing || workflow.create_developer_testing_subtask) {
    phases.push("developer_testing");
  }
  if (workflow.integration_testing || workflow.create_integration_testing_subtask) {
    phases.push("integration_testing");
  }
  // A test kit is written for a change, so a run that builds or tests nothing has none.
  if (workflow.test_kit && (workflow.development || workflow.developer_testing || workflow.integration_testing)) phases.push("test_kit");
  if (workflow.gates.approve_before_pr && workflow.create_pr) {
    phases.push("gate_pr");
  }
  if (workflow.create_pr) phases.push("pull_request");
  const { delivery, gates } = workflow;
  if (delivery.review) phases.push("pr_review");
  const deployStages = () => {
    if (gates.approve_before_deploy) phases.push("gate_deploy");
    phases.push("deploy");
    if (delivery.deployTests) phases.push("deploy_tests");
  };
  if (delivery.deploy && delivery.deployFirst) deployStages();
  if (delivery.merge) {
    if (gates.approve_before_merge) phases.push("gate_merge");
    phases.push("merge");
  }
  if (delivery.deploy && !delivery.deployFirst) deployStages();
  if (workflow.tracker_updates) phases.push("tracker_closeout");
  return phases;
}

/** Story writing and impact analysis read the repositories and do not edit them. */
export function phaseIsReadOnly(phase: Phase) {
  return phase === "story_writing" || phase === "bug_investigation" || phase === "impact_analysis" || phase === "test_design" || phase === "pr_review" || phase === "pr_report" || phase === "grooming";
}

export const defaultSubtaskTitles: SubtaskTitles = {
  impact: "Impact Analysis",
  development: "Development",
  testing: "Developer Testing",
  integration: "Integration Testing",
};

/**
 * The issue a stage sub-task is created under. Undefined when this issue is already a sub-task:
 * Jira cannot nest one, and investigating that issue must not open another.
 */
export function stageSubtaskParent(story: { key: string; parentKey?: string }) {
  return story.parentKey ? undefined : story.key;
}

/** Finds a stage subtask by its configured title. Development matches only at the start, so Developer Testing is not taken for it. */
export function findSubtask(
  subtasks: Array<{ key: string; summary: string }>,
  kind: SubtaskKind,
  titles: SubtaskTitles = defaultSubtaskTitles
) {
  const title = escapeRegExp(titles[kind].trim());
  const pattern = kind === "development" ? new RegExp(`^${title}\\b`, "i") : new RegExp(title, "i");
  return subtasks.find((subtask) => {
    const summary = subtask.summary.trim();
    if (kind === "development" && new RegExp(escapeRegExp(titles.testing.trim()), "i").test(summary)) return false;
    return pattern.test(summary);
  });
}

export function isStageSubtaskTitle(summary: string, titles: SubtaskTitles = defaultSubtaskTitles) {
  const value = summary.trim().toLowerCase();
  return Object.values(titles).some((title) => title.trim().toLowerCase() === value);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function phaseLabels(trackerLabel: string): Record<Phase, string> {
  return {
    story_writing: "Write story",
    bug_investigation: "Investigate bug",
    impact_analysis: "Impact analysis",
    test_design: "Design test cases",
    gate_implementation: "Wait for implementation approval",
    development: "Development and unit tests",
    developer_testing: "Developer testing",
    integration_testing: "Integration tests",
    test_kit: "Test kit",
    gate_pr: "Wait for pull request approval",
    pull_request: "Open pull requests",
    pr_review: "Review pull requests",
    gate_merge: "Wait for merge approval",
    merge: "Merge pull requests",
    gate_deploy: "Wait for deploy approval",
    deploy: "Deploy",
    deploy_tests: "Test the deployment",
    pr_report: "Review pull request",
    grooming: "Groom story",
    tracker_closeout: `${trackerLabel} closeout`,
  };
}
