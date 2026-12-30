import { SubtaskKind } from "./options.js";
import { Story } from "./run.js";

export interface WorkflowGates {
  approve_before_implementation: boolean;
  approve_before_pr: boolean;
  approve_before_merge: boolean;
  approve_before_deploy: boolean;
}

/** The stages after the pull request. All are off unless the run asks for them. */
export interface WorkflowDelivery {
  review: boolean;
  merge: boolean;
  deploy: boolean;
  /** Deploy before the merge stage instead of after it. */
  deployFirst: boolean;
  /** Run the environment's tests after the deploy. */
  deployTests?: boolean;
}

export type SubtaskIssueTypes = Record<SubtaskKind, string>;

export type SubtaskTitles = Record<SubtaskKind, string>;

export interface TrackerWorkflowSettings {
  update_status: boolean;
  add_comments: boolean;
  create_subtasks: boolean;
  start_status: string;
  pull_request_status: string;
  /** Move each stage's sub-task to subtask_start_status when its stage begins and along subtask_done_path when it finishes. */
  update_subtask_status?: boolean;
  subtask_start_status?: string;
  /** Statuses to pass through, in order, to reach done. A step the issue has no transition to is skipped. */
  subtask_done_path?: string[];
  /** Statuses to pass through for a designed test case's Jira issue, by the result of its run. */
  test_case_status_path?: { passed: string[]; failed: string[] };
  subtask_issue_type: string;
  subtask_issue_types: SubtaskIssueTypes;
  subtask_titles: SubtaskTitles;
  /** Issue type used when a written story is published, such as Story. */
  story_issue_type: string;
  /** Keep one comment on each story up to date with the run's stages and activity, edited in place. */
  live_progress?: boolean;
  /** The least time between two edits of that comment. Stage changes are never held back. */
  live_interval_seconds?: number;
}

export interface Workflow {
  /** Design test cases for each acceptance criterion before the code is written. Off unless workflow.yaml turns it on. */
  test_design?: boolean;
  /** This run asked for test design by name (--with=test-design), so it is planned even when nothing is built or tested, as in an analysis-only run. */
  test_design_requested?: boolean;
  /** Write a test kit for the story after its tests (the messages to send and the log lines that prove each step), run it on the local services, and put the results in the pull request. Off unless workflow.yaml or the run turns it on. */
  test_kit?: boolean;
  /** Draft a tracker story from a requirement. Off unless the run is writing a story. */
  story_writing: boolean;
  /** Find the root cause of a bug and write the report. On only in the investigate-bug and resolve-bug modes. */
  bug_investigation?: boolean;
  impact_analysis: boolean;
  create_impact_analysis_subtask: boolean;
  development: boolean;
  create_development_subtask: boolean;
  unit_tests: boolean;
  developer_testing: boolean;
  create_developer_testing_subtask: boolean;
  integration_testing: boolean;
  create_integration_testing_subtask: boolean;
  create_pr: boolean;
  tracker_updates: boolean;
  /** False: this run posts no comment on its stories, whatever the installation's settings say. */
  tracker_comments?: boolean;
  gates: WorkflowGates;
  delivery: WorkflowDelivery;
  tracker: TrackerWorkflowSettings;
}

export type Phase =
  | "story_writing"
  /** Finding the root cause of a bug, read-only. Replaces impact analysis in the bug modes. */
  | "bug_investigation"
  | "impact_analysis"
  | "gate_implementation"
  | "test_design"
  | "development"
  | "developer_testing"
  | "integration_testing"
  /** Writing the story's test kit and running it on the local services. */
  | "test_kit"
  | "gate_pr"
  | "pull_request"
  | "pr_review"
  | "gate_merge"
  | "merge"
  | "gate_deploy"
  | "deploy"
  | "deploy_tests"
  | "tracker_closeout"
  /** Reading a pull request for a report. Not part of a run. */
  | "pr_report"
  /** Checking a story for readiness before it is implemented. Not part of a run. */
  | "grooming";

export type Gate = "gate_implementation" | "gate_pr" | "gate_merge" | "gate_deploy";
