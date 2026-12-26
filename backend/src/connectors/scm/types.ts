import { MergeStrategy, ScmProviderId } from "../../types.js";

export interface PullRequestInput {
  repository: string;
  title: string;
  description: string;
  source: string;
  destination: string;
}

export interface OpenedPullRequest {
  url: string;
  existing: boolean;
}

export interface PullRequestStatus {
  id: string;
  state: "OPEN" | "MERGED" | "DECLINED" | "SUPERSEDED";
  source: string;
  destination: string;
  mergeCommit?: string;
  /** People who approved the pull request. Absent when the host does not say. */
  approvals?: number;
  /** Build checks on the pull request. none when the host reports no build status. */
  checks: { state: "none" | "pending" | "passed" | "failed"; failed: string[] };
}

export interface MergeInput {
  url: string;
  strategy: MergeStrategy;
  closeSourceBranch: boolean;
  message?: string;
}

export type ChangedFileStatus = "added" | "modified" | "deleted" | "renamed";

/** Everything a reviewer needs to read a pull request, in the same shape for every host. */
export interface PullRequestDetails {
  id: string;
  title: string;
  description: string;
  author: string;
  /** How to tag the author in a comment so they are notified, such as @{account-id} on Bitbucket. */
  authorMention?: string;
  /** open, merged, or closed. */
  state: "open" | "merged" | "closed";
  source: string;
  destination: string;
  /** The last commit on the source branch. */
  headCommit?: string;
  url: string;
  files: Array<{ path: string; status: ChangedFileStatus; additions: number; deletions: number }>;
  /** Unified diff of the whole pull request. */
  diff: string;
  /** The discussion so far, inline comments included. */
  comments: Array<{ author: string; text: string; path?: string; line?: number }>;
}

/** What the orchestrator needs from a source control host. Add a host by implementing this and registering it in scm/index.ts. */
export interface ScmProvider {
  id: ScmProviderId;
  /** Display name, such as GitHub. */
  label: string;
  /** Where the repositories live, such as "GitHub owner acme". */
  location: string;
  /** "pull request", or "merge request" on GitLab. */
  requestNoun: string;
  /** True when credentials are present, so the orchestrator opens pull requests itself. */
  canOpenPullRequests(): boolean;
  /** Which variables to set so pull requests open automatically. */
  credentialHint: string;
  openPullRequest(input: PullRequestInput): Promise<OpenedPullRequest>;
  /** A page where a person can open the pull request by hand. */
  newPullRequestUrl(repository: string, source: string, destination: string): string;
  /** Review, merge, and comment need these. A host without them stops the run at the merge stage with a clear message. */
  pullRequestStatus?(url: string): Promise<PullRequestStatus>;
  mergePullRequest?(input: MergeInput): Promise<{ commit?: string }>;
  /** Points an open pull request at another branch. A stacked pull request moves to the base once the one below it is merged. */
  updatePullRequestDestination?(url: string, destination: string): Promise<void>;
  /**
   * Posts a comment. With an anchor, a host that can puts it on that file and line; one that cannot (or refuses the line,
   * because it is not in the diff) posts it as a general comment that names the place. Returns whether it ended up inline.
   */
  commentOnPullRequest?(url: string, markdown: string, anchor?: { path: string; line: number }): Promise<void | { inline: boolean }>;
  /** Reads a pull request for review: its description, changed files, diff, and discussion. */
  pullRequestDetails?(repository: string, id: string): Promise<PullRequestDetails>;
}
