import type { TrackerSettings } from "../../../platform/config/index.js";
import { Story } from "../../../types.js";
import { CreateIssueOptions, IssueTracker, LiveView, RoadmapIssue, TimesheetIssueRecord, TimesheetLoad } from "../types.js";
import { progressDoc } from "./live.js";
import { placeBlock, replaceBelowBlock } from "./block.js";
import { markdownToAdf } from "./markdown.js";
import { adfToText } from "./adf.js";
import { actorEnv } from "../../../platform/usercredentials/actor.js";

type JiraRoute = "gateway" | "site";


interface JiraResult {
  ok: boolean;
  status: number;
  text: string;
  json: any;
}

/**
 * Jira Cloud. Credentials come from JIRA_EMAIL and JIRA_API_TOKEN, the site from tracker.base_url.
 * A scoped API token is only accepted by the Atlassian gateway, so both routes are tried once and the working one is kept.
 */
export function createJiraTracker(settings: TrackerSettings, env: NodeJS.ProcessEnv = actorEnv()): IssueTracker {
  let pinnedRoute: JiraRoute | null = null;
  let cachedCloudId: string | null = null;
  const subtaskTypeCache = new Map<string, { id: string; name: string }>();
  const storyTypeCache = new Map<string, { id: string; name: string }>();

  function siteBase() {
    const base = (settings.baseUrl || env.JIRA_BASE_URL || "").replace(/\/$/, "");
    if (!base) throw new Error("Jira base URL is missing. Set tracker.base_url in config/agent.yaml or JIRA_BASE_URL in .env.");
    return base;
  }

  function authHeader() {
    return `Basic ${Buffer.from(`${env.JIRA_EMAIL}:${env.JIRA_API_TOKEN}`).toString("base64")}`;
  }

  async function cloudId(base: string) {
    if (env.JIRA_CLOUD_ID) return env.JIRA_CLOUD_ID;
    if (cachedCloudId) return cachedCloudId;
    const response = await fetch(`${base}/_edge/tenant_info`);
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`Could not read the Jira cloud id from ${base}/_edge/tenant_info (HTTP ${response.status}).`);
    }
    const json = JSON.parse(text) as { cloudId?: string };
    if (!json.cloudId) throw new Error(`Jira tenant info at ${base} did not include a cloud id.`);
    cachedCloudId = json.cloudId;
    return cachedCloudId;
  }

  async function fetchJira(url: string, init: RequestInit = {}): Promise<JiraResult> {
    const response = await fetch(url, {
      ...init,
      headers: {
        Authorization: authHeader(),
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const text = await response.text();
    let json: any = {};
    if (text && response.status !== 204) {
      try {
        json = JSON.parse(text);
      } catch {
        json = {};
      }
    }
    return { ok: response.ok, status: response.status, text, json };
  }

  async function jiraResult(path: string, init: RequestInit = {}) {
    const base = siteBase();
    const routes: JiraRoute[] = pinnedRoute ? [pinnedRoute] : ["gateway", "site"];
    let last: JiraResult = { ok: false, status: 0, text: "", json: {} };

    for (const route of routes) {
      const id = route === "gateway" ? await cloudId(base) : undefined;
      last = await fetchJira(jiraResourceUrl(base, path, route, id), init);
      if (last.ok || last.status === 204) {
        pinnedRoute = route;
        return last;
      }
      if (pinnedRoute || !authShapedFailure(path, last.status)) break;
    }
    return last;
  }

  async function jira(path: string, init: RequestInit = {}) {
    const result = await jiraResult(path, init);
    if (!result.ok) {
      if (authShapedFailure(path, result.status)) await explainAuthFailure(path, result.status, result.text);
      throw new Error(`Jira ${result.status}: ${result.text}`);
    }
    if (result.status === 204) return {};
    return result.json;
  }

  async function explainAuthFailure(path: string, status: number, text: string) {
    if (path === "/rest/api/3/myself") return;
    const me = await jiraResult("/rest/api/3/myself");
    const email = env.JIRA_EMAIL;
    if (me.status === 401 || me.status === 403) {
      throw new Error(
        `Jira did not accept JIRA_API_TOKEN for ${email}. A token created with "Create API token with scopes" is sent to https://api.atlassian.com/ex/jira/{cloudId}. Open the token, choose View scopes, and confirm the Jira scopes read:jira-work, write:jira-work, and read:jira-user. Scopes cannot be changed afterward, so create a new scoped token if any of those are missing. JIRA_EMAIL must be the account that owns the token. /myself returned HTTP ${me.status}.`
      );
    }
    if (status === 404 && isIssueKeyRequest(path)) {
      const key = path.split("/issue/")[1]?.split(/[/?]/)[0];
      const account = me.json?.emailAddress || me.json?.displayName || email;
      throw new Error(
        `Jira account ${account} cannot open ${key}. The issue is missing, this account cannot browse it, or the token is missing read:jira-work. ${text}`
      );
    }
  }

  async function getStory(key: string, options: { fieldNames?: string[] } = {}): Promise<Story> {
    const wanted = (options.fieldNames ?? []).map((name) => name.trim()).filter(Boolean);
    // names maps each field id to its display name, so a custom field is found by what people call it.
    const issue = await jira(`/rest/api/3/issue/${key}${wanted.length ? "?expand=names" : ""}`);
    const names: Record<string, string> = issue.names ?? {};
    const fields: Record<string, string> = {};
    const missingFields: string[] = [];
    for (const name of wanted) {
      const id = Object.keys(names).find((candidate) => names[candidate].toLowerCase() === name.toLowerCase());
      if (!id || !(id in issue.fields)) missingFields.push(name);
      else {
        const text = customFieldText(issue.fields[id]);
        if (text) fields[name.toLowerCase()] = text;
      }
    }
    const comments = await jira(`/rest/api/3/issue/${key}/comment?maxResults=100`);

    const parentKey = parentOfSubtask(issue.fields);
    return {
      key,
      summary: issue.fields.summary,
      description: adfToText(issue.fields.description),
      projectKey: issue.fields.project.key,
      ...(issue.fields.issuetype?.name ? { issueType: String(issue.fields.issuetype.name) } : {}),
      ...(parentKey ? { parentKey } : {}),
      comments: (comments.comments ?? []).map((comment: { body?: unknown }) => adfToText(comment.body)),
      commentInfo: (comments.comments ?? []).map((comment: { id?: unknown; created?: unknown; body?: unknown; author?: { displayName?: unknown; accountId?: unknown } }) => ({ id: String(comment.id ?? ""), created: String(comment.created ?? ""), text: adfToText(comment.body), ...(comment.author?.displayName ? { author: String(comment.author.displayName) } : {}), ...(comment.author?.accountId ? { authorId: String(comment.author.accountId) } : {}) })),
      attachments: (Array.isArray(issue.fields.attachment) ? issue.fields.attachment : []).map((file: any) => ({ id: String(file.id), name: String(file.filename ?? file.id), size: Number(file.size) || 0, mimeType: String(file.mimeType ?? "") })),
      labels: Array.isArray(issue.fields.labels) ? issue.fields.labels.map(String) : [],
      fixVersions: Array.isArray(issue.fields.fixVersions) ? issue.fields.fixVersions.map((item: { name?: unknown }) => String(item.name ?? "")).filter(Boolean) : [],
      components: Array.isArray(issue.fields.components) ? issue.fields.components.map((item: { name?: unknown }) => String(item.name ?? "")).filter(Boolean) : [],
      ...(issue.fields.timetracking?.originalEstimate ? { originalEstimate: String(issue.fields.timetracking.originalEstimate) } : {}),
      ...(/^epic$/i.test(String(issue.fields.parent?.fields?.issuetype?.name ?? "")) ? { epicKey: String(issue.fields.parent.key) } : {}),
      ...(wanted.length ? { fields, missingFields } : {}),
      subtasks: (issue.fields.subtasks ?? []).map((subtask: any) => ({
        key: subtask.key,
        summary: subtask.fields.summary,
        status: subtask.fields.status?.name ?? "",
      })),
    };
  }

  let signedInAccountId: string | null | undefined;

  /** The account the token belongs to: the person (or agent account) every issue made here is given to. Null when Jira will not say. */
  async function currentAccountId() {
    if (signedInAccountId !== undefined) return signedInAccountId;
    try {
      const me = await jira("/rest/api/3/myself");
      signedInAccountId = typeof me.accountId === "string" && me.accountId ? me.accountId : null;
    } catch {
      signedInAccountId = null;
    }
    return signedInAccountId;
  }

  async function currentUser() {
    const me = await jira("/rest/api/3/myself");
    return { id: String(me.accountId ?? ""), name: String(me.displayName ?? "") };
  }

  /**
   * Gives an issue to the signed-in account. Done after the issue exists, because a project's create screen may not
   * have an Assignee field, and an issue left unassigned is easy to lose in a board. A failure is logged and never
   * stops the run: the issue is there, only its assignee is missing.
   */
  async function assignToMe(key: string) {
    const accountId = await currentAccountId();
    if (!accountId) return;
    try {
      await jira(`/rest/api/3/issue/${key}/assignee`, { method: "PUT", body: JSON.stringify({ accountId }) });
    } catch (error) {
      console.log(`Could not assign ${key} to the signed-in Jira account: ${error instanceof Error ? error.message.slice(0, 160) : String(error)}`);
    }
  }

  async function createIssue(projectKey: string, summary: string, description: string, issueType: string | string[], options: CreateIssueOptions = {}) {
    const project = await jira(`/rest/api/3/project/${encodeURIComponent(projectKey)}`);
    const projectId = (project.id as string) || projectKey;
    const preferred = (Array.isArray(issueType) ? issueType : [issueType]).map((name) => name.trim()).filter(Boolean);
    const chosen = options.epic ? selectEpicType(await projectIssueTypes(projectId, projectKey), preferred) : await storyTypeFor(projectId, projectKey, preferred);
    const requested = preferred[0] ?? (options.epic ? "Epic" : "Story");
    if (chosen.name.toLowerCase() !== requested.toLowerCase()) {
      console.log(`Jira project ${projectKey} has no issue type "${requested}". Using "${chosen.name}".`);
    }
    const dates = await requiredDatesForCreate(projectId, chosen.id);
    const body = description.length > 30000 ? `${description.slice(0, 30000)}\n\n[truncated]` : description;
    const created = await jira(`/rest/api/3/issue`, {
      method: "POST",
      body: JSON.stringify({
        fields: {
          project: { key: projectKey },
          summary,
          description: options.markdown ? markdownToAdf(body) : paragraph(body),
          issuetype: { id: chosen.id },
          ...(options.parentKey ? { parent: { key: options.parentKey } } : {}),
          ...(options.labels?.length ? { labels: options.labels } : {}),
          ...dates,
        },
      }),
    });
    await assignToMe(created.key as string);
    return { key: created.key as string };
  }

  /** Jira values that go into a JQL string are refused when they could end it, not escaped. */
  function jqlSafe(value: string, what: string) {
    if (/["\\\n]/.test(value)) throw new Error(`${what} "${value}" has a character that is not allowed in a JQL search.`);
    return value;
  }

  function projectKeyOf(projectKey: string) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(projectKey)) throw new Error(`Project key "${projectKey}" is not valid in a JQL search.`);
    return projectKey;
  }

  async function setParent(key: string, parentKey: string) {
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ fields: { parent: { key: parentKey } } }) });
  }

  async function findEpics(projectKey: string, text = "", limit = 25) {
    const words = text.trim() ? ` AND summary ~ "${jqlSafe(text.trim(), "Search text")}"` : "";
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({
        jql: `project = ${projectKeyOf(projectKey)} AND issuetype = Epic AND statusCategory != Done${words} ORDER BY updated DESC`,
        fields: ["summary", "status"],
        maxResults: limit,
      }),
    });
    return (result.issues ?? []).map((issue: any) => ({ key: String(issue.key), summary: String(issue.fields?.summary ?? ""), status: String(issue.fields?.status?.name ?? "") }));
  }

  const statusIn = (list: string[]) => (status: string) => list.some((item) => item.toLowerCase() === status.trim().toLowerCase());
  const notStarted = statusIn(settings.notStartedStatuses ?? ["To Do", "Backlog", "Open"]);
  const isDone = statusIn(settings.doneStatuses ?? ["Done", "Closed", "Resolved"]);

  /** Everything under an epic, with when each issue started and finished (from its history) and what blocks it. */
  async function listRoadmap(epicKey: string): Promise<RoadmapIssue[]> {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(epicKey)) throw new Error(`"${epicKey}" is not an issue key.`);
    const search = async (jql: string) => {
      const out: any[] = [];
      let token: string | undefined;
      do {
        const result = await jira(`/rest/api/3/search/jql`, {
          method: "POST",
          body: JSON.stringify({ jql, fields: ["summary", "status", "issuetype", "parent", "labels", "created", "updated", "resolutiondate", "issuelinks"], expand: "changelog", maxResults: 100, ...(token ? { nextPageToken: token } : {}) }),
        });
        out.push(...(result.issues ?? []));
        token = result.nextPageToken || undefined;
      } while (token && out.length < 400);
      return out;
    };
    const toIssue = (issue: any): RoadmapIssue => {
      const histories: any[] = issue.changelog?.histories ?? [];
      const moves = histories
        .flatMap((history) => (history.items ?? []).filter((item: any) => item.field === "status").map((item: any) => ({ at: String(history.created ?? ""), to: String(item.toString ?? "") })))
        .sort((a, b) => a.at.localeCompare(b.at));
      // A done status from tracker.done_statuses ends the work for the roadmap, even where Jira still keeps it in progress.
      const statusCategory = String(issue.fields?.status?.statusCategory?.key ?? "new");
      const doneEarly = isDone(String(issue.fields?.status?.name ?? "")) && statusCategory !== "done";
      const category = doneEarly ? "done" : statusCategory;
      const started = moves.find((move) => !notStarted(move.to) && !isDone(move.to));
      const finished = moves.find((move) => isDone(move.to));
      const links: any[] = issue.fields?.issuelinks ?? [];
      const doneAtOf = () => isoOrUndefined(doneEarly ? undefined : issue.fields?.resolutiondate) ?? isoOrUndefined(finished?.at) ?? isoOrUndefined(moves.at(-1)?.at) ?? isoOrUndefined(issue.fields?.updated) ?? isoOrUndefined(issue.fields?.created);
      return {
        key: String(issue.key),
        summary: String(issue.fields?.summary ?? ""),
        type: String(issue.fields?.issuetype?.name ?? ""),
        status: String(issue.fields?.status?.name ?? ""),
        statusCategory: category === "done" ? "done" : category === "indeterminate" ? "indeterminate" : "new",
        parentKey: String(issue.fields?.parent?.key ?? epicKey),
        labels: Array.isArray(issue.fields?.labels) ? issue.fields.labels.map(String) : [],
        created: String(issue.fields?.created ?? ""),
        ...(isoOrUndefined(started?.at) ? { startedAt: isoOrUndefined(started?.at)! } : {}),
        // A done issue may have no resolution date and no move to a "done"-named status (Released, Won't do...): fall back to its last move, then its last update.
        ...(category === "done" && doneAtOf() ? { doneAt: doneAtOf()! } : {}),
        blockedBy: links.filter((link) => link.type?.name === "Blocks" && link.inwardIssue?.key).map((link) => String(link.inwardIssue.key)),
      };
    };
    const children = (await search(`parent = ${epicKey} ORDER BY created ASC`)).map(toIssue);
    const subtasks = children.length > 0 ? (await search(`parent in (${children.map((child) => child.key).join(", ")}) ORDER BY created ASC`)).map(toIssue) : [];
    return [...children, ...subtasks];
  }

  /** Puts one block at the top of the description, or replaces the one whose text has the marker. The rest of the description is the same document, node for node. */
  async function upsertDescriptionBlock(key: string, markdown: string, marker: string) {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)) throw new Error(`"${key}" is not an issue key.`);
    const issue = await jira(`/rest/api/3/issue/${key}?fields=description`);
    const { doc, changed } = placeBlock(issue.fields?.description, (markdownToAdf(markdown) as { content: unknown[] }).content, marker);
    if (!changed) return false;
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ fields: { description: doc } }) });
    return true;
  }

  /** Rewrites the text under the agent's block at the top of a description and keeps the block as it is. */
  async function replaceDescriptionBelowBlock(key: string, markdown: string, marker: string) {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)) throw new Error(`"${key}" is not an issue key.`);
    const issue = await jira(`/rest/api/3/issue/${key}?fields=description`);
    const body = markdown.length > 30000 ? `${markdown.slice(0, 30000)}\n\n[truncated]` : markdown;
    const doc = replaceBelowBlock(issue.fields?.description, (markdownToAdf(body) as { content: unknown[] }).content, marker);
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ fields: { description: doc } }) });
  }

  /** When each issue was created, from one search. */
  async function createdDates(keys: string[]) {
    const clean = keys.filter((key) => /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key)).slice(0, 100);
    if (clean.length === 0) return {};
    const result = await jira(`/rest/api/3/search/jql`, { method: "POST", body: JSON.stringify({ jql: `key in (${clean.join(", ")})`, fields: ["created"], maxResults: 100 }) });
    return Object.fromEntries((result.issues ?? []).map((issue: any) => [String(issue.key), isoOrUndefined(issue.fields?.created) ?? new Date().toISOString()]));
  }

  /** The epics that have work in progress under them: one search for the issues in progress that have a parent, keeping the parents that are epics. */
  async function epicsWithActiveWork(projectKeys: string[]) {
    const projects = projectKeys.map(projectKeyOf).join(", ");
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({ jql: `project in (${projects}) AND issuetype in standardIssueTypes() AND statusCategory = "In Progress" AND parent is not EMPTY ORDER BY updated DESC`, fields: ["parent"], maxResults: 100 }),
    });
    const keys = (result.issues ?? [])
      .filter((issue: any) => /^epic$/i.test(String(issue.fields?.parent?.fields?.issuetype?.name ?? "")))
      .map((issue: any) => String(issue.fields.parent.key));
    return [...new Set<string>(keys)];
  }

  /** Creates a comment written in markdown, or edits the one with this id (a deleted comment is made again). */
  async function upsertRichComment(key: string, markdown: string, commentId?: string) {
    const body = markdownToAdf(markdown.length > 30000 ? `${markdown.slice(0, 30000)}\n\n[truncated]` : markdown);
    if (commentId) {
      try {
        await jira(`/rest/api/3/issue/${key}/comment/${encodeURIComponent(commentId)}`, { method: "PUT", body: JSON.stringify({ body }) });
        return commentId;
      } catch (error) {
        if (!/Jira 404/.test(error instanceof Error ? error.message : "")) throw error;
      }
    }
    const created = await jira(`/rest/api/3/issue/${key}/comment`, { method: "POST", body: JSON.stringify({ body }) });
    return String(created.id);
  }

  /** The newest comment on an issue whose text contains the marker. */
  async function findComment(key: string, marker: string) {
    const result = await jira(`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=100`);
    const found = (result.comments ?? []).find((comment: any) => adfToText(comment.body).includes(marker));
    return found ? String(found.id) : undefined;
  }

  /** Everything under an epic: its stories, bugs and tests, and their sub-tasks, so a pilot epic can be reviewed (or removed) as a whole. */
  async function listChildren(epicKey: string) {
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(epicKey)) throw new Error(`"${epicKey}" is not an issue key.`);
    const search = async (jql: string) => {
      const result = await jira(`/rest/api/3/search/jql`, { method: "POST", body: JSON.stringify({ jql, fields: ["summary", "status", "issuetype", "parent", "labels"], maxResults: 100 }) });
      return (result.issues ?? []).map((issue: any) => ({
        key: String(issue.key),
        summary: String(issue.fields?.summary ?? ""),
        status: String(issue.fields?.status?.name ?? ""),
        type: String(issue.fields?.issuetype?.name ?? ""),
        parentKey: String(issue.fields?.parent?.key ?? epicKey),
        labels: Array.isArray(issue.fields?.labels) ? issue.fields.labels.map(String) : [],
      }));
    };
    const children = await search(`parent = ${epicKey} ORDER BY created ASC`);
    // Sub-tasks sit under the stories, not the epic, so they are asked for by their parents.
    const subtasks = children.length > 0 ? await search(`parent in (${children.map((child: { key: string }) => child.key).join(", ")}) ORDER BY created ASC`) : [];
    return [...children, ...subtasks];
  }

  async function storyTypeFor(projectId: string, projectKey: string, preferredName: string[]) {
    const cacheKey = `${projectId}:${preferredName.join("|").toLowerCase()}`;
    const cached = storyTypeCache.get(cacheKey);
    if (cached) return cached;
    const chosen = selectStoryType(await projectIssueTypes(projectId, projectKey), preferredName);
    storyTypeCache.set(cacheKey, chosen);
    return chosen;
  }

  async function createSubtask(parentKey: string, summary: string, description: string, issueType: string | string[]) {
    const parent = await jira(`/rest/api/3/issue/${parentKey}?fields=project`);
    const projectKey = parent.fields.project.key as string;
    const projectId = (parent.fields.project.id as string) || projectKey;
    const preferred = (Array.isArray(issueType) ? issueType : [issueType]).map((name) => name.trim()).filter(Boolean);
    const chosen = await subtaskTypeFor(projectId, projectKey, preferred);
    const requested = preferred[0] ?? "Sub-task";
    if (chosen.name.toLowerCase() !== requested.toLowerCase()) {
      console.log(`Jira project ${projectKey} has no issue type "${requested}". Using "${chosen.name}".`);
    }
    const dates = await requiredDatesForCreate(projectId, chosen.id);
    const created = await jira(`/rest/api/3/issue`, {
      method: "POST",
      body: JSON.stringify({
        fields: {
          project: { key: projectKey },
          parent: { key: parentKey },
          summary,
          // Markdown, turned into Jira's document format, so headings, bold and lists are shown and not their symbols.
          description: markdownToAdf(description),
          issuetype: { id: chosen.id },
          ...dates,
        },
      }),
    });
    await assignToMe(created.key as string);
    return { key: created.key as string };
  }

  async function updateDescription(key: string, text: string) {
    const body = text.length > 30000 ? `${text.slice(0, 30000)}\n\n[truncated]` : text;
    await jira(`/rest/api/3/issue/${key}`, {
      method: "PUT",
      body: JSON.stringify({ fields: { description: markdownToAdf(body) } }),
    });
  }

  /** Replaces the title and the description in one call. The description is markdown, turned into Jira's document format. */
  async function rewriteIssue(key: string, text: { summary: string; markdown: string }) {
    const summary = text.summary.replace(/\s+/g, " ").trim().slice(0, 250);
    if (!summary) throw new Error("A title cannot be empty.");
    const body = text.markdown.length > 30000 ? `${text.markdown.slice(0, 30000)}\n\n[truncated]` : text.markdown;
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ fields: { summary, description: markdownToAdf(body) } }) });
  }

  function labelOf(label: string) {
    if (!/^[A-Za-z0-9_.-]+$/.test(label)) throw new Error(`Label "${label}" has a character Jira labels cannot have.`);
    return label;
  }

  async function removeLabel(key: string, label: string) {
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ update: { labels: [{ remove: labelOf(label) }] } }) });
  }

  async function findByComment(projectKeys: string[], phrase: string, limit = 25, options: { anyType?: boolean; includeDone?: boolean; days?: number } = {}) {
    if (projectKeys.length === 0) return [];
    if (!/^[A-Za-z0-9 ]{3,60}$/.test(phrase)) throw new Error(`The phrase "${phrase}" has a character that is not allowed in a JQL search.`);
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({
        jql: `project in (${projectKeys.map(projectKeyOf).join(", ")}) ${options.anyType ? "" : "AND issuetype = Epic "}${options.includeDone ? "" : "AND statusCategory != Done "}AND comment ~ "\\"${phrase}\\"" AND updated >= -${Math.max(1, Math.min(30, Math.floor(options.days ?? 7)))}d ORDER BY updated DESC`,
        fields: ["status"],
        maxResults: limit,
      }),
    });
    return (result.issues ?? []).map((issue: any) => ({ key: String(issue.key), status: String(issue.fields?.status?.name ?? "") }));
  }

  async function addLabel(key: string, label: string) {
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ update: { labels: [{ add: labelOf(label) }] } }) });
  }

  async function findByLabel(projectKeys: string[], label: string, limit = 25) {
    if (projectKeys.length === 0) return [];
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({
        jql: `project in (${projectKeys.map(projectKeyOf).join(", ")}) AND labels = "${labelOf(label)}" AND statusCategory != Done ORDER BY created ASC`,
        fields: ["status"],
        maxResults: limit,
      }),
    });
    return (result.issues ?? []).map((issue: any) => ({ key: String(issue.key), status: String(issue.fields?.status?.name ?? "") }));
  }

  async function addComment(key: string, text: string) {
    const body = text.length > 12000 ? `${text.slice(0, 12000)}\n\n[truncated]` : text;
    await jira(`/rest/api/3/issue/${key}/comment`, {
      method: "POST",
      body: JSON.stringify({ body: paragraph(body) }),
    });
  }

  async function addRichComment(key: string, markdown: string) {
    const body = markdown.length > 30000 ? `${markdown.slice(0, 30000)}\n\n[truncated: the full report is attached]` : markdown;
    await jira(`/rest/api/3/issue/${key}/comment`, { method: "POST", body: JSON.stringify({ body: markdownToAdf(body) }) });
  }

  async function addAttachment(key: string, name: string, data: Buffer, mimeType = "text/markdown") {
    if (!pinnedRoute) await jira("/rest/api/3/myself");
    const route = pinnedRoute ?? "gateway";
    const base = siteBase();
    const url = jiraResourceUrl(base, `/rest/api/3/issue/${key}/attachments`, route, route === "gateway" ? await cloudId(base) : undefined);
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(data)], { type: mimeType }), name);
    const response = await fetch(url, { method: "POST", headers: { Authorization: authHeader(), "X-Atlassian-Token": "no-check" }, body: form });
    if (!response.ok) throw new Error(`Jira ${response.status} while attaching ${name} to ${key}`);
  }

  async function addWorklog(key: string, seconds: number, text: string) {
    await jira(`/rest/api/3/issue/${key}/worklog`, {
      method: "POST",
      body: JSON.stringify({ timeSpentSeconds: Math.max(60, Math.round(seconds)), comment: paragraph(text) }),
    });
  }

  async function downloadAttachment(id: string): Promise<Buffer> {
    if (!pinnedRoute) await jira("/rest/api/3/myself");
    const route = pinnedRoute ?? "gateway";
    const base = siteBase();
    const url = jiraResourceUrl(base, `/rest/api/3/attachment/content/${encodeURIComponent(id)}`, route, route === "gateway" ? await cloudId(base) : undefined);
    const response = await fetch(url, { headers: { Authorization: authHeader(), Accept: "*/*" }, redirect: "follow" });
    if (!response.ok) throw new Error(`Jira ${response.status} while downloading attachment ${id}`);
    return Buffer.from(await response.arrayBuffer());
  }

  async function subtaskTypeFor(projectId: string, projectKey: string, preferredName: string[]) {
    const cacheKey = `${projectId}:${preferredName.join("|").toLowerCase()}`;
    const cached = subtaskTypeCache.get(cacheKey);
    if (cached) return cached;
    const chosen = selectSubtaskType(await projectIssueTypes(projectId, projectKey), preferredName);
    subtaskTypeCache.set(cacheKey, chosen);
    return chosen;
  }

  async function projectIssueTypes(projectId: string, projectKey: string) {
    const collected: IssueTypeRecord[] = [];
    let startAt = 0;
    for (;;) {
      const payload = await createMeta(projectId, projectKey, `/issuetypes?maxResults=50&startAt=${startAt}`);
      const page = issueTypesFromCreateMeta(payload);
      collected.push(...page);
      const total = typeof payload?.total === "number" ? payload.total : collected.length;
      startAt += page.length;
      if (page.length === 0 || startAt >= total) break;
    }
    return collected;
  }

  async function requiredDatesForCreate(projectId: string, issueTypeId: string) {
    try {
      const payload = await jira(
        `/rest/api/3/issue/createmeta/${encodeURIComponent(projectId)}/issuetypes/${encodeURIComponent(issueTypeId)}`
      );
      const fields = Array.isArray(payload?.fields) ? payload.fields : [];
      return createFieldValues(fields, localIsoDate());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.warn(`Jira create fields were not readable. ${message}`);
      return {};
    }
  }

  async function createMeta(projectId: string, projectKey: string, suffix: string) {
    try {
      return await jira(`/rest/api/3/issue/createmeta/${encodeURIComponent(projectId)}${suffix}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!message.startsWith("Jira 404")) throw error;
      return jira(`/rest/api/3/issue/createmeta/${encodeURIComponent(projectKey)}${suffix}`);
    }
  }

  async function getStatus(key: string) {
    const issue = await jira(`/rest/api/3/issue/${key}?fields=status`);
    return String(issue.fields?.status?.name ?? "");
  }

  async function findByStatus(projectKeys: string[], statusName: string, limit = 25) {
    if (projectKeys.length === 0) return [];
    // Values go into a JQL string, so anything that could end the string is refused rather than escaped.
    if (/["\\\n]/.test(statusName)) throw new Error(`Status "${statusName}" has a character that is not allowed in a JQL search.`);
    for (const project of projectKeys) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(project)) throw new Error(`Project key "${project}" is not valid in a JQL search.`);
    }
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({
        jql: `project in (${projectKeys.join(", ")}) AND status = "${statusName}" ORDER BY created ASC`,
        fields: ["status"],
        maxResults: limit,
      }),
    });
    return (result.issues ?? []).map((issue: any) => ({ key: String(issue.key), status: String(issue.fields?.status?.name ?? statusName) }));
  }

  let fieldList: Array<{ id: string; name: string; schema?: { type?: string; items?: string; custom?: string } }> | undefined;

  async function setFields(key: string, values: Record<string, string | number | string[]>) {
    fieldList ??= (await jira(`/rest/api/3/field`)) as typeof fieldList;
    const fields: Record<string, unknown> = {};
    const skipped: string[] = [];
    for (const [name, value] of Object.entries(values)) {
      const wanted = name.trim().toLowerCase();
      // The original estimate is not a field of its own: it is part of the time tracking.
      if (wanted === "original estimate") {
        fields.timetracking = { originalEstimate: String(value) };
        continue;
      }
      const field = fieldList!.find((item) => item.name.toLowerCase() === wanted);
      if (!field) {
        skipped.push(name);
        continue;
      }
      const type = field.schema?.type;
      const items = field.schema?.items;
      const list = Array.isArray(value) ? value.map(String) : [String(value)];
      // A version or component is named, never created here. A date takes the tracker's ISO form. A multi-line text field takes a document,
      // a select takes the option's name, and a number takes a number.
      if (type === "array" && items === "version") fields[field.id] = list.map((item) => ({ name: item }));
      else if (type === "array" && items === "component") fields[field.id] = list.map((item) => ({ name: item }));
      else if (type === "array" && items === "string") fields[field.id] = list;
      else if (type === "array" && items === "option") fields[field.id] = list.map((item) => ({ value: item }));
      else if (type === "datetime") fields[field.id] = String(value).replace(/Z$/, "+0000");
      else if (type === "date") fields[field.id] = String(value).slice(0, 10);
      else fields[field.id] = type === "number" ? Number(value) : type === "option" ? { value: String(value) } : /textarea/.test(field.schema?.custom ?? "") ? paragraph(String(value).slice(0, 30000)) : String(value);
    }
    if (Object.keys(fields).length > 0) await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ fields }) });
    return { skipped };
  }

  /** The values a select, version or component field accepts on this issue, by name, so a choice can be made from what exists. */
  async function fieldOptions(key: string, name: string): Promise<string[]> {
    const meta = await jira(`/rest/api/3/issue/${key}/editmeta`);
    const found = Object.values((meta.fields ?? {}) as Record<string, { name?: string; allowedValues?: Array<{ value?: string; name?: string }> }>).find((item) => String(item.name ?? "").toLowerCase() === name.trim().toLowerCase());
    return (found?.allowedValues ?? []).map((item) => String(item.value ?? item.name ?? "")).filter(Boolean);
  }

  async function linkIssues(linkType: string, inwardKey: string, outwardKey: string) {
    await jira(`/rest/api/3/issueLink`, {
      method: "POST",
      body: JSON.stringify({ type: { name: linkType }, inwardIssue: { key: inwardKey }, outwardIssue: { key: outwardKey } }),
    });
  }

  async function upsertProgress(key: string, view: LiveView, commentId?: string) {
    const body = progressDoc(view);
    if (commentId) {
      try {
        await jira(`/rest/api/3/issue/${key}/comment/${encodeURIComponent(commentId)}`, { method: "PUT", body: JSON.stringify({ body }) });
        return commentId;
      } catch (error) {
        // A deleted comment is made again. Any other failure is the caller's to log.
        if (!/Jira 404/.test(error instanceof Error ? error.message : "")) throw error;
      }
    }
    const created = await jira(`/rest/api/3/issue/${key}/comment`, { method: "POST", body: JSON.stringify({ body }) });
    return String(created.id);
  }

  async function searchIssues(projectKeys: string[], text: string, limit = 15) {
    if (projectKeys.length === 0) return [];
    for (const project of projectKeys) projectKeyOf(project);
    const typed = text.trim();
    // Only letters and digits reach the JQL string, so nothing typed can change the query.
    let match = "";
    if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(typed)) match = ` AND key = ${typed.toUpperCase()}`;
    else if (/^\d{2,}$/.test(typed)) match = ` AND key in (${projectKeys.map((project) => `${project}-${typed}`).join(", ")})`;
    else {
      const words = [...new Set(typed.toLowerCase().match(/[a-z0-9]{2,}/g) ?? [])].slice(0, 6);
      if (words.length > 0) match = ` AND summary ~ "${words.join(" ")}"`;
      else if (typed) return [];
    }
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({
        jql: `project in (${projectKeys.join(", ")}) AND issuetype in standardIssueTypes() AND issuetype != Epic${match} ORDER BY updated DESC`,
        fields: ["summary", "status", "issuetype"],
        maxResults: Math.max(1, Math.min(limit, 50)),
      }),
    });
    return (result.issues ?? []).map((issue: any) => ({ key: String(issue.key), summary: String(issue.fields?.summary ?? ""), status: String(issue.fields?.status?.name ?? ""), issueType: String(issue.fields?.issuetype?.name ?? "") }));
  }

  async function findSimilar(projectKeys: string[], summary: string, excludeKey: string, limit = 5) {
    for (const project of projectKeys) {
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(project)) throw new Error(`Project key "${project}" is not valid in a JQL search.`);
    }
    if (!/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(excludeKey)) throw new Error(`Issue key "${excludeKey}" is not valid in a JQL search.`);
    // Only letters and digits reach the JQL string, so nothing in a summary can change the query.
    const words = [...new Set(summary.toLowerCase().match(/[a-z0-9]{4,}/g) ?? [])].slice(0, 6);
    if (projectKeys.length === 0 || words.length === 0) return [];
    const result = await jira(`/rest/api/3/search/jql`, {
      method: "POST",
      body: JSON.stringify({
        jql: `project in (${projectKeys.join(", ")}) AND key != ${excludeKey} AND summary ~ "${words.join(" ")}" ORDER BY updated DESC`,
        fields: ["summary", "status"],
        maxResults: limit,
      }),
    });
    return (result.issues ?? []).map((issue: any) => ({ key: String(issue.key), summary: String(issue.fields?.summary ?? ""), status: String(issue.fields?.status?.name ?? "") }));
  }

  async function transitionTo(key: string, statusName: string) {
    const transitions = await jira(`/rest/api/3/issue/${key}/transitions?expand=transitions.fields`);
    const match = (transitions.transitions ?? []).find(
      (transition: { name?: string; to?: { name?: string }; fields?: Record<string, TransitionField> }) =>
        transition.name?.toLowerCase() === statusName.toLowerCase() ||
        transition.to?.name?.toLowerCase() === statusName.toLowerCase()
    );
    if (!match) {
      console.warn(`Jira ${key} has no transition to "${statusName}". Continuing without a status change.`);
      return;
    }

    const screenFields = (match.fields ?? {}) as Record<string, TransitionField>;
    const fieldIds = Object.keys(screenFields);
    let current: Record<string, unknown> = {};
    if (fieldIds.length > 0) {
      const issue = await jira(`/rest/api/3/issue/${key}?fields=${encodeURIComponent(fieldIds.join(","))}`);
      current = issue.fields ?? {};
    }

    const resolved = valuesForRequiredDates(screenFields, current, localIsoDate());
    const missing = Object.fromEntries(
      Object.entries(resolved).filter(([id]) => {
        const existing = current[id];
        return typeof existing !== "string" || existing.length === 0;
      })
    );
    if (Object.keys(missing).length > 0) {
      const detail = Object.entries(missing)
        .map(([id, value]) => `${screenFields[id]?.name ?? id}=${value}`)
        .join(", ");
      console.log(`Jira ${key}: setting ${detail} so the transition to "${statusName}" can proceed.`);
      await setIssueFields(key, missing);
    }

    const screenValues = Object.fromEntries(Object.entries(resolved).filter(([id]) => id in screenFields));
    const post = () =>
      jira(`/rest/api/3/issue/${key}/transitions`, {
        method: "POST",
        body: JSON.stringify({
          transition: { id: match.id },
          ...(Object.keys(screenValues).length > 0 ? { fields: screenValues } : {}),
        }),
      });
    try {
      await post();
    } catch (error) {
      // Some workflows reject the move with "Field is Mandatory" even when that field is not on the transition screen.
      const names = mandatoryFieldNames(error instanceof Error ? error.message : String(error));
      const detail = names.length > 0 ? await fillMandatoryFields(key, names) : "";
      if (!detail) throw error;
      console.log(`Jira ${key}: setting ${detail} so the transition to "${statusName}" can proceed.`);
      await post();
    }
  }

  /** Writes the empty fields a workflow validator named, copying a parent's text or number when it has one. */
  async function fillMandatoryFields(key: string, names: string[]) {
    fieldList ??= (await jira(`/rest/api/3/field`)) as typeof fieldList;
    const catalog = fieldList ?? [];
    const ids = [...new Set(names.map((name) => findMandatoryField(catalog, name)?.id).filter((id): id is string => Boolean(id)))];
    if (ids.length === 0) return "";
    const issue = await jira(`/rest/api/3/issue/${key}?fields=${encodeURIComponent(["parent", ...ids].join(","))}`);
    const current = (issue.fields ?? {}) as Record<string, unknown>;
    const parentKey = typeof (current.parent as { key?: unknown } | undefined)?.key === "string" ? String((current.parent as { key: string }).key) : "";
    let parent: Record<string, unknown> = {};
    if (parentKey) {
      const parentIssue = await jira(`/rest/api/3/issue/${parentKey}?fields=${encodeURIComponent(ids.join(","))}`);
      parent = (parentIssue.fields ?? {}) as Record<string, unknown>;
    }
    const values = valuesForMandatoryFields(catalog, names, current, parent, localIsoDate());
    if (Object.keys(values).length === 0) return "";
    await jira(`/rest/api/3/issue/${key}`, { method: "PUT", body: JSON.stringify({ fields: values }) });
    return Object.entries(values)
      .map(([id, value]) => `${catalog.find((field) => field.id === id)?.name ?? id}=${value}`)
      .join(", ");
  }

  async function setIssueFields(key: string, fields: Record<string, string>) {
    try {
      await jira(`/rest/api/3/issue/${key}`, {
        method: "PUT",
        body: JSON.stringify({ fields }),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/not on the appropriate screen|cannot be set/i.test(message)) throw error;
    }
  }

  /** Sub-tasks and bugs closed by the signed-in person in the range, and those they logged time on. */
  async function loadTimesheet(input: { projectKeys: string[]; from: string; until: string }): Promise<TimesheetLoad> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.from) || !/^\d{4}-\d{2}-\d{2}$/.test(input.until)) throw new Error("Timesheet dates must be YYYY-MM-DD.");
    const projects = input.projectKeys.map(projectKeyOf);
    if (projects.length === 0) throw new Error("This application has no tracker project.");
    const me = await jira("/rest/api/3/myself");
    const accountId = String(me.accountId ?? "");
    const displayName = String(me.displayName ?? me.emailAddress ?? "").trim();
    if (!accountId) throw new Error("Jira did not return the signed-in account.");
    const through = dayBefore(input.until);
    const scope = `project in (${projects.join(", ")}) AND (parent is not EMPTY OR issuetype = Bug)`;
    const queries = [
      `${scope} AND assignee = currentUser() AND resolutiondate >= "${input.from}" AND resolutiondate < "${input.until}" ORDER BY key ASC`,
      `${scope} AND worklogAuthor = currentUser() AND worklogDate >= "${input.from}" AND worklogDate <= "${through}" ORDER BY key ASC`,
    ];
    const found = new Map<string, any>();
    let truncated = false;
    for (const jql of queries) {
      let token: string | undefined;
      do {
        const result = await jira("/rest/api/3/search/jql", {
          method: "POST",
          body: JSON.stringify({ jql, fields: ["summary", "issuetype", "parent", "assignee", "resolutiondate"], maxResults: 100, ...(token ? { nextPageToken: token } : {}) }),
        });
        for (const issue of result.issues ?? []) found.set(String(issue.key), issue);
        token = result.nextPageToken || undefined;
        if (found.size >= 400) {
          truncated = true;
          token = undefined;
        }
      } while (token);
    }
    const issues: TimesheetIssueRecord[] = [];
    for (const issue of found.values()) {
      const record = timesheetIssue(issue);
      record.worklogs = await timesheetWorklogs(String(issue.key));
      issues.push(record);
      if (issues.length >= 400) {
        truncated = true;
        break;
      }
    }
    return { accountId, displayName, issues, truncated };
  }

  async function timesheetWorklogs(key: string) {
    const worklogs: TimesheetIssueRecord["worklogs"] = [];
    let startAt = 0;
    for (;;) {
      const result = await jira(`/rest/api/3/issue/${encodeURIComponent(key)}/worklog?startAt=${startAt}&maxResults=100`);
      const batch = (result.worklogs ?? []) as any[];
      for (const entry of batch) {
        const started = String(entry.started ?? "");
        const seconds = Number(entry.timeSpentSeconds ?? 0);
        const author = String(entry.author?.accountId ?? "");
        if (author && started && seconds > 0) worklogs.push({ accountId: author, started, seconds });
      }
      startAt += batch.length;
      const total = Number(result.total ?? startAt);
      if (batch.length === 0 || startAt >= total || startAt >= 500) break;
    }
    return worklogs;
  }

  return {
    type: "jira",
    label: "Jira",
    requiredEnv: ["JIRA_EMAIL", "JIRA_API_TOKEN", ...(settings.baseUrl ? [] : ["JIRA_BASE_URL"])],
    browseUrl: (key) => `${siteBase()}/browse/${key}`,
    getStory,
    createIssue,
    assignToMe,
    findEpics,
    listChildren,
    setParent,
    createSubtask,
    listRoadmap,
    epicsWithActiveWork,
    upsertDescriptionBlock,
    replaceDescriptionBelowBlock,
    createdDates,
    upsertRichComment,
    currentUser,
    findComment,
    updateDescription,
    rewriteIssue,
    removeLabel,
    addLabel,
    findByLabel,
    findByComment,
    addComment,
    transitionTo,
    addWorklog,
    addRichComment,
    addAttachment,
    downloadAttachment,
    getStatus,
    findByStatus,
    findSimilar,
    searchIssues,
    upsertProgress,
    setFields,
    fieldOptions,
    linkIssues,
    loadTimesheet,
  };
}

function timesheetIssue(issue: any): TimesheetIssueRecord {
  const fields = issue.fields ?? {};
  const type = String(fields.issuetype?.name ?? "");
  const subtask = fields.issuetype?.subtask === true || fields.issuetype?.hierarchyLevel === -1;
  return {
    key: String(issue.key),
    summary: String(fields.summary ?? ""),
    type,
    bug: /bug/i.test(type),
    child: Boolean(fields.parent?.key) || subtask,
    assigneeAccountId: String(fields.assignee?.accountId ?? ""),
    ...(typeof fields.resolutiondate === "string" ? { resolvedAt: fields.resolutiondate } : {}),
    worklogs: [],
  };
}

function dayBefore(iso: string) {
  const [year, month, day] = iso.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day) - 86400000).toISOString().slice(0, 10);
}

/** An ISO timestamp for a date the tracker gave, or undefined when it gave none or one that is not a date. */
function isoOrUndefined(value: unknown): string | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  const time = new Date(String(value)).getTime();
  return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}

/** The text of a custom field: single-line text, a select or radio option, a rich text field, or the first of a list. */
export function customFieldText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number") return String(value);
  if (Array.isArray(value)) return customFieldText(value[0]);
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.type === "doc") return adfToText(value).trim();
    if (typeof record.value === "string") return record.value.trim();
    if (typeof record.name === "string") return record.name.trim();
  }
  return "";
}

export function jiraResourceUrl(siteBase: string, path: string, route: JiraRoute, cloudId?: string) {
  const base = siteBase.replace(/\/$/, "");
  if (route === "site") return `${base}${path}`;
  if (!cloudId) throw new Error("Jira cloud id is required for a scoped API token");
  return `https://api.atlassian.com/ex/jira/${cloudId}${path}`;
}

function isIssueKeyRequest(path: string) {
  return /\/issue\/[A-Z][A-Z0-9]+-\d+(?:$|[/?])/.test(path);
}

function authShapedFailure(path: string, status: number) {
  return status === 401 || status === 403 || (status === 404 && isIssueKeyRequest(path));
}

type TransitionField = {
  required?: boolean;
  name?: string;
  schema?: { type?: string };
};

export function localIsoDate(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

type IssueTypeRecord = {
  id?: string;
  name?: string;
  untranslatedName?: string;
  subtask?: boolean;
  hierarchyLevel?: number;
};

/** The parent key when this issue is a sub-task. Jira refuses a sub-task created under another sub-task. */
export function parentOfSubtask(fields: { issuetype?: { subtask?: boolean; hierarchyLevel?: number }; parent?: { key?: string } } | undefined) {
  const type = fields?.issuetype;
  const subtask = type?.subtask === true || type?.hierarchyLevel === -1;
  const key = String(fields?.parent?.key ?? "").trim();
  return subtask && key ? key : undefined;
}

function typeLabels(type: IssueTypeRecord) {
  return [type.name, type.untranslatedName].filter((label): label is string => Boolean(label));
}

export function issueTypesFromCreateMeta(payload: any): IssueTypeRecord[] {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.issueTypes)) return payload.issueTypes;
  if (Array.isArray(payload?.values)) return payload.values;
  return [];
}

function normalizedIssueTypeName(value: string) {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function matchesTypeName(type: IssueTypeRecord, name: string) {
  return typeLabels(type).some((label) => normalizedIssueTypeName(label) === normalizedIssueTypeName(name));
}

/** Picks a standard issue type for a published story. Subtasks and epics are not used. */
export function selectStoryType(issueTypes: IssueTypeRecord[], preferredName: string | string[]) {
  const preferredNames = (Array.isArray(preferredName) ? preferredName : [preferredName]).map((name) => name.trim()).filter(Boolean);
  const named = issueTypes.filter((type) => type.id && typeLabels(type).length > 0);
  const standard = named.filter((type) => type.subtask !== true && type.hierarchyLevel !== -1 && type.hierarchyLevel !== 1);
  const pool = standard.length > 0 ? standard : named.filter((type) => type.subtask !== true);
  for (const name of preferredNames) {
    const chosen = pool.find((type) => matchesTypeName(type, name));
    if (chosen?.id) return { id: chosen.id, name: typeLabels(chosen)[0] };
  }
  const available = pool.map((type) => typeLabels(type).join(" / ")).join(", ") || "(none)";
  throw new Error(
    `Jira has no issue type matching "${preferredNames[0] ?? "Story"}". Available types: ${available}. Set story_issue_type in config/workflow.yaml to one of those names.`
  );
}

/** Picks the epic issue type: the project's type at the epic level of the hierarchy, or one named Epic. */
export function selectEpicType(issueTypes: IssueTypeRecord[], preferredName: string | string[] = "Epic") {
  const preferredNames = (Array.isArray(preferredName) ? preferredName : [preferredName]).map((name) => name.trim()).filter(Boolean);
  const named = issueTypes.filter((type) => type.id && typeLabels(type).length > 0 && type.subtask !== true);
  const epics = named.filter((type) => type.hierarchyLevel === 1 || matchesTypeName(type, "Epic"));
  for (const name of preferredNames) {
    const chosen = epics.find((type) => matchesTypeName(type, name));
    if (chosen?.id) return { id: chosen.id, name: typeLabels(chosen)[0] };
  }
  if (epics[0]?.id) return { id: epics[0].id, name: typeLabels(epics[0])[0] };
  throw new Error(`Jira has no epic issue type in this project. Available types: ${named.map((type) => typeLabels(type).join(" / ")).join(", ") || "(none)"}.`);
}

export function selectSubtaskType(issueTypes: IssueTypeRecord[], preferredName: string | string[]) {
  const preferredNames = (Array.isArray(preferredName) ? preferredName : [preferredName]).map((name) => name.trim()).filter(Boolean);
  const named = issueTypes.filter((type) => type.id && typeLabels(type).length > 0);
  const flagged = named.filter((type) => type.subtask === true || type.hierarchyLevel === -1);
  const pool = flagged.length > 0 ? flagged : named;
  for (const name of preferredNames) {
    const chosen = pool.find((type) => matchesTypeName(type, name)) ?? named.find((type) => matchesTypeName(type, name));
    if (chosen?.id) return { id: chosen.id, name: typeLabels(chosen)[0] };
  }
  const available = pool.map((type) => typeLabels(type).join(" / ")).join(", ") || "(none)";
  throw new Error(
    `Jira has no subtask issue type matching "${preferredNames[0] ?? "Sub-task"}". Available child types: ${available}. Set subtask_issue_type in config/workflow.yaml, or JIRA_SUBTASK_ISSUE_TYPE, to one of those names.`
  );
}

const skippedCreateFields = new Set(["project", "parent", "summary", "issuetype", "description", "reporter", "assignee"]);

type CreateField = {
  fieldId?: string;
  key?: string;
  required?: boolean;
  name?: string;
  schema?: { type?: string };
  hasDefaultValue?: boolean;
};

/** Values for required date fields on the create screen, which some projects add to every issue type. */
export function createFieldValues(fields: CreateField[], today: string) {
  const map: Record<string, TransitionField> = {};
  for (const field of fields) {
    const id = field.fieldId || field.key;
    if (!id || skippedCreateFields.has(id) || field.hasDefaultValue) continue;
    map[id] = { required: field.required, name: field.name, schema: field.schema };
  }
  return valuesForRequiredDates(map, {}, today);
}

export type MandatoryField = { id: string; name: string; schema?: { type?: string } };

/** Field names from a Jira workflow validator that answers `{"errorMessages":["Actual Start Date is Mandatory"]}`. */
export function mandatoryFieldNames(errorText: string) {
  const start = errorText.indexOf("{");
  let messages: string[] = [];
  if (start >= 0) {
    try {
      const body = JSON.parse(errorText.slice(start)) as { errorMessages?: unknown };
      if (Array.isArray(body.errorMessages)) messages = body.errorMessages.map(String);
    } catch {
      messages = [];
    }
  }
  const names: string[] = [];
  for (const message of messages) {
    const name = /^(.*?) is mandatory\.?$/i.exec(message.trim())?.[1]?.trim();
    if (name) names.push(name);
  }
  return names;
}

/** "Estimation Field" is the validator's words for the field named "Estimation". */
export function findMandatoryField(catalog: MandatoryField[], name: string) {
  const wanted = name.trim().toLowerCase();
  const exact = catalog.find((field) => field.name.toLowerCase() === wanted);
  if (exact) return exact;
  const shortened = wanted.replace(/\s+field$/, "").trim();
  if (!shortened || shortened === wanted) return undefined;
  return catalog.find((field) => field.name.toLowerCase() === shortened);
}

function filledField(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number") return Number.isFinite(value);
  if (value && typeof value === "object") {
    const record = value as { value?: unknown; name?: unknown };
    return filledField(record.value) || filledField(record.name);
  }
  return false;
}

/**
 * Values for fields a transition refused to leave empty. A date is today. A number or text is copied from the parent
 * when the parent has one, and otherwise a number is 1 and text is NA.
 */
export function valuesForMandatoryFields(
  catalog: MandatoryField[],
  names: string[],
  current: Record<string, unknown>,
  parent: Record<string, unknown>,
  today: string
) {
  const values: Record<string, string | number> = {};
  for (const name of names) {
    const field = findMandatoryField(catalog, name);
    if (!field || filledField(current[field.id])) continue;
    const type = field.schema?.type ?? "";
    const inherited = parent[field.id];
    if (type === "number") {
      const copied = typeof inherited === "number" ? inherited : typeof inherited === "string" && inherited.trim() ? Number(inherited) : undefined;
      values[field.id] = copied !== undefined && Number.isFinite(copied) ? copied : 1;
      continue;
    }
    if (type === "string") {
      values[field.id] = typeof inherited === "string" && inherited.trim() ? inherited.trim() : "NA";
      continue;
    }
    if (type === "datetime") {
      values[field.id] = `${today}T00:00:00.000+0000`;
      continue;
    }
    if (type === "date" || /date/i.test(field.name)) values[field.id] = today;
  }
  return values;
}

export function valuesForRequiredDates(
  fields: Record<string, TransitionField> | undefined,
  current: Record<string, unknown>,
  today: string
) {
  const values: Record<string, string> = {};
  for (const [id, field] of Object.entries(fields ?? {})) {
    if (!field?.required) continue;
    const type = field.schema?.type ?? "";
    const name = field.name ?? "";
    if (type !== "date" && type !== "datetime" && !/date/i.test(name)) continue;
    const existing = current[id];
    if (typeof existing === "string" && existing.length > 0) {
      values[id] = type === "datetime" ? existing : existing.slice(0, 10);
      continue;
    }
    values[id] = type === "datetime" ? `${today}T00:00:00.000+0000` : today;
  }
  return values;
}

function paragraph(text: string) {
  return {
    type: "doc",
    version: 1,
    content: text.split("\n").map((line) => ({
      type: "paragraph",
      content: line ? [{ type: "text", text: line }] : [],
    })),
  };
}
