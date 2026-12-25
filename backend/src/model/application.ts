import type { ApplicationIntake } from "../pipeline/intake/settings.js";
import type { IsolationSettings } from "../platform/workspace/settings.js";
import { DeliverySettings } from "./delivery.js";
import { ApplicationLogs } from "./logs.js";
import { ApplicationAws } from "./aws.js";
import { ApplicationServices } from "./services.js";
import { ApplicationCommands } from "./commands.js";
import { ApplicationTimesheet } from "./timesheet.js";
import { ApplicationTraces } from "./traces.js";
import type { ApplicationKafka } from "./kafka.js";
import { ExecutionMode, ScmProviderId } from "./options.js";
import { IntegrationSettings, TestManagementSettings } from "./testing.js";
import { SubtaskIssueTypes } from "./workflow.js";

export interface Repository {
  name: string;
  url: string;
  /** Checkout folder, relative to the workspace root. */
  path: string;
  stack: string;
  role: string;
  /** Commands run once in a new worktree of this repository, such as npm ci. */
  setup: string[];
  /** Files a worktree gets from the main checkout when it lacks them, such as an ignored lockfile. */
  copy: string[];
  /** Installed folders a worktree takes from the main checkout instead of installing them again. */
  share: ShareRule[];
  /** The branch work in this repository starts from and its pull request goes into, when it is not the application's default_branch. */
  baseBranch?: string;
}

export interface ShareRule {
  /** The folder, relative to the repository, such as node_modules. It must be ignored by git. */
  path: string;
  /** hardlink: a copy made of hard links (no space, safe to change). link: the main checkout's own folder (shared writes). */
  mode: "hardlink" | "link";
  /** Files that must be identical in the main checkout and the worktree for the folder to be reused, such as package.json and the lockfile. */
  same: string[];
  /** Setup commands containing this text are skipped when the folder was shared, such as "npm ci". */
  insteadOf?: string;
}

export interface ScmSettings {
  provider: ScmProviderId;
  /** Bitbucket workspace, GitHub owner, or GitLab group path. */
  namespace: string;
  /** API root for GitHub Enterprise or self-managed GitLab. */
  apiUrl?: string;
  /** Web root for links, such as https://gitlab.example.com. */
  webUrl?: string;
  /** AWS region for CodeCommit. */
  region?: string;
  /** Environment variable names that override the provider's default credential variables. */
  userEnv?: string;
  tokenEnv?: string;
}

export interface Conventions {
  branch: string;
  commitMessage: string;
}

/** Jira site and credentials for one application, when they differ from agent.yaml and JIRA_EMAIL. */
export interface ApplicationTracker {
  baseUrl?: string;
  emailEnv?: string;
  tokenEnv?: string;
  /** Fallback child issue type when this project's tracker has no "Sub-task". */
  subtaskIssueType?: string;
  /** Child issue type for each stage. Names must exist on this application's Jira project. */
  subtaskIssueTypes?: Partial<SubtaskIssueTypes>;
}

export interface Application {
  id: string;
  name: string;
  enabled: boolean;
  /** Tracker project keys, such as PROJ for PROJ-123. */
  projects: string[];
  /** Set when this application uses a different Jira site or API token. */
  tracker?: ApplicationTracker;
  scm: ScmSettings;
  execution: ExecutionMode;
  default_branch: string;
  conventions: Conventions;
  repositories: Repository[];
  routing_keywords: string[];
  /** Folder of this application's config, when it was loaded from disk. */
  dir?: string;
  /** Application-specific agent rules appended to the base prompt. */
  instructions?: string;
  /** Default tool ids from application.yaml. Omitted ids use the tracker's Jira, this application's source control, and no database. */
  toolDefaults?: { tracker?: string; scm?: string; database?: string };
  /** CloudWatch (or, later, Datadog) log search for this application. Absent when logs.yaml is missing. */
  logs?: ApplicationLogs;
  /** Read-only AWS inspection (Cognito, CloudTrail). Absent when aws.yaml is missing. */
  aws?: ApplicationAws;
  /** Local services (processes, containers) that can be started and stopped. Absent when services.yaml is missing. */
  services?: ApplicationServices;
  /** Commands people can run from the console, in the application's repositories, against its environments. */
  commands?: ApplicationCommands;
  /** Monthly timesheet. Absent when the application has no timesheet.yaml. */
  timesheet?: ApplicationTimesheet;
  /** Flows whose steps can be recorded and followed in the console. */
  traces?: ApplicationTraces;
  /** Kafka clusters and topics shown on the console's Kafka page. Absent when kafka.yaml is missing. */
  kafka?: ApplicationKafka;
  integration: IntegrationSettings;
  delivery: DeliverySettings;
  /** How stories picked up from the tracker run for this application. */
  intake?: ApplicationIntake;
  /** Whether a run edits the workspace's checkouts in place or in worktrees of its own. */
  isolation: IsolationSettings;
  /** Folders of Claude Code plugins that give the agent this application's skills. Absolute paths; each has a .claude-plugin/plugin.json. */
  skillPlugins?: string[];
  /** What the application says about its tickets and how work is done. From policy.yaml in its folder. */
  policy?: import("../platform/policy/index.js").ApplicationPolicy;
  /** Text for the console's first screen, written in the application's own config. */
  home?: { headline?: string; intro?: string };
  testManagement?: TestManagementSettings;
  /** What a criterion needs before the evidence graph calls it verified. Default: implemented, tested, reviewed, and deployed when the run deploys. */
  evidence?: { require: Array<"implemented" | "tested" | "reviewed" | "deployed"> };
}
