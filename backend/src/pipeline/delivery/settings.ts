import { BuildFailureCategory, DeliverySettings, DeployEnvironment, DeployTests, DeployJob, JenkinsSettings, MergeStrategy, ReviewLevel, SelfHealPolicy, VerifyCheck } from "../../types.js";

export interface RawDelivery {
  review?: { default_level?: string; max_rounds?: number | string; second_opinion_account?: string; fix_after_last_round?: boolean | string };
  merge?: { strategy?: string; close_source_branch?: boolean; wait_for_checks_minutes?: number | string };
  adhoc?: { push_branches?: string[]; deploy_environment?: string; commit_prefix?: string };
  deploy?: {
    jenkins?: { base_url?: string; user_env?: string; token_env?: string };
    environments?: Record<string, RawEnvironment>;
  };
}

interface RawEnvironment {
  label?: string;
  require_approval?: boolean;
  timeout_minutes?: number | string;
  policy?: { require_review?: boolean; min_pr_approvals?: number | string; allowed_base_branches?: string[] };
  job?: string;
  branch_param?: string;
  branch_value?: string;
  params?: Record<string, unknown>;
  jobs?: RawJob[];
  url?: string;
  allow_auto_approve?: boolean;
  tests?: { suites?: string[]; on_failure?: string; wait_seconds?: number | string; fix_attempts?: number | string };
  verify?: { wait_seconds?: number | string; checks?: RawVerifyCheck[] };
  self_heal?: { enabled?: boolean; max_attempts?: number | string; categories?: string[] };
}

interface RawVerifyCheck {
  name?: string;
  url?: string;
  expect_status?: number | string;
  contains?: string;
  attempts?: number | string;
  interval_seconds?: number | string;
  timeout_seconds?: number | string;
}

interface RawJob {
  job?: string;
  branch_param?: string;
  branch_value?: string;
  repository?: string;
  params?: Record<string, unknown>;
}

export const reviewLevels: ReviewLevel[] = ["off", "mild", "standard", "strict"];
export const mergeStrategies: MergeStrategy[] = ["merge", "squash", "fast-forward"];

export function parseReviewLevel(value: string | undefined, fallback: ReviewLevel = "off"): ReviewLevel {
  const level = value?.trim().toLowerCase();
  if (!level) return fallback;
  if (!(reviewLevels as string[]).includes(level)) throw new Error(`Unknown review level "${value}". Use ${reviewLevels.join(", ")}.`);
  return level as ReviewLevel;
}

export function parseMergeStrategy(value: string | undefined): MergeStrategy | undefined {
  const strategy = value?.trim().toLowerCase().replace(/_/g, "-");
  if (!strategy) return undefined;
  const aliases: Record<string, MergeStrategy> = { "merge-commit": "merge", merge: "merge", squash: "squash", "fast-forward": "fast-forward", ff: "fast-forward" };
  if (!aliases[strategy]) throw new Error(`Unknown merge strategy "${value}". Use ${mergeStrategies.join(", ")}.`);
  return aliases[strategy];
}

