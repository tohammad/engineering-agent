import { envFlag } from "./env.js";
import { Story, SubtaskIssueTypes, SubtaskTitles, TrackerWorkflowSettings, Workflow, WorkflowGates } from "../../types.js";
import { statusPath } from "./application.js";
import { flag } from "./index.js";
import { unique } from "./util.js";

const workflowKeys: Array<keyof Omit<Workflow, "gates" | "tracker" | "delivery">> = [
  "story_writing",
  "impact_analysis",
  "create_impact_analysis_subtask",
  "development",
  "create_development_subtask",
  "unit_tests",
  "developer_testing",
  "create_developer_testing_subtask",
  "integration_testing",
  "create_integration_testing_subtask",
  "create_pr",
  "tracker_updates",
];

const skipAliases: Record<string, string> = {
  "test-design": "test_design",
  "test-kit": "test_kit",
  story: "story_writing",
  "story-writing": "story_writing",
  "impact-analysis": "impact_analysis",
  "impact-analysis-subtask": "create_impact_analysis_subtask",
  development: "development",
  "development-subtask": "create_development_subtask",
  "unit-tests": "unit_tests",
  "developer-testing": "developer_testing",
  "developer-testing-subtask": "create_developer_testing_subtask",
  integration: "integration_testing",
  "integration-testing": "integration_testing",
  "integration-testing-subtask": "create_integration_testing_subtask",
  pr: "create_pr",
  "tracker-updates": "tracker_updates",
  "jira-updates": "tracker_updates",
  "tracker-comments": "tracker_comments",
  "jira-comments": "tracker_comments",
};

/** The steps a person can switch on or off for one run, by the names --with and --skip take. */
export const runSteps = ["impact-analysis", "test-design", "development", "unit-tests", "developer-testing", "integration-testing", "test-kit", "pr"] as const;
/** The tracker sub-task of each step, also by its --with/--skip name. */
export const runSubtaskSteps = ["impact-analysis-subtask", "development-subtask", "developer-testing-subtask", "integration-testing-subtask"] as const;
/** What else a run writes to the tracker, by --with/--skip name: its comments, and its status, dates and fields. */
export const runTrackerSteps = ["tracker-comments", "tracker-updates"] as const;
const stepNames: readonly string[] = [...runSteps, ...runSubtaskSteps, ...runTrackerSteps];

export function isStepName(name: string) {
  return stepNames.includes(name);
}

/** Which steps and sub-tasks a resolved workflow has on, so the console can show them as ticked. */
export function stepsOf(workflow: Workflow): Record<string, boolean> {
  const on = { tracker_comments: true, ...workflow } as unknown as Record<string, unknown>;
  return Object.fromEntries(stepNames.map((name) => [name, on[skipAliases[name]] === true]));
}

export function resolveWorkflow(
  workflowConfig: RawWorkflow,
  mode = "full",
  skips: string[] = [],
  overrides: { updateStatus?: boolean; skipSubtasks?: boolean; enables?: string[]; gates?: string[] } = {},
  env: NodeJS.ProcessEnv = process.env
): Workflow {
  const settings = workflowConfig.tracker ?? {};
  const gates: WorkflowGates = {
    approve_before_implementation: Boolean(workflowConfig.gates?.approve_before_implementation),
    approve_before_pr: Boolean(workflowConfig.gates?.approve_before_pr),
    approve_before_merge: Boolean(workflowConfig.gates?.approve_before_merge),
    approve_before_deploy: Boolean(workflowConfig.gates?.approve_before_deploy),
  };
  // A run can ask for more approval than the defaults. It can never ask for less.
  for (const gate of overrides.gates ?? []) {
    const name = `approve_before_${gate}` as keyof WorkflowGates;
    if (name in gates) gates[name] = true;
  }
  const createSubtasks = overrides.skipSubtasks === true ? false : envFlag(env, "JIRA_CREATE_SUBTASKS") ?? settings.create_subtasks !== false;
  const tracker: TrackerWorkflowSettings = {
    update_status: overrides.updateStatus === true || (envFlag(env, "JIRA_UPDATE_STATUS") ?? settings.update_status === true),
    add_comments: envFlag(env, "JIRA_ADD_COMMENTS") ?? settings.add_comments === true,
    create_subtasks: createSubtasks,
    start_status: env.JIRA_START_STATUS || settings.start_status || "In Progress",
    pull_request_status: env.JIRA_PR_STATUS || settings.pull_request_status || "In Review",
    update_subtask_status: envFlag(env, "JIRA_UPDATE_SUBTASK_STATUS") ?? settings.update_subtask_status === true,
    subtask_start_status: settings.subtask_start_status || "In Progress",
    subtask_done_path: statusPath(settings.subtask_done_path, ["In Progress", "Done"]),
    test_case_status_path: {
      passed: statusPath(settings.test_case_status_path?.passed, ["In Progress", "Done"]),
      failed: statusPath(settings.test_case_status_path?.failed, ["In Progress"]),
    },
    subtask_issue_type: env.JIRA_SUBTASK_ISSUE_TYPE || settings.subtask_issue_type || "Sub-task",
    subtask_issue_types: kindMap(settings.subtask_issue_types, { impact: "Sub-task", development: "Sub-task", testing: "Sub-task", integration: "Sub-task" }),
    subtask_titles: kindMap(settings.subtask_titles, {
      impact: "Impact Analysis",
      development: "Development",
      testing: "Developer Testing",
      integration: "Integration Testing",
    }),
    story_issue_type: env.JIRA_STORY_ISSUE_TYPE || settings.story_issue_type || "Story",
    ...((envFlag(env, "JIRA_LIVE_PROGRESS") ?? settings.live_progress === true) ? { live_progress: true, live_interval_seconds: Math.max(2, Number(settings.live_interval_seconds) || 8) } : {}),
  };

  const base = { ...workflowConfig.defaults } as Omit<Workflow, "gates" | "tracker" | "delivery">;
  // deploy runs no stage of its own: it only deploys a branch that is already pushed.
  const command = workflowConfig.commands?.[mode] ?? (mode === "deploy" ? Object.fromEntries(workflowKeys.map((key) => [key, false])) : undefined);
  if (!command && mode !== "full") {
    throw new Error(`Unknown workflow mode "${mode}". Use ${["full", ...Object.keys(workflowConfig.commands ?? {})].filter(unique).join(", ")}.`);
  }
  if (command) {
    const { all, ...rest } = command;
    if (all === true) Object.assign(base, workflowConfig.defaults);
    Object.assign(base, rest);
  }

  // A stage a run switches on (--with=test-design) is applied before the stages it leaves out, so --skip wins.
  for (const name of overrides.enables ?? []) {
    const key = skipAliases[name] ?? name;
    if (key in base || key === "test_design" || key === "test_kit" || key === "tracker_comments") (base as Record<string, boolean>)[key] = true;
  }
  for (const skip of skips) {
    const key = skipAliases[skip] ?? skip;
    if (key in base || key === "tracker_comments") (base as Record<string, boolean>)[key] = false;
  }
  if (base.tracker_comments === false) Object.assign(tracker, { add_comments: false, live_progress: false });

  base.bug_investigation = base.bug_investigation === true;
  for (const key of workflowKeys) {
    if (typeof base[key] !== "boolean") {
      throw new Error(`Workflow flag ${key} is missing after mode ${mode}.`);
    }
  }

  if (!createSubtasks) {
    base.create_impact_analysis_subtask = false;
    base.create_development_subtask = false;
    base.create_developer_testing_subtask = false;
    base.create_integration_testing_subtask = false;
  }

  const testDesignRequested = (overrides.enables ?? []).some((name) => (skipAliases[name] ?? name) === "test_design") && base.test_design === true;
  return { ...base, ...(testDesignRequested ? { test_design_requested: true } : {}), gates, tracker, delivery: { review: false, merge: false, deploy: false, deployFirst: false } };
}

