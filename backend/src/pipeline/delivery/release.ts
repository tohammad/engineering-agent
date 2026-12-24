import type { ScmProvider } from "../../connectors/scm/types.js";
import { DeployEnvironment, PullRequestRef, ReviewState } from "../../types.js";

/** The environment's policy is not met yet. The run can be resumed once it is, so it is a wait, not a failure. */
export class ReleaseBlockedError extends Error {
  constructor(public readonly problems: string[], environment: string) {
    super(`Release to ${environment} is blocked: ${problems.join("; ")}.`);
    this.name = "ReleaseBlockedError";
  }
}

/** Whether a branch matches one of the allowed names. A * stands for any characters, so feature/* allows feature/a/b. */
export function branchAllowed(branch: string, allowed: string[]) {
  return allowed.some((pattern) => new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(branch));
}

export interface ReleaseCheck {
  environment: DeployEnvironment;
  /** The branch the pull requests target. */
  base: string;
  review?: ReviewState;
  pullRequests: PullRequestRef[];
  scm: Pick<ScmProvider, "label" | "pullRequestStatus">;
}

/**
 * The release controller. Checks the environment's policy and throws ReleaseBlockedError, naming every problem,
 * before Jenkins is called. It decides nothing about how to deploy: that stays in the Jenkins job.
 */
export async function checkRelease(check: ReleaseCheck) {
  const { environment, base, review, scm } = check;
  const { policy } = environment;
  const problems: string[] = [];

  if (policy.allowedBaseBranches.length > 0 && !branchAllowed(base, policy.allowedBaseBranches)) {
    problems.push(`the base branch ${base} is not one of ${policy.allowedBaseBranches.join(", ")}`);
  }
  if (policy.requireReview && !review?.passed) {
    problems.push(review ? "the automated review has not passed" : "no automated review ran (use --review)");
  }
  if (policy.minPrApprovals > 0) {
    const urls = check.pullRequests.map((pr) => pr.url).filter((url): url is string => Boolean(url));
    if (urls.length === 0) problems.push("there is no pull request to check approvals on");
    else if (!scm.pullRequestStatus) problems.push(`${scm.label} cannot report pull request approvals`);
    else {
      for (const url of urls) {
        const approvals = (await scm.pullRequestStatus(url)).approvals ?? 0;
        if (approvals < policy.minPrApprovals) problems.push(`${url} has ${approvals} of ${policy.minPrApprovals} required approvals`);
      }
    }
  }
  if (problems.length > 0) throw new ReleaseBlockedError(problems, environment.label);
}
