import { DeployOrder, DeployRef, MergeMode, MergeStrategy, ReviewLevel } from "./options.js";

/** One Jenkins job that deploys to an environment. */
export interface DeployJob {
  /** Job URL (a view URL works) or a path such as job/folder/job/name, under the Jenkins base URL. */
  job: string;
  /** Job parameter that receives the branch. */
  branchParam: string;
  /** Value sent for the branch parameter. {branch} is the ref, so use origin/{branch} for a Git Parameter. */
  branchValue: string;
  /** Deploy this job only when the run changed this repository. Empty means always. */
  repository?: string;
  /** Other parameters. {branch}, {key}, {env}, and {commit} are replaced. */
  params: Record<string, string>;
}

/** What must be true before the release controller calls Jenkins for an environment. */
export interface ReleasePolicy {
  /** The automated review must have run on this run and passed. */
  requireReview: boolean;
  /** Every pull request needs at least this many approvals. 0 does not check. */
  minPrApprovals: number;
  /** The branch the pull request targets must be one of these. Empty allows any. */
  allowedBaseBranches: string[];
}

/** Tests run against an environment right after the branch is deployed to it, before the merge. */
export interface DeployTests {
  /** Names of suites in integration_testing.suites. They run on this machine against the deployed environment. */
  suites: string[];
  /** stop fails the run when a suite fails; continue records it and goes on. */
  onFailure: "stop" | "continue";
  /** Seconds to wait after the deploy before the first suite, on top of the health checks. */
  waitSeconds: number;
  /**
   * Times the agent may fix a failure, push to the branch, and have it deployed and tested again. 0, the default,
   * never changes code or starts another deployment on its own.
   */
  fixAttempts: number;
}

export interface DeployEnvironment {
  /**
   * A story may ask to skip this environment's approval gate (label or Jira field). Off unless the environment says so,
   * so a shared or protected environment cannot be unlocked from Jira. It never skips the release policy.
   */
  allowAutoApprove?: boolean;
  /** The deployed application's address. Handed to the suites as BASE_URL and PLAYWRIGHT_BASE_URL. */
  url?: string;
  /** Tests to run against this environment after a deploy. */
  tests?: DeployTests;
  id: string;
  label: string;
  policy: ReleasePolicy;
  /** The run always stops at an approval gate before deploying here, even when the operator chose full automation. */
  requireApproval: boolean;
  timeoutMinutes: number;
  jobs: DeployJob[];
  /** Checks run after the build succeeds. The deployment counts as verified only when every one passes. */
  verify?: VerifyCheck[];
  /** Seconds to wait after the build before the first check, for a service that is still starting. */
  verifyWaitSeconds?: number;
  selfHeal?: SelfHealPolicy;
}

export interface JenkinsSettings {
  baseUrl: string;
  /** Environment variable names. The values stay in backend/.env. */
  userEnv: string;
  tokenEnv: string;
}

export interface DeliverySettings {
  review: { defaultLevel: ReviewLevel; maxRounds: number; secondOpinionAccount?: string; /** After the last round, have the findings fixed and go on instead of stopping the run. */ fixAfterLastRound?: boolean };
  merge: { strategy: MergeStrategy; closeSourceBranch: boolean; waitForChecksMinutes: number };
  deploy: { jenkins?: JenkinsSettings; environments: DeployEnvironment[] };
  /** Ad hoc requests: the branches a change may be pushed to directly, after a person approves it. Empty: none, so nothing is pushed. A * stands for any characters. */
  adhoc?: { pushBranches: string[]; /** A deploy environment to build the branch in after a push. Empty: no deploy. */ deployEnvironment?: string; /** A task id to start the commit message with when neither the Jira task nor the branch name has one, for repositories whose commit hook requires it. */ commitPrefix?: string };
}

export interface MergeRecord {
  repository: string;
  url: string;
  merged: boolean;
  commit?: string;
  strategy?: string;
  at: string;
}

export interface DeploymentRecord {
  environment: string;
  job: string;
  repository?: string;
  branch: string;
  build?: number;
  url?: string;
  /** SUCCESS, FAILURE, UNSTABLE, ABORTED, or RUNNING while the build is going. */
  result: string;
  startedAt: string;
  finishedAt?: string;
  /** The commit the build was asked to deploy, when the run knew it. */
  commit?: string;
  /** Health checks run against the environment after the build succeeded. */
  verification?: VerificationResult;
}

/** One HTTP check of a deployed environment. */
export interface VerifyCheck {
  name: string;
  /** {env}, {key}, {branch}, and {commit} are replaced. */
  url: string;
  expectStatus: number;
  /** Text the body must contain. */
  contains?: string;
  /** Times the check is tried before it fails. A fresh deployment often needs a moment. */
  attempts: number;
  intervalSeconds: number;
  timeoutSeconds: number;
}

export interface VerifyCheckResult {
  name: string;
  url: string;
  ok: boolean;
  status?: number;
  attempts: number;
  detail: string;
}

export interface VerificationResult {
  passed: boolean;
  checks: VerifyCheckResult[];
  at: string;
}

/** Permission for the agent to repair a failed build, per environment. Off unless the environment turns it on. */
export interface SelfHealPolicy {
  enabled: boolean;
  /** Fix attempts for one deployment. */
  maxAttempts: number;
  /** Failure categories the agent may fix. Anything else is only diagnosed. */
  categories: BuildFailureCategory[];
}

export type BuildFailureCategory = "compile" | "test" | "lint" | "dependency" | "checkout" | "infrastructure" | "credentials" | "configuration" | "unknown";

export interface BuildDiagnosis {
  environment: string;
  job: string;
  build?: number;
  url?: string;
  result: string;
  category: BuildFailureCategory;
  summary: string;
  /** Lines from the console log that support the classification. */
  evidence: string[];
  /** The agent may be able to fix this by changing code. Infrastructure and credentials never are. */
  codeFixable: boolean;
  /** What happened next: fixed, not allowed, attempts spent, or only diagnosed. */
  action: "diagnosed" | "fix_sent" | "not_permitted" | "attempts_spent";
  at: string;
}

/** What happens after the pull request is open: review, merge, and deploy. */
export interface DeliveryOptions {
  review: ReviewLevel;
  /** A second account whose engine reviews the same diff, for an independent opinion. */
  reviewAccount?: string;
  merge: MergeMode;
  mergeStrategy?: MergeStrategy;
  /** Environment id from the application's delivery.deploy.environments. Empty skips the deploy. */
  deployEnv?: string;
  deployOrder: DeployOrder;
  deployRef: DeployRef;
  /** Skip the environment's own approval gate. Honoured only where the environment has allowAutoApprove, and never together with deployApproval. */
  autoApproveDeploy?: boolean;
  /** Stop at an approval gate before the deploy, whatever the environment's own setting. It can only add approval, never remove it. */
  deployApproval?: boolean;
}

export const noDelivery: DeliveryOptions = { review: "off", merge: "off", deployOrder: "after_merge", deployRef: "branch" };
