import fs from "node:fs";
import path from "node:path";
import { interpolate } from "./env.js";
import { normalizeDelivery, RawDelivery } from "../../pipeline/delivery/settings.js";
import { normalizeIsolation, RawIsolation } from "../workspace/settings.js";
import { normalizeApplicationIntake } from "../../pipeline/intake/settings.js";
import { normalizeIntegration, RawIntegration } from "../../pipeline/integration/settings.js";
import { readApplicationPolicy } from "../policy/index.js";
import { readApplicationServices } from "../services/settings.js";
import { readApplicationCommands } from "../commands/settings.js";
import { readApplicationTimesheet } from "./timesheet.js";
import { readApplicationTraces } from "../traces/settings.js";
import { readApplicationKafka } from "../../connectors/kafka/settings.js";
import { readApplicationLogs } from "../../connectors/logs/settings.js";
import { readApplicationAws } from "../../connectors/aws/settings.js";
import { Application, ExecutionMode, Repository, ScmProviderId, ScmSettings, Story, SubtaskIssueTypes, Workflow } from "../../types.js";
import { AgentConfig, scmProviders } from "./index.js";
import { lines, readYaml } from "./util.js";
import { kindMap } from "./workflow.js";

export function loadApplications(configDir: string, env: NodeJS.ProcessEnv) {
  const applications: Application[] = [];
  const dir = path.join(configDir, "applications");
  if (fs.existsSync(dir)) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      const file = path.join(dir, entry.name, "application.yaml");
      if (!fs.existsSync(file)) continue;
      const raw = interpolate(readApplicationYaml(path.join(dir, entry.name)), env) as unknown as RawApplication;
      applications.push(normalizeApplication({ ...raw, id: raw.id || entry.name }, path.join(dir, entry.name), env));
    }
  }
  // Earlier layout: one config/applications.yaml with an applications list.
  const legacy = path.join(configDir, "applications.yaml");
  if (fs.existsSync(legacy)) {
    const list = (interpolate(readYaml(legacy, {}), env) as { applications?: RawApplication[] }).applications ?? [];
    for (const raw of list) applications.push(normalizeApplication(raw, configDir, env));
  }
  const seen = new Set<string>();
  for (const app of applications) {
    if (seen.has(app.id)) throw new Error(`Application id "${app.id}" is configured twice.`);
    seen.add(app.id);
  }
  return applications;
}

/** Sections an application may keep in a file of their own beside application.yaml, to keep each file short. */
export const applicationPartFiles = ["testing.yaml", "delivery.yaml"];

/** application.yaml with the sections from its part files merged in. A section may be in one place only. */
export function readApplicationYaml(dir: string): Record<string, unknown> {
  const merged = { ...(readYaml(path.join(dir, "application.yaml"), {}) as Record<string, unknown>) };
  for (const name of applicationPartFiles) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) continue;
    for (const [key, value] of Object.entries(readYaml(file, {}) as Record<string, unknown>)) {
      if (key in merged) throw new Error(`${file} sets "${key}", which application.yaml already sets. Keep each section in one file.`);
      merged[key] = value;
    }
  }
  return merged;
}