/**
 * Maps the earlier Jira-specific names (jira:, jira_updates) onto the tracker names.
 * A workflow file written before integration testing existed leaves it off by default, and each of its
 * modes follows that mode's developer testing setting.
 */
const noStages = {
  story_writing: false,
  impact_analysis: false,
  create_impact_analysis_subtask: false,
  development: false,
  create_development_subtask: false,
  unit_tests: false,
  developer_testing: false,
  create_developer_testing_subtask: false,
  integration_testing: false,
  create_integration_testing_subtask: false,
  create_pr: false,
};

/** Modes every installation has. A command of the same name in workflow.yaml replaces one. */
const builtInCommands: Record<string, Record<string, boolean>> = {
  // Find why a bug happens and write the root cause report. Changes nothing.
  "investigate-bug": { ...noStages, bug_investigation: true },
  // Find the root cause, fix it with a regression test, and open the pull request.
  "resolve-bug": { ...noStages, bug_investigation: true, development: true, unit_tests: true, integration_testing: true, create_pr: true },
  // The code, its unit tests and a pull request. Nothing is written to the tracker; a person does the rest.
  "pr-only": { ...noStages, development: true, unit_tests: true, create_pr: true, tracker_updates: false, tracker_comments: false },
};

export function normalizeWorkflowConfig(raw: any): RawWorkflow {
  const rename = (flags: Record<string, unknown> | undefined, isDefaults = false) => {
    if (!flags) return flags;
    const { jira_updates, ...rest } = flags;
    const next: Record<string, unknown> = jira_updates === undefined || "tracker_updates" in rest ? rest : { ...rest, tracker_updates: jira_updates };
    if (!("integration_testing" in next)) {
      if (isDefaults) next.integration_testing = false;
      else if ("developer_testing" in next) next.integration_testing = next.developer_testing;
    }
    if (!("create_integration_testing_subtask" in next)) {
      if (isDefaults) next.create_integration_testing_subtask = false;
      else if ("create_developer_testing_subtask" in next) next.create_integration_testing_subtask = next.create_developer_testing_subtask;
    }
    if (!("story_writing" in next) && isDefaults) next.story_writing = false;
    return next as Record<string, boolean>;
  };
  return {
    ...raw,
    defaults: rename(raw.defaults, true) ?? {},
    // The installation's own commands come first, then the built-in modes it did not replace.
    commands: {
      ...Object.fromEntries(Object.entries(raw.commands ?? {}).map(([name, flags]) => [name, rename(flags as Record<string, unknown>)])),
      ...Object.fromEntries(Object.entries(builtInCommands).filter(([name]) => !(name in (raw.commands ?? {})))),
    },
    tracker: raw.tracker ?? raw.jira ?? {},
  };
}

export function kindMap<T extends SubtaskIssueTypes | SubtaskTitles>(configured: Partial<T> | undefined, fallback: T): T {
  return {
    impact: configured?.impact || fallback.impact,
    development: configured?.development || fallback.development,
    testing: configured?.testing || fallback.testing,
    integration: configured?.integration || fallback.integration,
  } as T;
}

export interface RawWorkflow {
  defaults?: Record<string, boolean>;
  gates?: Partial<WorkflowGates>;
  tracker?: Partial<Omit<TrackerWorkflowSettings, "subtask_issue_types" | "subtask_titles">> & {
    subtask_issue_types?: Partial<SubtaskIssueTypes>;
    subtask_titles?: Partial<SubtaskTitles>;
  };
  commands?: Record<string, Record<string, boolean>>;
}
