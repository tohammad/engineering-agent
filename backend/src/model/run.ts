import { Application, Repository } from "./application.js";
import { BuildDiagnosis, DeliveryOptions, DeploymentRecord, MergeRecord } from "./delivery.js";
import { AgentRuntime, EffortLevel, PrMode, ReviewLevel, RunOrder } from "./options.js";
import { CaseResult, IntegrationState, TestPlan, TestTier } from "./testing.js";
import { Gate, Phase, Workflow } from "./workflow.js";

export interface Story {
  key: string;
  summary: string;
  description: string;
  projectKey: string;
  /** The tracker's issue type name, such as Story, Bug, or Task. */
  issueType?: string;
  /** Set when this issue is itself a sub-task. Stage issues are created under this parent, because a sub-task cannot contain another sub-task. */
  parentKey?: string;
  comments: string[];
  /** The same comments with their ids and when they were made, for what needs to tell a new comment from an old one. */
  commentInfo?: Array<{ id: string; created: string; text: string; /** Who wrote it: the display name and the account id. */ author?: string; authorId?: string }>;
  /** Files attached to the story in the tracker. */
  attachments?: Array<{ id: string; name: string; size: number; mimeType: string }>;
  /** Tracker labels. The intake reads deploy-<environment> from them. */
  labels?: string[];
  /** The release versions the story is planned for, and its components, by name. Empty when it has none. */
  fixVersions?: string[];
  components?: string[];
  /** The original estimate as the tracker writes it ("2h", "1d"), when one is set. */
  originalEstimate?: string;
  /** Text of the custom fields that were asked for, by lower-case field name. A field the story does not have is left out. */
  fields?: Record<string, string>;
  /** Fields that were asked for and are not on this story: missing, or not on its screens. */
  missingFields?: string[];
  subtasks: Array<{ key: string; summary: string; status: string }>;
  /** The epic this story is in, when it has one. Tests the agent creates for it are put under the same epic. */
  epicKey?: string;
  /** True when this story is a local file and has not been published to the tracker. */
  local?: boolean;
  /** Draft id under outputs.stories, when the run started from a written story. */
  storyId?: string;
}

/** A test data scenario an agent created. It joins the application's catalogue when QA approves it. */
export interface NewScenario {
  id: string;
  title: string;
  description: string;
  tags: string[];
  contains: string[];
  how: string;
  files: string[];
  at: string;
}

/** What the investigation of a bug found. The full report is in `file`. */
export interface RootCause {
  file: string;
  summary: string;
  confidence: "high" | "medium" | "low";
  suspectFiles: string[];
  proposedFix: string;
  at: string;
}

export interface CompletionReport {
  repositoriesChanged?: string[];
  filesChanged?: string[];
  implementationSummary?: string;
  testsAdded?: string[];
  testsExecuted?: string[];
  testResults?: string;
  remainingRisks?: string[];
  pullRequests?: Array<{ repository?: string; url?: string; branch?: string }>;
  pullRequestBodies?: Array<{ repository?: string; body?: string }>;
  integrationResults?: Array<{ suite?: string; command?: string; passed?: number; failed?: number; status?: string }>;
  whatChanged?: string[];
  why?: string;
  /** The agent's own mapping of acceptance criteria to code and tests. A claim, not evidence. */
  criteriaCoverage?: Array<{ id?: string; files?: string[]; tests?: string[]; note?: string }>;
  /** Test data scenarios the agent created because the catalogue had none that fit. QA reviews them. */
  newScenarios?: Array<{ id?: string; title?: string; description?: string; tags?: string[]; contains?: string[]; how?: string; files?: string[] }>;
}

/** What the agent says it did for one acceptance criterion. The evidence graph checks it against the pull request. */
export interface CriterionClaim {
  /** KEY#n, where n counts the story's acceptance criteria from 1. */
  id: string;
  files: string[];
  tests: string[];
  note?: string;
}

/** One reviewer's verdict on one acceptance criterion. */
export interface CriterionVerdict {
  id: string;
  verdict: "met" | "not_met" | "unclear";
  reason: string;
  reviewer?: string;
}

export interface PullRequestRef {
  repository: string;
  url?: string;
  branch?: string;
}

export type FindingSeverity = "blocker" | "major" | "minor" | "nit";

export interface ReviewFinding {
  severity: FindingSeverity;
  repository?: string;
  file?: string;
  line?: number;
  title: string;
  detail: string;
  suggestion?: string;
  /** Which reviewer raised it, such as claude or cursor. */
  reviewer?: string;
}

export interface ReviewRound {
  round: number;
  level: ReviewLevel;
  reviewers: string[];
  summary: string;
  findings: ReviewFinding[];
  /** Each reviewer's verdict per acceptance criterion, when the reply gave them. */
  criteria?: CriterionVerdict[];
  /** Findings that stop the merge at this level. */
  blocking: number;
  passed: boolean;
  at: string;
}

export interface ReviewState {
  level: ReviewLevel;
  passed: boolean;
  rounds: ReviewRound[];
  /** The implementing agent fixed the last round's blocking findings and the run went on without another review (delivery.review.fix_after_last_round). */
  fixedAfterLastRound?: boolean;
}

