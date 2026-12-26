import { ScmSettings } from "../../types.js";
import { firstEnv, requestJson } from "./http.js";
import { ChangedFileStatus, MergeInput, PullRequestDetails, PullRequestInput, PullRequestStatus, ScmProvider } from "./types.js";
import { sleep } from "../jenkins/client.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

/** Bitbucket Cloud. An Atlassian API token with read:repository, read:pullrequest, and write:pullrequest, or a legacy app password. */
export function createBitbucket(settings: ScmSettings, env: NodeJS.ProcessEnv = actorEnv()): ScmProvider {
  const api = settings.apiUrl ?? "https://api.bitbucket.org/2.0";
  const web = settings.webUrl ?? "https://bitbucket.org";
  const workspace = settings.namespace;

  const credentials = () => bitbucketCredentials(env, settings);

  async function call(path: string, init: RequestInit = {}) {
    const found = credentials();
    if (!found) throw new Error(`Bitbucket credentials are missing. ${hint}`);
    return requestJson(`${api}${path}`, {
      ...init,
      headers: { Authorization: `Basic ${Buffer.from(`${found.user}:${found.secret}`).toString("base64")}`, ...(init.headers ?? {}) },
    });
  }

  const repo = (name: string) => `/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(name)}`;

  async function branchExists(repository: string, branch: string) {
    const result = await call(`${repo(repository)}/refs/branches/${encodeURIComponent(branch)}`);
    if (result.status === 404) return false;
    if (!result.ok) throw new Error(`Bitbucket ${result.status}: ${result.text}`);
    return true;
  }

  async function openPullRequestFor(repository: string, source: string) {
    const q = `source.branch.name="${source.replaceAll('"', '\\"')}" AND state="OPEN"`;
    const result = await call(`${repo(repository)}/pullrequests?q=${encodeURIComponent(q)}`);
    if (!result.ok) return undefined;
    const found = (result.json.values ?? [])[0];
    return found ? String(found.links?.html?.href ?? "") : undefined;
  }

  /** The repository and id of a pull request URL such as https://bitbucket.org/ws/repo/pull-requests/12. */
  function parseUrl(url: string) {
    const parsed = parseBitbucketPullRequestUrl(url);
    if (!parsed) throw new Error(`${url} is not a Bitbucket pull request URL.`);
    if (parsed.workspace.toLowerCase() !== workspace.toLowerCase()) {
      throw new Error(`${url} is in workspace ${parsed.workspace}, not ${workspace}.`);
    }
    return parsed;
  }

  async function status(url: string): Promise<PullRequestStatus> {
    const { repository, id } = parseUrl(url);
    const result = await call(`${repo(repository)}/pullrequests/${id}`);
    if (!result.ok) throw new Error(`Bitbucket ${result.status} reading pull request ${id} of ${repository}. ${result.json?.error?.message ?? result.text}`);
    const statuses = await call(`${repo(repository)}/pullrequests/${id}/statuses?pagelen=50`);
    const values: Array<{ state?: string; name?: string; key?: string }> = statuses.ok ? statuses.json.values ?? [] : [];
    const failed = values.filter((item) => item.state === "FAILED" || item.state === "STOPPED").map((item) => item.name || item.key || "check");
    const pending = values.some((item) => item.state === "INPROGRESS");
    return {
      id: String(id),
      state: result.json.state,
      source: String(result.json.source?.branch?.name ?? ""),
      destination: String(result.json.destination?.branch?.name ?? ""),
      mergeCommit: result.json.merge_commit?.hash,
      approvals: ((result.json.participants ?? []) as Array<{ approved?: boolean }>).filter((person) => person.approved === true).length,
      checks: { state: values.length === 0 ? "none" : failed.length ? "failed" : pending ? "pending" : "passed", failed },
    };
  }

  /** Every page of a list, following Bitbucket's next links. */
  async function pages(path: string, limit = 10) {
    const values: any[] = [];
    let next: string | undefined = path;
    for (let page = 0; next && page < limit; page += 1) {
      const result = await call(next);
      if (!result.ok) throw new Error(`Bitbucket ${result.status} reading ${path}. ${result.json?.error?.message ?? result.text}`);
      values.push(...(result.json.values ?? []));
      next = typeof result.json.next === "string" ? result.json.next.replace(api, "") : undefined;
    }
    return values;
  }

  async function details(repository: string, id: string): Promise<PullRequestDetails> {
    const base = `${repo(repository)}/pullrequests/${id}`;
    const pr = await call(base);
    if (!pr.ok) throw new Error(`Bitbucket ${pr.status} reading pull request ${id} of ${repository}. ${pr.json?.error?.message ?? pr.text}`);
    const stat = await pages(`${base}/diffstat?pagelen=100`);
    // The diff endpoint redirects to the diff of the two commits. The redirect is followed.
    const diff = await call(`${base}/diff`, { headers: { Accept: "text/plain" } });
    if (!diff.ok) throw new Error(`Bitbucket ${diff.status} reading the diff of pull request ${id}. ${diff.text.slice(0, 200)}`);
    const comments = await pages(`${base}/comments?pagelen=100`, 3).catch(() => []);
    const status: Record<string, ChangedFileStatus> = { added: "added", removed: "deleted", modified: "modified", renamed: "renamed" };
    return {
      id,
      title: String(pr.json.title ?? ""),
      description: String(pr.json.description ?? ""),
      author: String(pr.json.author?.display_name ?? pr.json.author?.nickname ?? ""),
      ...(pr.json.author?.account_id ? { authorMention: `@{${pr.json.author.account_id}}` } : {}),
      state: pr.json.state === "MERGED" ? "merged" : pr.json.state === "OPEN" ? "open" : "closed",
      source: String(pr.json.source?.branch?.name ?? ""),
      destination: String(pr.json.destination?.branch?.name ?? ""),
      headCommit: pr.json.source?.commit?.hash,
      url: String(pr.json.links?.html?.href ?? ""),
      files: stat.map((item) => ({
        path: String(item.new?.path ?? item.old?.path ?? ""),
        status: status[item.status] ?? "modified",
        additions: Number(item.lines_added ?? 0),
        deletions: Number(item.lines_removed ?? 0),
      })),
      diff: diff.text,
      comments: comments
        .filter((item) => !item.deleted && item.content?.raw)
        .map((item) => ({ author: String(item.user?.display_name ?? ""), text: String(item.content.raw), path: item.inline?.path, line: item.inline?.to ?? item.inline?.from ?? undefined })),
    };
  }

  const hint = `Set ${settings.userEnv ?? "BITBUCKET_EMAIL"} and ${settings.tokenEnv ?? "BITBUCKET_API_TOKEN"} in backend/.env.`;

  return {
    id: "bitbucket",
    label: "Bitbucket",
    location: `Bitbucket workspace ${workspace}`,
    requestNoun: "pull request",
    canOpenPullRequests: () => credentials() !== null,
    credentialHint: hint,
    newPullRequestUrl: (repository, source, destination) => newBitbucketPullRequestUrl(workspace, repository, source, destination, web),
    async openPullRequest(input: PullRequestInput) {
      const existing = await openPullRequestFor(input.repository, input.source);
      if (existing) return { url: existing, existing: true };
      if (!(await branchExists(input.repository, input.source))) {
        throw new Error(`Branch ${input.source} is not on Bitbucket for ${input.repository}. Push it, then re-run with --approve.`);
      }
      const result = await call(`${repo(input.repository)}/pullrequests`, {
        method: "POST",
        body: JSON.stringify({
          title: input.title.slice(0, 255),
          description: input.description,
          source: { branch: { name: input.source } },
          destination: { branch: { name: input.destination } },
          close_source_branch: false,
        }),
      });
      if (!result.ok) {
        throw new Error(`Bitbucket did not open the pull request for ${input.repository} (${result.status}). ${result.json?.error?.message ?? result.text}`);
      }
      return { url: String(result.json.links?.html?.href ?? ""), existing: false };
    },
    pullRequestStatus: status,
    pullRequestDetails: details,
    async updatePullRequestDestination(url: string, destination: string) {
      const { repository, id } = parseUrl(url);
      const result = await call(`${repo(repository)}/pullrequests/${id}`, { method: "PUT", body: JSON.stringify({ destination: { branch: { name: destination } } }) });
      if (!result.ok) {
        throw new Error(`Bitbucket did not move pull request ${id} of ${repository} to ${destination} (${result.status}). ${result.json?.error?.message ?? result.text}`.trim());
      }
    },
    async mergePullRequest(input: MergeInput) {
      const { repository, id } = parseUrl(input.url);
      const result = await call(`${repo(repository)}/pullrequests/${id}/merge`, {
        method: "POST",
        body: JSON.stringify({
          type: "pullrequest",
          merge_strategy: bitbucketStrategy(input.strategy),
          close_source_branch: input.closeSourceBranch,
          ...(input.message ? { message: input.message } : {}),
        }),
      });
      if (result.status === 202) {
        // Large merges finish in the background. Wait for the pull request to report MERGED.
        for (let attempt = 0; attempt < 30; attempt += 1) {
          await sleep(4000);
          const now = await status(input.url);
          if (now.state === "MERGED") return { commit: now.mergeCommit };
        }
        throw new Error(`Bitbucket accepted the merge of pull request ${id} in ${repository} but it has not finished. Check it in Bitbucket.`);
      }
      if (!result.ok) {
        throw new Error(`Bitbucket did not merge pull request ${id} in ${repository} (${result.status}). ${result.json?.error?.message ?? result.text}`.trim());
      }
      return { commit: result.json.merge_commit?.hash };
    },
    async commentOnPullRequest(url: string, markdown: string, anchor?: { path: string; line: number }) {
      const { repository, id } = parseUrl(url);
      const post = (body: Record<string, unknown>) => call(`${repo(repository)}/pullrequests/${id}/comments`, { method: "POST", body: JSON.stringify(body) });
      if (anchor) {
        const inline = await post({ content: { raw: markdown.slice(0, 30000) }, inline: { path: anchor.path, to: anchor.line } });
        if (inline.ok) return { inline: true };
        // A line that is not in the diff is refused. The comment is still worth posting, with its place in the words.
        if (inline.status !== 400 && inline.status !== 404) throw new Error(`Bitbucket did not accept the comment on pull request ${id} (${inline.status}).`);
        const general = await post({ content: { raw: `**${anchor.path}:${anchor.line}**\n\n${markdown}`.slice(0, 30000) } });
        if (!general.ok) throw new Error(`Bitbucket did not accept the comment on pull request ${id} (${general.status}).`);
        return { inline: false };
      }
      const result = await post({ content: { raw: markdown.slice(0, 30000) } });
      if (!result.ok) throw new Error(`Bitbucket did not accept the comment on pull request ${id} (${result.status}).`);
      return { inline: false };
    },
  };
}