export function normalizeApplication(raw: RawApplication, dir?: string, env: NodeJS.ProcessEnv = process.env): Application {
  if (!raw.id) throw new Error("Every application needs an id.");
  const scm = normalizeScm(raw, env);
  const template = raw.scm?.clone_url_template ?? raw.clone_url_template ?? defaultCloneTemplate(scm);
  const cloneUrl = (name: string) =>
    template
      .replaceAll("{name}", name)
      .replaceAll("{namespace}", scm.namespace)
      .replaceAll("{region}", scm.region ?? "");

  const repositories: Repository[] = (raw.repositories ?? []).map((entry) => {
    if (typeof entry === "string") {
      return { name: entry, url: cloneUrl(entry), path: entry, stack: "unknown", role: entry, setup: [], copy: [], share: [] };
    }
    const name = entry.name ?? entry.url ?? "repository";
    return {
      name,
      url: entry.url ?? cloneUrl(name),
      path: entry.path ?? name,
      stack: entry.stack ?? "unknown",
      role: entry.role ?? name,
      setup: lines(entry.setup),
      copy: lines(entry.copy),
      share: normalizeShare(entry.share, name),
      ...(typeof entry.base_branch === "string" && entry.base_branch.trim() ? { baseBranch: entry.base_branch.trim() } : {}),
    };
  });

  const application: Application = {
    id: raw.id,
    name: raw.name ?? raw.display_name ?? raw.id,
    enabled: raw.enabled !== false,
    projects: (raw.projects ?? raw.jira_projects ?? []).map((project) => project.replace(/-$/, "").trim()).filter(Boolean),
    tracker: normalizeApplicationTracker(raw.tracker),
    scm,
    execution: normalizeExecution(raw.execution, raw.id),
    default_branch: raw.default_branch || "main",
    conventions: {
      branch: raw.conventions?.branch || "{key}",
      commitMessage: raw.conventions?.commit_message || "{key}: {message}",
    },
    repositories,
    routing_keywords: raw.routing_keywords ?? [],
    dir,
    instructions: readInstructions(raw, dir),
    integration: normalizeIntegration(raw.integration_testing, raw.id, repositories.map((repo) => repo.name)),
    delivery: normalizeDelivery(raw.delivery, raw.id, repositories.map((repo) => repo.name)),
    intake: normalizeApplicationIntake(raw.intake),
    isolation: normalizeIsolation(raw.isolation, raw.id, repositories.map((repo) => repo.name)),
    evidence: normalizeEvidence(raw.evidence, raw.id),
    skillPlugins: skillPlugins(raw.skills, raw.id, dir),
    ...(homeText(raw.home) ? { home: homeText(raw.home) } : {}),
    testManagement: normalizeTestManagement(raw.test_management, raw.id),
    toolDefaults: normalizeToolDefaults(raw.tools),
    logs: readApplicationLogs(dir, env),
    aws: readApplicationAws(dir, env),
    services: readApplicationServices(dir, env),
    commands: readApplicationCommands(dir),
    timesheet: readApplicationTimesheet(dir),
    traces: readApplicationTraces(dir),
    kafka: readApplicationKafka(dir),
    policy: readApplicationPolicy(dir),
  };
  checkDeployTests(application);
  return application;
}

/** Deploy tests name suites of the same application, and a browser suite needs the environment's address. */
function checkDeployTests(app: Application) {
  const suites = new Map(app.integration.suites.map((suite) => [suite.name, suite]));
  for (const environment of app.delivery.deploy.environments) {
    for (const name of environment.tests?.suites ?? []) {
      const suite = suites.get(name);
      if (!suite) throw new Error(`Application ${app.id}: deploy environment ${environment.id} tests.suites names "${name}", which is not in integration_testing.suites (${[...suites.keys()].join(", ") || "none"}).`);
      if (suite.type === "playwright" && !environment.url && !suite.baseUrl) throw new Error(`Application ${app.id}: suite ${name} is a browser suite, so deploy environment ${environment.id} needs a url for it to test.`);
    }
  }
}

/**
 * The skill plugins of an application: the folders named under `skills:` in application.yaml (relative to the
 * application's folder, or absolute), and the application's own `skills/` folder when it is a plugin. A folder that
 * is not a plugin is an error, so a typo does not silently leave the agent without its skills.
 */
function homeText(raw: { headline?: string; intro?: string } | undefined) {
  const headline = String(raw?.headline ?? "").trim().slice(0, 120);
  const intro = String(raw?.intro ?? "").trim().slice(0, 500);
  return headline || intro ? { ...(headline ? { headline } : {}), ...(intro ? { intro } : {}) } : undefined;
}

function skillPlugins(raw: string[] | string | undefined, appId: string, dir?: string): string[] | undefined {
  const named = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((item) => String(item).trim()).filter(Boolean);
  const folders = named.map((item) => path.resolve(dir ?? process.cwd(), item));
  const own = dir ? path.join(dir, "skills") : "";
  if (own && !folders.includes(own) && fs.existsSync(path.join(own, ".claude-plugin", "plugin.json"))) folders.push(own);
  for (const folder of folders) {
    if (!fs.existsSync(path.join(folder, ".claude-plugin", "plugin.json"))) {
      throw new Error(`Application ${appId}: skills folder ${folder} is not a Claude Code plugin (it has no .claude-plugin/plugin.json).`);
    }
  }
  return folders.length ? folders : undefined;
}

