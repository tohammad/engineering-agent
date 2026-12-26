import { ScmSettings } from "../../types.js";
import { firstEnv, requestJson } from "./http.js";
import { ChangedFileStatus, PullRequestDetails, PullRequestInput, ScmProvider } from "./types.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

/** GitHub or GitHub Enterprise Server. A token with pull request write access to the repositories. */
export function createGitHub(settings: ScmSettings, env: NodeJS.ProcessEnv = actorEnv()): ScmProvider {
  const web = settings.webUrl ?? "https://github.com";
  const api = settings.apiUrl ?? (web === "https://github.com" ? "https://api.github.com" : `${web}/api/v3`);
  const owner = settings.namespace;
  const token = () => firstEnv(env, [settings.tokenEnv, "GITHUB_TOKEN", "GH_TOKEN"]);
  const hint = `Set ${settings.tokenEnv ?? "GITHUB_TOKEN"} in backend/.env.`;

  async function call(path: string, init: RequestInit = {}) {
    const value = token();
    if (!value) throw new Error(`GitHub token is missing. ${hint}`);
    return requestJson(`${api}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${value}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(init.headers ?? {}),
      },
    });
  }

  const repo = (name: string) => `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

  async function list(path: string, limit = 10) {
    const values: any[] = [];
    for (let page = 1; page <= limit; page += 1) {
      const result = await call(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      if (!result.ok || !Array.isArray(result.json)) break;
      values.push(...result.json);
      if (result.json.length < 100) break;
    }
    return values;
  }

  async function details(repository: string, id: string): Promise<PullRequestDetails> {
    const base = `${repo(repository)}/pulls/${id}`;
    const pr = await call(base);
    if (!pr.ok) throw new Error(`GitHub ${pr.status} reading pull request ${id} of ${repository}. ${pr.json?.message ?? pr.text.slice(0, 200)}`);
    const diff = await call(base, { headers: { Accept: "application/vnd.github.v3.diff" } });
    if (!diff.ok) throw new Error(`GitHub ${diff.status} reading the diff of pull request ${id}. ${diff.json?.message ?? diff.text.slice(0, 200)}`);
    const files = await list(`${base}/files`);
    const inline = await list(`${base}/comments`, 3);
    const conversation = await list(`${repo(repository)}/issues/${id}/comments`, 3);
    const status: Record<string, ChangedFileStatus> = { added: "added", removed: "deleted", modified: "modified", renamed: "renamed", copied: "added", changed: "modified" };
    return {
      id,
      title: String(pr.json.title ?? ""),
      description: String(pr.json.body ?? ""),
      author: String(pr.json.user?.login ?? ""),
      ...(pr.json.user?.login ? { authorMention: `@${pr.json.user.login}` } : {}),
      state: pr.json.merged ? "merged" : pr.json.state === "open" ? "open" : "closed",
      source: String(pr.json.head?.ref ?? ""),
      destination: String(pr.json.base?.ref ?? ""),
      headCommit: pr.json.head?.sha,
      url: String(pr.json.html_url ?? ""),
      files: files.map((file) => ({ path: String(file.filename), status: status[file.status] ?? "modified", additions: Number(file.additions ?? 0), deletions: Number(file.deletions ?? 0) })),
      diff: diff.text,
      comments: [
        ...conversation.map((item) => ({ author: String(item.user?.login ?? ""), text: String(item.body ?? "") })),
        ...inline.map((item) => ({ author: String(item.user?.login ?? ""), text: String(item.body ?? ""), path: item.path, line: item.line ?? item.original_line ?? undefined })),
      ].filter((item) => item.text),
    };
  }

  return {
    id: "github",
    label: "GitHub",
    location: `GitHub owner ${owner}`,
    requestNoun: "pull request",
    canOpenPullRequests: () => Boolean(token()),
    credentialHint: hint,
    newPullRequestUrl: (repository, source, destination) =>
      `${web}/${owner}/${repository}/compare/${encodeURIComponent(destination)}...${encodeURIComponent(source)}?expand=1`,
    pullRequestDetails: details,
    async commentOnPullRequest(url: string, markdown: string) {
      const match = /\/([^/]+)\/([^/]+)\/pull\/(\d+)/.exec(url);
      if (!match) throw new Error(`${url} is not a GitHub pull request URL.`);
      const result = await call(`${repo(match[2])}/issues/${match[3]}/comments`, { method: "POST", body: JSON.stringify({ body: markdown.slice(0, 65000) }) });
      if (!result.ok) throw new Error(`GitHub did not accept the comment (${result.status}). ${result.json?.message ?? ""}`.trim());
    },
    async openPullRequest(input: PullRequestInput) {
      const open = await call(`${repo(input.repository)}/pulls?state=open&head=${encodeURIComponent(`${owner}:${input.source}`)}`);
      const found = Array.isArray(open.json) ? open.json[0] : undefined;
      if (open.ok && found) return { url: String(found.html_url ?? ""), existing: true };

      const branch = await call(`${repo(input.repository)}/branches/${encodeURIComponent(input.source)}`);
      if (branch.status === 404) {
        throw new Error(`Branch ${input.source} is not on GitHub for ${input.repository}. Push it, then re-run with --approve.`);
      }
      const result = await call(`${repo(input.repository)}/pulls`, {
        method: "POST",
        body: JSON.stringify({ title: input.title.slice(0, 255), body: input.description, head: input.source, base: input.destination }),
      });
      if (!result.ok) {
        const detail = [result.json?.message, ...(result.json?.errors ?? []).map((item: { message?: string }) => item.message)].filter(Boolean).join(" ");
        throw new Error(`GitHub did not open the pull request for ${input.repository} (${result.status}). ${detail || result.text}`);
      }
      return { url: String(result.json.html_url ?? ""), existing: false };
    },
  };
}
