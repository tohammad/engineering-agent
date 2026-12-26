import { ScmSettings } from "../../types.js";
import { countChanges, unifiedDiff } from "./diff.js";
import { ChangedFileStatus, PullRequestDetails, PullRequestInput, ScmProvider } from "./types.js";

const credentialVariables = [
  "AWS_ACCESS_KEY_ID",
  "AWS_PROFILE",
  "AWS_ROLE_ARN",
  "AWS_WEB_IDENTITY_TOKEN_FILE",
  "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI",
  "AWS_CONTAINER_CREDENTIALS_FULL_URI",
];

/** AWS CodeCommit, through the AWS SDK's default credential chain. Needs codecommit:GetBranch, ListPullRequests, GetPullRequest, and CreatePullRequest. */
export function createCodeCommit(settings: ScmSettings, env: NodeJS.ProcessEnv = process.env, loadSdk: () => Promise<typeof import("@aws-sdk/client-codecommit")> = () => import("@aws-sdk/client-codecommit")): ScmProvider {
  const region = settings.region ?? "";
  const consoleBase = `https://${region}.console.aws.amazon.com/codesuite/codecommit/repositories`;
  const hint = "Set AWS_PROFILE, or AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, in backend/.env.";

  async function client() {
    const sdk = await loadSdk();
    return { sdk, codecommit: new sdk.CodeCommitClient({ region }) };
  }

  const pullRequestUrl = (repository: string, id: string) =>
    `${consoleBase}/${encodeURIComponent(repository)}/pull-requests/${id}/details?region=${region}`;

  const maxFiles = 150;
  const maxBlobBytes = 300_000;

  /** A file's text on one side of the change, or null when it did not exist or is too large to read. */
  async function blobText(repository: string, blobId: string | undefined) {
    if (!blobId) return null;
    const { sdk, codecommit } = await client();
    const blob = await codecommit.send(new sdk.GetBlobCommand({ repositoryName: repository, blobId }));
    const bytes = blob.content ?? new Uint8Array();
    if (bytes.length > maxBlobBytes) return `(file is ${bytes.length} bytes, too large to show)\n`;
    return new TextDecoder("utf-8").decode(bytes);
  }

  async function details(repository: string, id: string): Promise<PullRequestDetails> {
    const { sdk, codecommit } = await client();
    const { pullRequest } = await codecommit.send(new sdk.GetPullRequestCommand({ pullRequestId: id }));
    const target = pullRequest?.pullRequestTargets?.find((item) => item.repositoryName === repository) ?? pullRequest?.pullRequestTargets?.[0];
    if (!pullRequest || !target) throw new Error(`CodeCommit has no pull request ${id} in ${repository}.`);
    // The merge base, so the diff is what the pull request adds and not what the destination gained since.
    const before = target.mergeBase ?? target.destinationCommit;
    const after = target.sourceCommit;

    const differences: any[] = [];
    let nextToken: string | undefined;
    do {
      const page: any = await codecommit.send(new sdk.GetDifferencesCommand({ repositoryName: repository, beforeCommitSpecifier: before, afterCommitSpecifier: after, NextToken: nextToken }));
      differences.push(...(page.differences ?? []));
      nextToken = page.NextToken;
    } while (nextToken && differences.length < maxFiles);

    const files: PullRequestDetails["files"] = [];
    const diffs: string[] = [];
    for (const difference of differences.slice(0, maxFiles) as any[]) {
      const filePath = String(difference.afterBlob?.path ?? difference.beforeBlob?.path ?? "");
      const status: ChangedFileStatus = !difference.beforeBlob ? "added" : !difference.afterBlob ? "deleted" : difference.beforeBlob.path !== difference.afterBlob.path ? "renamed" : "modified";
      const diff = await unifiedDiff(filePath, await blobText(repository, difference.beforeBlob?.blobId), await blobText(repository, difference.afterBlob?.blobId));
      files.push({ path: filePath, status, ...countChanges(diff) });
      if (diff) diffs.push(diff);
    }
    for (const rest of differences.slice(maxFiles) as any[]) {
      files.push({ path: String(rest.afterBlob?.path ?? rest.beforeBlob?.path ?? ""), status: "modified", additions: 0, deletions: 0 });
    }

    const comments: PullRequestDetails["comments"] = [];
    try {
      const found: any = await codecommit.send(new sdk.GetCommentsForPullRequestCommand({ pullRequestId: id, repositoryName: repository }));
      for (const thread of found.commentsForPullRequestData ?? []) {
        for (const comment of thread.comments ?? []) {
          if (comment.content && !comment.deleted) {
            comments.push({ author: String(comment.authorArn ?? "").split("/").pop() ?? "", text: String(comment.content), path: thread.location?.filePath, line: thread.location?.filePosition });
          }
        }
      }
    } catch {
      // The discussion is optional context.
    }

    return {
      id,
      title: String(pullRequest.title ?? ""),
      description: String(pullRequest.description ?? ""),
      author: String(pullRequest.authorArn ?? "").split("/").pop() ?? "",
      state: target.mergeMetadata?.isMerged ? "merged" : pullRequest.pullRequestStatus === "OPEN" ? "open" : "closed",
      source: String(target.sourceReference ?? "").replace(/^refs\/heads\//, ""),
      destination: String(target.destinationReference ?? "").replace(/^refs\/heads\//, ""),
      headCommit: target.sourceCommit,
      url: pullRequestUrl(repository, id),
      files,
      diff: diffs.join("\n"),
      comments,
    };
  }

  return {
    id: "codecommit",
    label: "AWS CodeCommit",
    location: `AWS CodeCommit in ${region}`,
    requestNoun: "pull request",
    canOpenPullRequests: () => credentialVariables.some((name) => env[name]?.trim()),
    credentialHint: hint,
    newPullRequestUrl: (repository) => `${consoleBase}/${encodeURIComponent(repository)}/pull-requests/new?region=${region}`,
    pullRequestDetails: details,
    async commentOnPullRequest(url: string, markdown: string) {
      const match = /\/repositories\/([^/]+)\/pull-requests\/(\d+)/.exec(url);
      if (!match) throw new Error(`${url} is not a CodeCommit pull request URL.`);
      const { sdk, codecommit } = await client();
      const repository = decodeURIComponent(match[1]);
      const { pullRequest } = await codecommit.send(new sdk.GetPullRequestCommand({ pullRequestId: match[2] }));
      const target = pullRequest?.pullRequestTargets?.[0];
      if (!target?.sourceCommit || !target.destinationCommit) throw new Error(`CodeCommit did not return the commits of pull request ${match[2]}.`);
      // CodeCommit comments are limited to 10,240 characters.
      const content = markdown.length > 10_000 ? `${markdown.slice(0, 9_900)}\n\n[truncated]` : markdown;
      await codecommit.send(new sdk.PostCommentForPullRequestCommand({ pullRequestId: match[2], repositoryName: repository, beforeCommitId: target.destinationCommit, afterCommitId: target.sourceCommit, content }));
    },
    async openPullRequest(input: PullRequestInput) {
      const { sdk, codecommit } = await client();
      const sourceRef = `refs/heads/${input.source}`;

      let nextToken: string | undefined;
      do {
        const page = await codecommit.send(
          new sdk.ListPullRequestsCommand({ repositoryName: input.repository, pullRequestStatus: "OPEN", nextToken })
        );
        for (const id of page.pullRequestIds ?? []) {
          const found = await codecommit.send(new sdk.GetPullRequestCommand({ pullRequestId: id }));
          const targets = found.pullRequest?.pullRequestTargets ?? [];
          if (targets.some((target) => target.repositoryName === input.repository && target.sourceReference === sourceRef)) {
            return { url: pullRequestUrl(input.repository, id), existing: true };
          }
        }
        nextToken = page.nextToken;
      } while (nextToken);

      try {
        await codecommit.send(new sdk.GetBranchCommand({ repositoryName: input.repository, branchName: input.source }));
      } catch (error) {
        if (error instanceof Error && error.name === "BranchDoesNotExistException") {
          throw new Error(`Branch ${input.source} is not on CodeCommit for ${input.repository}. Push it, then re-run with --approve.`);
        }
        throw error;
      }

      const created = await codecommit.send(
        new sdk.CreatePullRequestCommand({
          title: input.title.slice(0, 150),
          description: input.description.length > 10240 ? `${input.description.slice(0, 10200)}\n\n[truncated]` : input.description,
          targets: [{ repositoryName: input.repository, sourceReference: input.source, destinationReference: input.destination }],
        })
      );
      const id = created.pullRequest?.pullRequestId ?? "";
      return { url: id ? pullRequestUrl(input.repository, id) : "", existing: false };
    },
  };
}