export interface StageSubtasks {
  impactAnalysis?: string;
  development?: string;
  developerTesting?: string;
  integrationTesting?: string;
}

/** Context the operator gives a run beyond the tracker story: notes, uploaded files, and repository files to focus on. */
export interface RunBrief {
  notes: string;
  /** `text` is the converted text of a document the agent cannot open as it is (a web page, Word, PowerPoint, Excel). */
  attachments: Array<{ name: string; path: string; size: number; type: string; text?: { path: string; chars: number } }>;
  files: Array<{ repository: string; path: string; exists?: boolean }>;
}

/** One approval gate a person passed. */
export interface Approval {
  gate: Gate;
  /** The sign-in of the person. Without one, where the approval came from, such as "intake" or "command line". */
  by: string;
  at: string;
  /** Given when the run was started (--approve-all), before there was anything to look at. */
  inAdvance?: boolean;
  /** For the implementation gate: fingerprints of the impact analyses as they were when approved. */
  plans?: Array<{ name: string; sha256: string }>;
}

export interface RunState {
  storyKey: string;
  applicationId: string;
  agentId?: string;
  latestRunId?: string;
  /** The stage that run belongs to. A stage only continues a run of its own, never an earlier stage's. */
  latestRunPhase?: Phase;
  executionTarget?: string;
  completedPhases: Phase[];
  /** Stages planned for the latest run, in order. Shown by the console. */
  plannedPhases?: Phase[];
  /** Story keys from the command that started this run. A sequential batch resumes all of them. */
  batchKeys?: string[];
  /** Set when the operator paused before the next stage. Resume continues from the first unfinished stage. */
  hold?: "paused" | "cancelled";
  /** Why the latest stage failed. Cleared when that stage finishes or the run is paused on purpose. */
  error?: string;
  /** Settings needed to resume this run without filling the form again. */
  launch?: {
    /** The profile the run started with, so a resumed run keeps its shape. */
    profile?: RunProfile;
    /** Who started the run: the intake (a story moved to the trigger status), the console, or the command line. */
    source?: "intake" | "console" | "cli" | "scheduled";
    /** The person who started it (their sign-in email), or "token" for a script. Unset for the intake and the command line. */
    startedBy?: string;
    account?: string;
    runtime: AgentRuntime;
    updateStatus: boolean;
    skipSubtasks: boolean;
    prMode: PrMode;
    delivery?: DeliveryOptions;
  };
  /** Workflow mode of the latest run, such as full or analysis. */
  mode?: string;
  storyKeys?: string[];
  summary?: string;
  /** The tracker's issue type of the first story, such as Story or Bug. */
  issueType?: string;
  activePhase?: Phase;
  pendingGate?: Gate;
  /** Every approval gate passed so far, and by whom. */
  approvals?: Approval[];
  /** The delivery receipt of the finished run, when receipts are on. */
  receipt?: { file: string; published?: { network: string; topicId: string; sequenceNumber: number; transactionId: string }; error?: string };
  subtasks: StageSubtasks;
  storySubtasks?: Record<string, StageSubtasks>;
  /** The per-repository work sub-tasks this run created or updated from the impact analysis, by story. They follow the development stage. */
  workItemSubtasks?: Record<string, string[]>;
  pullRequests: PullRequestRef[];
  integration?: IntegrationState;
  review?: ReviewState;
  /** This run's own checkouts, when the application isolates runs. */
  workspace?: {
    root: string;
    /** The workspace the worktrees were made from. */
    main: string;
    repositories: string[];
    ready: string[];
    removed?: boolean;
    /** The branch each repository's story branch was started from, when it is not that repository's base (see startFrom). */
    starts?: Record<string, string>;
  };
  merges?: MergeRecord[];
  deployments?: DeploymentRecord[];
  /** The test cases designed for the story's acceptance criteria. */
  testPlan?: TestPlan;
  /** The test kit this run wrote, and what its local run showed. The pull request carries the report. */
  testKit?: { key: string; file: string; passed: number; failed: number; notRun: number; report?: string; note?: string };
  /** The root cause report of a bug the run investigated. The fix reads it. */
  rootCause?: RootCause;
  /** The test data the last integration run created, and what became of it. */
  qaExecution?: QaExecution;
  /** Test data scenarios this run created, waiting for QA to approve them into the catalogue. */
  newScenarios?: NewScenario[];
  /** Where the tests were published in the test management tool, and the last results sent. */
  testManagement?: { tool: string; executionKey?: string; publishedAt?: string; resultsAt?: string };
  /** Ids of the saved test runs of this story, oldest first. The records are under <state.dir>/test-results. */
  testRuns?: string[];
  /** The tracker comment that shows this run live, by story key, so a resumed run edits the same one. */
  liveComments?: Record<string, string>;
  /** The tests run against the deployed environment, and the cases they covered. */
  deployTests?: {
    environment: string;
    passed: boolean;
    /** Runs of the suites, including the first. */
    attempts: number;
    suites: Array<{ name: string; status: string; passed: number; failed: number }>;
    cases?: Record<string, CaseResult>;
    skippedSuites?: string[];
    report?: string;
    at: string;
  };
  /** Failed builds, what they were classified as, and what was done. */
  buildFailures?: BuildDiagnosis[];
  /** The agent's claims about which code and tests cover each acceptance criterion. */
  coverage?: CriterionClaim[];
  /** What the agent said changed and what risks it still sees. Used for release notes, never as evidence. */
  changes?: string[];
  agentRisks?: string[];
  agentSummary?: string;
  /** The evidence graph as of the last closeout. Written by the orchestrator, never by an agent. */
  evidence?: EvidenceSnapshot;
  branch?: string;
  base?: string;
  /** The branch a new story branch was started from, when not the base (an epic built as a stack). The pull request still goes to the base. */
  startFrom?: string;
  /** Operator context saved with the run, reused when it resumes after a gate. */
  brief?: RunBrief;
  /** Tools selected for this run: tracker and database may be "off". */
  tools?: { tracker: string; scm: string; database: string };
  updatedAt: string;
}