/** delivery in application.yaml. Without it a run can still review and merge, but has no environment to deploy to. */
export function normalizeDelivery(raw: RawDelivery | undefined, appId: string, repositories: string[]): DeliverySettings {
  const known = new Set(repositories);
  const jenkins = normalizeJenkins(raw?.deploy?.jenkins);
  const environments = Object.entries(raw?.deploy?.environments ?? {}).map(([id, value]) => normalizeEnvironment(id, value ?? {}, appId, known));
  if (environments.length > 0 && !jenkins) {
    throw new Error(`Application ${appId} defines deploy environments but delivery.deploy.jenkins.base_url is empty. Set JENKINS_URL.`);
  }
  return {
    review: {
      defaultLevel: parseReviewLevel(raw?.review?.default_level, "standard"),
      maxRounds: positive(raw?.review?.max_rounds, 2, "delivery.review.max_rounds"),
      secondOpinionAccount: raw?.review?.second_opinion_account?.trim() || undefined,
      fixAfterLastRound: raw?.review?.fix_after_last_round === true || String(raw?.review?.fix_after_last_round ?? "").trim().toLowerCase() === "true",
    },
    merge: {
      strategy: parseMergeStrategy(raw?.merge?.strategy) ?? "merge",
      closeSourceBranch: raw?.merge?.close_source_branch === true,
      waitForChecksMinutes: nonNegative(raw?.merge?.wait_for_checks_minutes, 15, "delivery.merge.wait_for_checks_minutes"),
    },
    deploy: { jenkins, environments },
    adhoc: {
      pushBranches: (raw?.adhoc?.push_branches ?? []).map((item) => String(item).trim()).filter(Boolean),
      ...(raw?.adhoc?.commit_prefix?.trim() ? { commitPrefix: raw.adhoc.commit_prefix.trim() } : {}),
      ...(raw?.adhoc?.deploy_environment?.trim() ? { deployEnvironment: checkedEnvironment(raw.adhoc.deploy_environment.trim(), environments, appId) } : {}),
    },
  };
}

function normalizeJenkins(raw: NonNullable<RawDelivery["deploy"]>["jenkins"]): JenkinsSettings | undefined {
  const baseUrl = raw?.base_url?.trim().replace(/\/+$/, "");
  if (!baseUrl) return undefined;
  return { baseUrl, userEnv: raw?.user_env?.trim() || "JENKINS_USER", tokenEnv: raw?.token_env?.trim() || "JENKINS_API_TOKEN" };
}

function normalizeEnvironment(id: string, raw: RawEnvironment, appId: string, repositories: Set<string>): DeployEnvironment {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) throw new Error(`Application ${appId} has deploy environment "${id}". Use letters, digits, - and _.`);
  const listed = raw.jobs ?? [];
  const single: RawJob[] = raw.job ? [{ job: raw.job, branch_param: raw.branch_param, branch_value: raw.branch_value, params: raw.params }] : [];
  const jobs = [...single, ...listed].map((job) => normalizeJob(id, job, appId, repositories));
  if (jobs.length === 0) throw new Error(`Application ${appId} deploy environment ${id} needs a job or jobs.`);
  return {
    id,
    label: raw.label?.trim() || id,
    requireApproval: raw.require_approval === true,
    ...(raw.allow_auto_approve === true ? { allowAutoApprove: true } : {}),
    policy: {
      requireReview: raw.policy?.require_review === true,
      minPrApprovals: nonNegative(raw.policy?.min_pr_approvals, 0, `delivery.deploy.environments.${id}.policy.min_pr_approvals`),
      allowedBaseBranches: (raw.policy?.allowed_base_branches ?? []).map((branch) => String(branch).trim()).filter(Boolean),
    },
    timeoutMinutes: positive(raw.timeout_minutes, 45, `delivery.deploy.environments.${id}.timeout_minutes`),
    jobs,
    ...(raw.url?.trim() ? { url: normalizeEnvUrl(id, raw.url) } : {}),
    ...(raw.tests ? { tests: normalizeTests(id, raw.tests) } : {}),
    verify: (raw.verify?.checks ?? []).map((check, index) => normalizeCheck(id, check, index)),
    verifyWaitSeconds: nonNegative(raw.verify?.wait_seconds, 0, `delivery.deploy.environments.${id}.verify.wait_seconds`),
    selfHeal: normalizeSelfHeal(id, raw.self_heal),
  };
}

function normalizeEnvUrl(env: string, value: string) {
  const url = value.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(url)) throw new Error(`delivery.deploy.environments.${env}.url must start with http:// or https://.`);
  return url;
}

