import { ScmSettings } from "../../types.js";
import { firstEnv, requestJson } from "./http.js";
import { countChanges, withGitHeaders } from "./diff.js";
import { ChangedFileStatus, PullRequestDetails, PullRequestInput, ScmProvider } from "./types.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

/** GitLab.com or self-managed GitLab. A personal, group, or project access token with the api scope. */
export function createGitLab(settings: ScmSettings, env: NodeJS.ProcessEnv = actorEnv()): ScmProvider {
  const web = settings.webUrl ?? "https://gitlab.com";
  const api = settings.apiUrl ?? `${web}/api/v4`;
  const group = settings.namespace;
  const token = () => firstEnv(env, [settings.tokenEnv, "GITLAB_TOKEN"]);
  const hint = `Set ${settings.tokenEnv ?? "GITLAB_TOKEN"} in backend/.env.`;

  async function call(path: string, init: RequestInit = {}) {
    const value = token();
    if (!value) throw new Error(`GitLab token is missing. ${hint}`);
    return requestJson(`${api}${path}`, { ...init, headers: { "PRIVATE-TOKEN": value, ...(init.headers ?? {}) } });
  }

  const project = (name: string) => `/projects/${encodeURIComponent(`${group}/${name}`)}`;

  async function details(repository: string, id: string): Promise<PullRequestDetails> {
    const base = `${project(repository)}/merge_requests/${id}`;
    const mr = await call(base);
    if (!mr.ok) throw new Error(`GitLab ${mr.status} reading merge request ${id} of ${repository}. ${mr.json?.message ?? mr.text.slice(0, 200)}`);
    const changes = await call(`${base}/changes`);
    if (!changes.ok) throw new Error(`GitLab ${changes.status} reading the changes of merge request ${id}. ${changes.json?.message ?? changes.text.slice(0, 200)}`);
    const notes = await call(`${base}/notes?per_page=100&sort=asc`);
    const entries: any[] = changes.json.changes ?? [];
    const files = entries.map((entry) => {
      const status: ChangedFileStatus = entry.new_file ? "added" : entry.deleted_file ? "deleted" : entry.renamed_file ? "renamed" : "modified";
      const diff = withGitHeaders(String(entry.old_path), String(entry.new_path), String(entry.diff ?? ""), status);
      return { path: String(entry.new_path), status, diff, ...countChanges(String(entry.diff ?? "")) };
    });
    return {
      id,
      title: String(mr.json.title ?? ""),
      description: String(mr.json.description ?? ""),
      author: String(mr.json.author?.name ?? mr.json.author?.username ?? ""),
      ...(mr.json.author?.username ? { authorMention: `@${mr.json.author.username}` } : {}),
      state: mr.json.state === "merged" ? "merged" : mr.json.state === "opened" ? "open" : "closed",
      source: String(mr.json.source_branch ?? ""),
      destination: String(mr.json.target_branch ?? ""),
      headCommit: mr.json.sha,
      url: String(mr.json.web_url ?? ""),
      files: files.map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions })),
      diff: files.map((file) => file.diff).join("\n"),
      comments: (Array.isArray(notes.json) ? notes.json : [])
        .filter((note: any) => !note.system && note.body)
        .map((note: any) => ({ author: String(note.author?.name ?? ""), text: String(note.body), path: note.position?.new_path, line: note.position?.new_line ?? undefined })),
    };
  }

  return {
    id: "gitlab",
    label: "GitLab",
    location: `GitLab group ${group}`,
    requestNoun: "merge request",
    canOpenPullRequests: () => Boolean(token()),
    credentialHint: hint,
    newPullRequestUrl: (repository, source, destination) => {
      const query = new URLSearchParams({
        "merge_request[source_branch]": source,
        "merge_request[target_branch]": destination,
      });
      return `${web}/${group}/${repository}/-/merge_requests/new?${query}`;
    },
    pullRequestDetails: details,
    async commentOnPullRequest(url: string, markdown: string) {
      const match = /\/([^/]+)\/-\/merge_requests\/(\d+)/.exec(url);
      if (!match) throw new Error(`${url} is not a GitLab merge request URL.`);
      const result = await call(`${project(match[1])}/merge_requests/${match[2]}/notes`, { method: "POST", body: JSON.stringify({ body: markdown.slice(0, 1_000_000) }) });
      if (!result.ok) throw new Error(`GitLab did not accept the comment (${result.status}). ${result.json?.message ?? ""}`.trim());
    },
    async openPullRequest(input: PullRequestInput) {
      const query = new URLSearchParams({ state: "opened", source_branch: input.source, target_branch: input.destination });
      const open = await call(`${project(input.repository)}/merge_requests?${query}`);
      const found = Array.isArray(open.json) ? open.json[0] : undefined;
      if (open.ok && found) return { url: String(found.web_url ?? ""), existing: true };

      const branch = await call(`${project(input.repository)}/repository/branches/${encodeURIComponent(input.source)}`);
      if (branch.status === 404) {
        throw new Error(`Branch ${input.source} is not on GitLab for ${input.repository}. Push it, then re-run with --approve.`);
      }
      const result = await call(`${project(input.repository)}/merge_requests`, {
        method: "POST",
        body: JSON.stringify({
          source_branch: input.source,
          target_branch: input.destination,
          title: input.title.slice(0, 255),
          description: input.description,
          remove_source_branch: false,
        }),
      });
      if (!result.ok) {
        const message = Array.isArray(result.json?.message) ? result.json.message.join(" ") : result.json?.message ?? result.text;
        throw new Error(`GitLab did not open the merge request for ${input.repository} (${result.status}). ${message}`);
      }
      return { url: String(result.json.web_url ?? ""), existing: false };
    },
  };
}