/** Per-criterion evidence, as saved with the run. The graph itself is in evidence/graph.ts. */
export interface EvidenceSnapshot {
  generatedAt: string;
  /** verified, failing, partial (some required checks are only claimed), or unproven. */
  summary: { total: number; verified: number; failing: number; partial: number; unproven: number };
  risk: { level: "low" | "medium" | "high"; reasons: string[] };
  criteria: Array<{ id: string; text: string; status: string; checks: Record<string, { level: string; sources: string[]; detail?: string }> }>;
  report?: string;
}

/** How a run is shaped beyond the application's defaults. Set by flags, which a Jira label can add. */
export interface RunProfile {
  /** Reasoning effort of the coding agent for this run only. */
  effort?: EffortLevel;
  /** Stages to switch on: test-design, developer-testing. */
  enable?: string[];
  /** Approval gates to add: implementation, pr, merge, deploy. A gate can only be added, never removed. */
  gates?: string[];
  /** Suites marked optional in integration_testing.suites that this run asks for. */
  withSuites?: string[];
  /** Suites to leave out of this run. */
  skipSuites?: string[];
  /** Test tiers to run: smoke, sanity, regression. A suite in a named tier runs even if it is optional. Empty: the default suites. */
  tiers?: TestTier[];
  /** Stages to leave out, such as integration-testing. */
  skip?: string[];
  /** Have the agent write the missing tests for this run, whatever the application's integration_testing.write_tests says. */
  writeTests?: boolean;
  /** How many times the agent may be asked to fix failing suites or write missing tests in this run, instead of the application's max_fix_attempts. */
  fixAttempts?: number;
}

export interface CliOptions extends RunProfile {
  /** Who started the run. Saved with it for the audit trail. */
  source?: "intake" | "console" | "cli" | "scheduled";
  /** Who started it, from the console's sign-in. Saved with the run. */
  startedBy?: string;
  storyKey: string;
  storyKeys: string[];
  contextKeys: string[];
  batchKeys: string[];
  prMode: PrMode;
  /** How several stories in one command are started. One story ignores this. */
  order: RunOrder;
  branch?: string;
  base?: string;
  /** Start a new story branch from this branch instead of the base. The pull request still goes to the base. */
  startFrom?: string;
  only: string;
  skip: string[];
  approve: boolean;
  approveAll: boolean;
  planOnly: boolean;
  fresh: boolean;
  updateStatus: boolean;
  skipSubtasks: boolean;
  account?: string;
  runtime: AgentRuntime;
  /** Free-text instructions for the agent. */
  notes?: string;
  /** Files to give the agent as reference, as paths on this machine. */
  attachments?: string[];
  /** Repository files to focus on, as <repository>/<path>. */
  files?: string[];
  /** Draft a new story from requirement instead of reading an existing issue. */
  writeStory: boolean;
  /** Application folder id, required when writing a story. */
  applicationId?: string;
  /** Tracker project key to publish into, when the application has more than one. */
  project?: string;
  /** The requirement to turn into a story. */
  requirement?: string;
  /** Create the story in the tracker. */
  publish: boolean;
  /** After writing, continue into the selected workflow. */
  implement: boolean;
  /** Draft id of a story already written under outputs.stories. */
  fromStory?: string;
  /** Tracker tool id, or "off" to read the story without updating the tracker. Omitted uses the application default. */
  tracker?: string;
  /** Source control tool id, such as bitbucket or codecommit. Omitted uses the application's provider. */
  scm?: string;
  /** Database tool id, or "off". Omitted uses the application default, which is off unless the application names one. */
  database?: string;
  /** Review, merge, and deploy after the pull request. Omitted means none of them. */
  delivery?: DeliveryOptions;
}

/** The data one run of the tests created in the test database, found by the id the suites stamped it with. */
export interface QaExecution {
  id: string;
  /** Records created, by collection. */
  created: Record<string, number>;
  total: number;
  /** cleaned: removed after the run. kept: left for investigation. not_counted: the test database could not be reached, so nothing was counted. */
  outcome: "cleaned" | "kept" | "not_counted";
  note?: string;
}