function normalizeTests(env: string, raw: NonNullable<RawEnvironment["tests"]>): DeployTests {
  const suites = (raw.suites ?? []).map((name) => String(name).trim()).filter(Boolean);
  if (suites.length === 0) throw new Error(`delivery.deploy.environments.${env}.tests needs suites: the names of suites from integration_testing.suites.`);
  const onFailure = String(raw.on_failure ?? "stop").toLowerCase();
  if (onFailure !== "stop" && onFailure !== "continue") throw new Error(`delivery.deploy.environments.${env}.tests.on_failure is "${raw.on_failure}". Use stop or continue.`);
  return { suites, onFailure, waitSeconds: nonNegative(raw.wait_seconds, 0, `delivery.deploy.environments.${env}.tests.wait_seconds`), fixAttempts: nonNegative(raw.fix_attempts, 0, `delivery.deploy.environments.${env}.tests.fix_attempts`) };
}

/** Failure kinds an agent may be asked to fix. Infrastructure and credentials are never code problems, so they are not offered. */
export const fixableCategories: BuildFailureCategory[] = ["compile", "test", "lint", "dependency", "configuration"];

function normalizeSelfHeal(env: string, raw: RawEnvironment["self_heal"]): SelfHealPolicy {
  const categories = (raw?.categories ?? ["compile", "test", "lint"]).map((name) => String(name).trim().toLowerCase());
  for (const name of categories) {
    if (!(fixableCategories as string[]).includes(name)) {
      throw new Error(`delivery.deploy.environments.${env}.self_heal.categories has "${name}". The agent may fix: ${fixableCategories.join(", ")}.`);
    }
  }
  return {
    enabled: raw?.enabled === true,
    maxAttempts: positive(raw?.max_attempts, 2, `delivery.deploy.environments.${env}.self_heal.max_attempts`),
    categories: categories as BuildFailureCategory[],
  };
}

function normalizeCheck(env: string, raw: RawVerifyCheck, index: number): VerifyCheck {
  const where = `delivery.deploy.environments.${env}.verify.checks[${index}]`;
  const url = raw.url?.trim();
  if (!url) throw new Error(`${where} has no url.`);
  // A placeholder is replaced before the check runs, so only the scheme is checked here.
  if (!/^https?:\/\//i.test(url)) throw new Error(`${where}.url must start with http:// or https://.`);
  return {
    name: raw.name?.trim() || url,
    url,
    expectStatus: positive(raw.expect_status, 200, `${where}.expect_status`),
    contains: raw.contains?.trim() || undefined,
    attempts: positive(raw.attempts, 6, `${where}.attempts`),
    intervalSeconds: nonNegative(raw.interval_seconds, 10, `${where}.interval_seconds`),
    timeoutSeconds: positive(raw.timeout_seconds, 15, `${where}.timeout_seconds`),
  };
}

function normalizeJob(env: string, raw: RawJob, appId: string, repositories: Set<string>): DeployJob {
  const job = raw.job?.trim();
  if (!job) throw new Error(`Application ${appId} deploy environment ${env} has a job with no job URL.`);
  const repository = raw.repository?.trim() || undefined;
  if (repository && !repositories.has(repository)) {
    throw new Error(`Application ${appId} deploy environment ${env} names repository "${repository}", which is not in the application's repositories.`);
  }
  const params: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw.params ?? {})) params[name] = String(value ?? "");
  return { job, branchParam: raw.branch_param?.trim() || "BRANCH", branchValue: raw.branch_value?.trim() || "{branch}", repository, params };
}

function positive(value: number | string | undefined, fallback: number, name: string) {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 1) throw new Error(`${name} must be a number of 1 or more.`);
  return Math.floor(number);
}

function nonNegative(value: number | string | undefined, fallback: number, name: string) {
  if (value === undefined || value === "") return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${name} must be 0 or more.`);
  return Math.floor(number);
}

function checkedEnvironment(id: string, environments: DeployEnvironment[], appId: string) {
  if (!environments.some((environment) => environment.id === id)) throw new Error(`Application ${appId} sets delivery.adhoc.deploy_environment to "${id}", which is not one of its deploy environments (${environments.map((item) => item.id).join(", ") || "none"}).`);
  return id;
}
