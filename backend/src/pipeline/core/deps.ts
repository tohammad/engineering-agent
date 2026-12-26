import { AgentConfig } from "../../platform/config/index.js";
import { ToolSelection } from "../../platform/config/tools.js";
import { AgentRunners } from "../../connectors/engines/index.js";
import type { RunHistoryStore } from "../../platform/history/types.js";
import { IntegrationRunner } from "../integration/runner.js";
import { Jenkins } from "../../connectors/jenkins/client.js";
import type { ScmProvider } from "../../connectors/scm/types.js";
import type { IssueTracker } from "../../connectors/trackers/types.js";
import { Application, DeliveryOptions, DeployEnvironment, PrMode, RunBrief, RunState, Story, TestPlan, Workflow } from "../../types.js";

import { IssueLinks } from "./pull-request-doc.js";

export type TrackerDeps = Pick<IssueTracker, "label" | "browseUrl" | "getStory" | "createSubtask" | "addComment" | "transitionTo"> &
  Partial<Pick<IssueTracker, "updateDescription" | "createIssue" | "upsertProgress" | "setFields" | "linkIssues" | "setParent" | "assignToMe" | "addWorklog" | "addRichComment" | "addAttachment">>;

export interface OrchestratorDeps {
  config: AgentConfig;
  tracker: TrackerDeps;
  /** Builds the tracker for an application that names its own Jira site or token. */
  trackerFor?: (app: Application) => TrackerDeps;
  agent: AgentRunners;
  /** The source control host for an application. Defaults to the provider named in its config. */
  scmFor?: (app: Application) => ScmProvider;
  /** The agent for another account, used as a second reviewer. Throws when that account has no credential. */
  reviewerFor?: (accountId: string) => AgentRunners;
  /** The Jenkins client for an application. Defaults to the one in its delivery settings. */
  jenkinsFor?: (app: Application) => Jenkins;
  /** Runs the integration suites. Defaults to starting the configured services and suites on this machine. */
  runIntegration?: IntegrationRunner;
  /** Runs an application's test kits. Tests give one with fakes; otherwise the local services and Kafka are used. */
  testKits?: (config: import("../../platform/config/index.js").AgentConfig, applicationId: string) => import("../test-kits/runner.js").TestKitRunner;
  /** The test management tool for an application. Defaults to the one in its test_management settings. */
  testManagerFor?: (app: Application) => import("../testing/xray.js").TestManager | undefined;
  /** HTTP for the health checks after a deploy. Defaults to fetch. Tests supply a fake. */
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  /** When set, each attempt is written to Postgres or MongoDB. */
  history?: RunHistoryStore;
  /** The shared test data catalogue. */
  scenarios?: import("../scenarios/types.js").ScenarioStore;
  /** Publishes delivery receipts. Defaults to Hedera, with the settings in agent.yaml. Tests supply a fake. */
  ledger?: import("../../connectors/ledger/types.js").LedgerWriter;
  log?: (message: string) => void;
}

/** What the stages and prompts need to know about where and how this run works. */
export interface RunScope {
  prMode: PrMode;
  branch: string;
  batchKeys: string[];
  localWorkspace: boolean;
  orchestratorOpensPr: boolean;
  /** The branch a new story branch starts from, when not the base (an epic built as a stack). The pull request still goes to the base. */
  startFrom?: string;
  /** The run works in worktrees of its own, and run.config and run.deps.agent point at them. */
  isolated?: { repositories: string[] };
  brief?: RunBrief;
  /** The designed test cases, given to the agents that write and run tests. */
  testPlan?: TestPlan;
  /** The test data catalogue and its rules, for the agent that writes tests. */
  scenarios?: string;
  /** The scenarios chosen for this story from the shared catalogue, for the agent that designs the tests. */
  scenarioPicked?: import("../scenarios/index.js").ChosenScenarios;
  /** The root cause report of the bug being fixed, given to the agent that fixes it. */
  rootCause?: { file: string; summary: string; confidence: string };
  /** Recent log lines found for a bug investigation. */
  logEvidence?: string;
  /** Live AWS settings read for this run's stories. Empty string: looked, nothing to give. */
  awsEvidence?: string;
  /** Test data lives in collections with this prefix. */
  testData?: { prefixEnv: string; prefix: string; seed: string[] };
  dataContract?: string;
  database?: ToolSelection["databasePrompt"];
}

export interface RunContext {
  config: AgentConfig;
  app: Application;
  workflow: Workflow;
  scm: ScmProvider;
  tracker: TrackerDeps;
  links: IssueLinks;
  stories: Story[];
  context: Story[];
  state: RunState;
  delivery: DeliveryOptions;
  /** The environment a deploy stage targets, resolved before the run starts. */
  environment?: DeployEnvironment;
  /** A deploy-only run starts every build again instead of reusing the finished ones from the story's earlier run. */
  deployOnly: boolean;
  scope: RunScope;
  deps: OrchestratorDeps;
  log: (message: string) => void;
}