export function bitbucketCredentials(env: NodeJS.ProcessEnv = actorEnv(), settings: Pick<ScmSettings, "userEnv" | "tokenEnv"> = {}) {
  const user = firstEnv(env, [settings.userEnv, "BITBUCKET_USERNAME", "BITBUCKET_EMAIL"]);
  const secret = firstEnv(env, [settings.tokenEnv, "BITBUCKET_API_TOKEN", "BITBUCKET_APP_PASSWORD"]);
  if (!user || !secret) return null;
  return { user, secret };
}

export function newBitbucketPullRequestUrl(workspace: string, repository: string, source: string, destination: string, web = "https://bitbucket.org") {
  const query = new URLSearchParams({ source, dest: destination, t: "1" });
  return `${web}/${workspace}/${repository}/pull-requests/new?${query}`;
}

export function parseBitbucketPullRequestUrl(url: string) {
  const match = /^https?:\/\/[^/]+\/([^/]+)\/([^/]+)\/pull-requests\/(\d+)/i.exec(url.trim());
  return match ? { workspace: match[1], repository: match[2], id: Number(match[3]) } : null;
}

/** Bitbucket Cloud's names: merge_commit, squash, fast_forward. */
export function bitbucketStrategy(strategy: MergeInput["strategy"]) {
  return strategy === "fast-forward" ? "fast_forward" : strategy === "merge" ? "merge_commit" : "squash";
}