export function statusPath(raw: string[] | string | undefined, fallback: string[]) {
  const list = (Array.isArray(raw) ? raw : raw ? [raw] : []).map((item) => String(item).trim()).filter(Boolean);
  return list.length ? list : fallback;
}

function normalizeTestManagement(raw: RawApplication["test_management"], appId: string): Application["testManagement"] {
  if (!raw) return undefined;
  const provider = String(raw.provider ?? "xray").toLowerCase();
  if (provider !== "xray") throw new Error(`Application ${appId}: test_management.provider is "${raw.provider}". Use xray.`);
  const baseUrl = String(raw.base_url ?? "https://xray.cloud.getxray.app").trim().replace(/\/+$/, "");
  if (!/^https:\/\//i.test(baseUrl)) throw new Error(`Application ${appId}: test_management.base_url must start with https://.`);
  return {
    provider: "xray",
    baseUrl,
    clientIdEnv: raw.client_id_env?.trim() || "XRAY_CLIENT_ID",
    clientSecretEnv: raw.client_secret_env?.trim() || "XRAY_CLIENT_SECRET",
    project: raw.project?.trim() || undefined,
    linkType: raw.link_type?.trim() || "Test",
    publish: raw.publish !== false,
    pushResults: raw.push_results !== false,
  };
}

function normalizeEvidence(raw: { require?: string[] } | undefined, appId: string): Application["evidence"] {
  if (!raw?.require) return undefined;
  const allowed = ["implemented", "tested", "reviewed", "deployed"];
  const require = raw.require.map((name) => String(name).trim().toLowerCase());
  for (const name of require) if (!allowed.includes(name)) throw new Error(`Application ${appId} evidence.require has "${name}". Use ${allowed.join(", ")}.`);
  return { require: require as NonNullable<Application["evidence"]>["require"] };
}

function normalizeToolDefaults(raw: RawApplication["tools"]): Application["toolDefaults"] {
  if (!raw) return undefined;
  const tracker = raw.tracker?.trim().toLowerCase() || undefined;
  const scm = raw.scm?.trim().toLowerCase() || undefined;
  const database = raw.database?.trim().toLowerCase() || undefined;
  if (!tracker && !scm && !database) return undefined;
  return { tracker, scm, database };
}

function normalizeApplicationTracker(raw: RawApplication["tracker"]): Application["tracker"] {
  if (!raw) return undefined;
  const baseUrl = raw.base_url?.trim().replace(/\/+$/, "") || undefined;
  const emailEnv = raw.email_env?.trim() || undefined;
  const tokenEnv = raw.token_env?.trim() || undefined;
  const subtaskIssueType = raw.subtask_issue_type?.trim() || undefined;
  const configured = raw.subtask_issue_types;
  const subtaskIssueTypes = configured
    ? {
        impact: configured.impact?.trim() || undefined,
        development: configured.development?.trim() || undefined,
        testing: configured.testing?.trim() || undefined,
        integration: configured.integration?.trim() || undefined,
      }
    : undefined;
  const hasTypes = Boolean(subtaskIssueType || subtaskIssueTypes?.impact || subtaskIssueTypes?.development || subtaskIssueTypes?.testing || subtaskIssueTypes?.integration);
  if (!baseUrl && !emailEnv && !tokenEnv && !hasTypes) return undefined;
  return { baseUrl, emailEnv, tokenEnv, subtaskIssueType, subtaskIssueTypes: hasTypes ? subtaskIssueTypes : undefined };
}

/** Uses an application's child issue types when its Jira project does not have the shared "Sub-task" type. */
export function applyApplicationIssueTypes(workflow: Workflow, app: Pick<Application, "tracker">): Workflow {
  const tracker = app.tracker;
  if (!tracker?.subtaskIssueType && !tracker?.subtaskIssueTypes) return workflow;
  return {
    ...workflow,
    tracker: {
      ...workflow.tracker,
      subtask_issue_type: tracker.subtaskIssueType || workflow.tracker.subtask_issue_type,
      subtask_issue_types: kindMap(tracker.subtaskIssueTypes, workflow.tracker.subtask_issue_types),
    },
  };
}

function normalizeScm(raw: RawApplication, env: NodeJS.ProcessEnv): ScmSettings {
  const source = raw.scm ?? {};
  const provider = String(source.provider ?? raw.provider ?? "").toLowerCase() as ScmProviderId;
  if (!(provider in scmProviders)) {
    throw new Error(`Application ${raw.id} has scm.provider "${provider || "(missing)"}". Use ${Object.keys(scmProviders).join(", ")}.`);
  }
  const namespace = String(source.namespace ?? source.workspace ?? source.owner ?? source.group ?? raw.bitbucket_workspace ?? "").trim();
  const region = String(source.region ?? env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? "").trim() || undefined;
  if (provider === "codecommit" && !region) {
    throw new Error(`Application ${raw.id} uses CodeCommit. Set scm.region or AWS_REGION.`);
  }
  if (provider !== "codecommit" && !namespace) {
    throw new Error(`Application ${raw.id} needs scm.namespace: the ${scmProviders[provider]} ${provider === "bitbucket" ? "workspace" : provider === "github" ? "owner" : "group"}.`);
  }
  return {
    provider,
    namespace,
    apiUrl: source.api_url?.trim().replace(/\/+$/, "") || undefined,
    webUrl: source.web_url?.trim().replace(/\/+$/, "") || undefined,
    region,
    userEnv: source.user_env?.trim() || undefined,
    tokenEnv: source.token_env?.trim() || undefined,
  };
}

function defaultCloneTemplate(scm: ScmSettings) {
  switch (scm.provider) {
    case "bitbucket":
      return `${scm.webUrl ?? "https://bitbucket.org"}/{namespace}/{name}`;
    case "github":
      return `${scm.webUrl ?? "https://github.com"}/{namespace}/{name}`;
    case "gitlab":
      return `${scm.webUrl ?? "https://gitlab.com"}/{namespace}/{name}`;
    case "codecommit":
      return "https://git-codecommit.{region}.amazonaws.com/v1/repos/{name}";
  }
}

function normalizeExecution(value: string | undefined, id: string): ExecutionMode {
  if (!value || value === "local") return "local";
  if (value === "cloud" || value === "cursor_cloud") return "cloud";
  throw new Error(`Application ${id} has execution "${value}". Use local or cloud.`);
}

function readInstructions(raw: RawApplication, dir?: string) {
  if (!dir) return raw.instructions_text;
  const named = raw.instructions ? path.resolve(dir, raw.instructions) : path.join(dir, "instructions.md");
  if (fs.existsSync(named)) return fs.readFileSync(named, "utf8");
  if (raw.instructions) throw new Error(`Application ${raw.id} names instructions ${named}, which does not exist.`);
  return raw.instructions_text;
}

/** An application's override of templates/<name>, or the shared template. */
export function templateFile(config: Pick<AgentConfig, "paths">, app: Application, name: string) {
  const own = app.dir ? path.join(app.dir, "templates", name) : "";
  return own && fs.existsSync(own) ? own : path.join(config.paths.templatesDir, name);
}

/** The enabled application with this folder id. */
export function applicationById(applications: Application[], id: string) {
  const found = applications.find((app) => app.enabled && app.id === id);
  if (!found) {
    const ids = applications.filter((app) => app.enabled).map((app) => app.id).join(", ") || "(none)";
    throw new Error(`No enabled application "${id}". Use --app with one of: ${ids}.`);
  }
  if (found.projects.length === 0) {
    throw new Error(`${found.name} has no tracker project. Add one under projects in its application.yaml.`);
  }
  return found;
}

/** The application that owns an issue key's project prefix, before the story is fetched. */
export function applicationByProject(applications: Application[], issueKey: string): Application | undefined {
  const dash = issueKey.lastIndexOf("-");
  const projectKey = (dash > 0 ? issueKey.slice(0, dash) : issueKey).trim();
  if (!projectKey) return undefined;
  const enabled = applications.filter((app) => app.enabled);
  const projectMatches = enabled.filter((app) => app.projects.some((project) => project.toLowerCase() === projectKey.toLowerCase()));
  if (projectMatches.length > 1) {
    throw new Error(`Project ${projectKey} matches multiple applications: ${projectMatches.map((app) => app.id).join(", ")}.`);
  }
  return projectMatches[0];
}

export function resolveApplication(applications: Application[], story: Pick<Story, "projectKey" | "summary" | "description">): Application {
  const enabled = applications.filter((app) => app.enabled);
  const projectKey = story.projectKey.toLowerCase();

  const projectMatches = enabled.filter((app) => app.projects.some((project) => project.toLowerCase() === projectKey));
  if (projectMatches.length > 1) {
    throw new Error(
      `Project ${story.projectKey} matches multiple applications: ${projectMatches.map((app) => app.id).join(", ")}.`
    );
  }
  if (projectMatches.length === 1) return projectMatches[0];

  const text = `${story.projectKey} ${story.summary} ${story.description}`.toLowerCase();
  const keywordMatch = enabled.find((app) =>
    app.routing_keywords.some((keyword) => keyword && text.includes(keyword.toLowerCase()))
  );
  if (keywordMatch) return keywordMatch;

  throw new Error(
    `No enabled application claims project ${story.projectKey}. Add it to projects in config/applications/<id>/application.yaml.`
  );
}

export const CURSOR_REPOSITORY_LIMIT = 20;

export function assertRepositoryLimit(app: Application) {
  if (app.repositories.length > CURSOR_REPOSITORY_LIMIT) {
    throw new Error(
      `${app.name} has ${app.repositories.length} repositories. A Cursor Cloud Agent accepts at most ${CURSOR_REPOSITORY_LIMIT}.`
    );
  }
}

export interface RawApplication {
  id: string;
  name?: string;
  enabled?: boolean;
  projects?: string[];
  routing_keywords?: string[];
  tracker?: {
    base_url?: string;
    email_env?: string;
    token_env?: string;
    subtask_issue_type?: string;
    subtask_issue_types?: Partial<SubtaskIssueTypes>;
  };
  scm?: {
    provider?: string;
    namespace?: string;
    workspace?: string;
    owner?: string;
    group?: string;
    api_url?: string;
    web_url?: string;
    region?: string;
    clone_url_template?: string;
    user_env?: string;
    token_env?: string;
  };
  default_branch?: string;
  execution?: string;
  conventions?: { branch?: string; commit_message?: string };
  instructions?: string;
  tools?: { tracker?: string; scm?: string; database?: string };
  integration_testing?: RawIntegration;
  delivery?: RawDelivery;
  intake?: { args?: string[] | string; require_target_branch?: boolean };
  isolation?: RawIsolation;
  evidence?: { require?: string[] };
  home?: { headline?: string; intro?: string };
  skills?: string[] | string;
  test_management?: { provider?: string; base_url?: string; client_id_env?: string; client_secret_env?: string; project?: string; link_type?: string; publish?: boolean; push_results?: boolean };
  /** Inline rules, for applications built in code. */
  instructions_text?: string;
  repositories?: Array<string | { name?: string; url?: string; path?: string; stack?: string; role?: string; setup?: string | string[]; copy?: string | string[]; share?: unknown; base_branch?: string }>;
  // Earlier flat layout.
  display_name?: string;
  jira_projects?: string[];
  provider?: string;
  bitbucket_workspace?: string;
  clone_url_template?: string;
}

function normalizeShare(raw: unknown, repository: string) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new Error(`Repository ${repository}: share must be a list of { path, mode, same, instead_of }.`);
  return raw.map((item: Record<string, unknown>) => {
    const where = `Repository ${repository} share`;
    const folder = String(item?.path ?? "").trim();
    if (!folder || path.isAbsolute(folder) || folder.split(/[\\/]/).includes("..")) throw new Error(`${where}: path "${folder}" must be a folder inside the repository, such as node_modules.`);
    const mode = String(item.mode ?? "hardlink");
    if (mode !== "hardlink" && mode !== "link") throw new Error(`${where} ${folder}: mode is "${mode}". Use hardlink or link.`);
    const same = lines(item.same as never);
    if (same.length === 0) throw new Error(`${where} ${folder}: same needs the files that must match, such as package.json and package-lock.json. Without them a changed dependency would be missed.`);
    const insteadOf = typeof item.instead_of === "string" && item.instead_of.trim() ? item.instead_of.trim() : undefined;
    return { path: folder, mode: mode as "hardlink" | "link", same, ...(insteadOf ? { insteadOf } : {}) };
  });
}
