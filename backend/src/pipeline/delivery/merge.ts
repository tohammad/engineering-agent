import { sleep } from "../../connectors/jenkins/client.js";
import type { ScmProvider } from "../../connectors/scm/types.js";
import { MergeRecord, MergeStrategy, PullRequestRef } from "../../types.js";

export interface MergeRun {
  scm: Pick<ScmProvider, "label" | "requestNoun" | "pullRequestStatus" | "mergePullRequest">;
  pullRequests: PullRequestRef[];
  strategy: MergeStrategy;
  closeSourceBranch: boolean;
  /** Minutes to wait for build checks that are still running. 0 does not wait. */
  waitForChecksMinutes: number;
  /** Merges from an earlier attempt. A merged pull request is not merged twice. */
  previous: MergeRecord[];
  record: (merge: MergeRecord) => void;
  log: (message: string) => void;
  pollMs?: number;
}

/** Merges every pull request of the run. A pull request that is already merged counts as done. Throws on the first one that cannot be merged. */
export async function mergePullRequests(run: MergeRun): Promise<MergeRecord[]> {
  const { scm, log } = run;
  const noun = scm.requestNoun;
  if (!scm.pullRequestStatus || !scm.mergePullRequest) {
    throw new Error(`Merging ${noun}s is not supported for ${scm.label} yet. Merge them in ${scm.label}, then resume this run.`);
  }
  const withUrl = run.pullRequests.filter((pr) => pr.url);
  if (withUrl.length === 0) {
    throw new Error(`There is no ${noun} URL to merge. The orchestrator could not open one (check the source control credentials). Open it by hand, then resume.`);
  }
  const results: MergeRecord[] = [];
  for (const pr of withUrl) {
    const url = pr.url!;
    const known = run.previous.find((item) => item.url === url && item.merged);
    if (known) {
      results.push(known);
      continue;
    }
    const strategy = run.strategy;
    let status = await scm.pullRequestStatus(url);
    if (status.state === "MERGED") {
      log(`${cap(noun)} ${url} is already merged.`);
      const record = { repository: pr.repository, url, merged: true, commit: status.mergeCommit, strategy, at: new Date().toISOString() };
      run.record(record);
      results.push(record);
      continue;
    }
    if (status.state !== "OPEN") throw new Error(`${cap(noun)} ${url} is ${status.state.toLowerCase()}, so it cannot be merged.`);

    const deadline = Date.now() + run.waitForChecksMinutes * 60_000;
    while (status.checks.state === "pending" && Date.now() < deadline) {
      log(`Waiting for build checks on ${url}.`);
      await sleep(run.pollMs ?? 15_000);
      status = await scm.pullRequestStatus(url);
    }
    if (status.checks.state === "failed") throw new Error(`Build checks failed on ${url}: ${status.checks.failed.join(", ") || "see the pull request"}. Fix them, then resume.`);
    if (status.checks.state === "pending") throw new Error(`Build checks on ${url} are still running after ${run.waitForChecksMinutes} minutes. Resume this run when they finish.`);
    log(status.checks.state === "none" ? `${url} reports no build checks. Merging.` : `Build checks passed on ${url}. Merging (${strategy}).`);

    const merged = await scm.mergePullRequest({ url, strategy, closeSourceBranch: run.closeSourceBranch });
    const record = { repository: pr.repository, url, merged: true, commit: merged.commit, strategy, at: new Date().toISOString() };
    run.record(record);
    results.push(record);
    log(`Merged ${url}${merged.commit ? ` (${merged.commit.slice(0, 10)})` : ""}.`);
  }
  return results;
}

function cap(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
