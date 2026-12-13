import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { interpolate } from "./env.js";
import { Application, ScmProviderId, ScmSettings } from "../../types.js";
import type { TrackerSettings } from "./index.js";

export type ToolKind = "tracker" | "scm" | "database";
export type DatabaseDriver = "postgres" | "mongodb";

const scmLabels: Record<ScmProviderId, string> = {
  bitbucket: "Bitbucket",
  github: "GitHub",
  gitlab: "GitLab",
  codecommit: "AWS CodeCommit",
};

const databaseLabels: Record<DatabaseDriver, string> = {
  postgres: "PostgreSQL",
  mongodb: "MongoDB",
};

const scmProviders: ScmProviderId[] = ["bitbucket", "github", "gitlab", "codecommit"];
const databaseDrivers: DatabaseDriver[] = ["postgres", "mongodb"];

/** A tool file under the installation config or one application's folder. */
export interface ToolFile {
  id: string;
  kind: ToolKind;
  /** Set when the file lives in applications/<id>/tools. Unset files apply to every application. */
  applicationDir?: string;
  enabled: boolean;
  label: string;
  description: string;
  type?: string;
  baseUrl?: string;
  emailEnv?: string;
  tokenEnv?: string;
  provider?: ScmProviderId;
  namespace?: string;
  region?: string;
  apiUrl?: string;
  webUrl?: string;
  userEnv?: string;
  driver?: DatabaseDriver;
  /** Environment variable that holds the connection string. The value is never sent to the agent. */
  urlEnv?: string;
  source: string;
}

export interface ToolChoice {
  id: string;
  label: string;
  summary: string;
  ready: boolean;
  reason?: string;
}

export interface ApplicationToolChoices {
  tracker: ToolChoice[];
  scm: ToolChoice[];
  database: ToolChoice[];
  defaults: { tracker: string; scm: string; database: string };
}

export interface DatabasePrompt {
  label: string;
  driver: DatabaseDriver;
  summary: string;
  urlEnv: string;
}

export interface ToolSelection {
  tracker: string;
  scm: string;
  database: string;
  summary: string;
  databasePrompt?: DatabasePrompt;
}

interface ToolConfig {
  tracker: Pick<TrackerSettings, "baseUrl">;
  toolFiles: ToolFile[];
}

/** Shown before an application is known, so the form can list every tool the product understands. */
export function toolPreview(): ApplicationToolChoices {
  const waiting = "Choose an application to see which of these are set up for it.";
  return {
    tracker: [
      { id: "jira", label: "Jira", summary: waiting, ready: false, reason: waiting },
      { id: "off", label: "Don't update the tracker", summary: "The story is still read. This run does not create issues, subtasks, comments, or status changes.", ready: false, reason: waiting },
    ],
    scm: scmProviders.map((provider) => ({ id: provider, label: scmLabels[provider], summary: waiting, ready: false, reason: waiting })),
    database: [
      { id: "off", label: "No database", summary: "The agent is not pointed at a database.", ready: false, reason: waiting },
      ...databaseDrivers.map((driver) => ({ id: driver, label: databaseLabels[driver], summary: waiting, ready: false, reason: waiting })),
    ],
    defaults: { tracker: "jira", scm: "bitbucket", database: "off" },
  };
}

export function loadToolFiles(configDir: string, env: NodeJS.ProcessEnv = process.env): ToolFile[] {
  const files: ToolFile[] = [];
  collectToolDir(path.join(configDir, "tools"), undefined, env, files);
  const applications = path.join(configDir, "applications");
  if (fs.existsSync(applications)) {
    for (const entry of fs.readdirSync(applications, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || entry.name.startsWith("_")) continue;
      collectToolDir(path.join(applications, entry.name, "tools"), path.join(applications, entry.name), env, files);
    }
  }
  return files;
}

export function applicationToolChoices(app: Application, config: ToolConfig): ApplicationToolChoices {
  const files = visibleFiles(app, config.toolFiles);
  const appJira = files.find((file) => file.kind === "tracker" && file.id === "jira" && file.applicationDir);
  const baseUrl = appJira?.baseUrl || app.tracker?.baseUrl || config.tracker.baseUrl;
  const jiraReady = Boolean(baseUrl);
  const tracker: ToolChoice[] = [
    {
      id: "jira",
      label: "Jira",
      summary: jiraReady ? `Issue tracker at ${hostOf(baseUrl)}.` : "Add a Jira site URL in the installation config, or tools/jira.yaml in this application's folder.",
      ready: jiraReady,
      reason: jiraReady ? undefined : `${app.name} has no Jira site URL yet.`,
    },
  ];
  for (const file of files.filter((item) => item.kind === "tracker" && item.id !== "jira")) {
    tracker.push(trackerChoice(file));
  }
  tracker.push({
    id: "off",
    label: "Don't update the tracker",
    summary: "The story is still read. This run does not create issues, subtasks, comments, or status changes.",
    ready: true,
  });

  const scm = scmProviders.map((provider) => scmChoice(app, provider, files));
  for (const file of files.filter((item) => item.kind === "scm" && item.provider && !scmProviders.includes(item.provider))) {
    scm.push({ id: file.id, label: file.label, summary: file.description || file.label, ready: file.enabled, reason: file.enabled ? undefined : disabledReason(file) });
  }

  const database: ToolChoice[] = [
    { id: "off", label: "No database", summary: "The agent is not pointed at a database.", ready: true },
    ...databaseDrivers.map((driver) => databaseChoice(app, driver, files)),
  ];

  return {
    tracker,
    scm,
    database,
    defaults: {
      tracker: readyId(app.toolDefaults?.tracker, tracker, jiraReady ? "jira" : "off"),
      scm: readyId(app.toolDefaults?.scm, scm, app.scm.provider),
      database: readyId(app.toolDefaults?.database, database, "off"),
    },
  };
}

export function resolveRunTools(app: Application, options: { tracker?: string; scm?: string; database?: string }, config: ToolConfig): ToolSelection {
  const choices = applicationToolChoices(app, config);
  const tracker = pickTool(options.tracker, choices.tracker, choices.defaults.tracker, "tracker");
  const scm = pickTool(options.scm, choices.scm, choices.defaults.scm, "source control");
  const database = pickTool(options.database, choices.database, choices.defaults.database, "database");
  const trackerLabel = choices.tracker.find((item) => item.id === tracker)?.label ?? tracker;
  const scmLabel = choices.scm.find((item) => item.id === scm)?.label ?? scm;
  const databaseLabel = choices.database.find((item) => item.id === database)?.label ?? database;
  const file = database === "off" ? undefined : visibleFiles(app, config.toolFiles).find((item) => item.kind === "database" && item.enabled && (item.id === database || item.driver === database));
  const databasePrompt = file?.driver
    ? { label: file.label || databaseLabels[file.driver], driver: file.driver, summary: file.description || "Use the database patterns already in the repositories.", urlEnv: file.urlEnv || "DATABASE_URL" }
    : undefined;
  return {
    tracker,
    scm,
    database,
    summary: `${tracker === "off" ? "no tracker updates" : trackerLabel} · ${scmLabel} · ${database === "off" ? "no database" : databaseLabel}`,
    databasePrompt,
  };
}

/** Applies a selected source-control or tracker tool onto the application for this run. */
export function applyToolSelection(app: Application, selection: ToolSelection, files: ToolFile[]): Application {
  let next = app;
  const visible = visibleFiles(app, files);
  const scmFile = visible.find((file) => file.kind === "scm" && file.enabled && (file.id === selection.scm || file.provider === selection.scm));
  if (scmFile?.provider) {
    const scm = scmSettings(app, scmFile);
    const changed = scm.provider !== app.scm.provider || scm.namespace !== app.scm.namespace || scm.region !== app.scm.region || scm.webUrl !== app.scm.webUrl;
    if (changed) {
      next = { ...next, scm, repositories: next.repositories.map((repo) => ({ ...repo, url: repositoryCloneUrl(scm, repo.name) })) };
    }
  }

  if (selection.tracker !== "off") {
    const trackerFile = visible.find((file) => file.kind === "tracker" && file.enabled && file.id === selection.tracker);
    if (trackerFile && (trackerFile.baseUrl || trackerFile.emailEnv || trackerFile.tokenEnv)) {
      const tracker = {
        baseUrl: trackerFile.baseUrl || app.tracker?.baseUrl,
        emailEnv: trackerFile.emailEnv || app.tracker?.emailEnv,
        tokenEnv: trackerFile.tokenEnv || app.tracker?.tokenEnv,
      };
      if (!sameTracker(tracker, app.tracker)) next = { ...next, tracker };
    }
  }
  return next;
}

function collectToolDir(dir: string, applicationDir: string | undefined, env: NodeJS.ProcessEnv, into: ToolFile[]) {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir).filter((entry) => entry.endsWith(".yaml") || entry.endsWith(".yml")).sort()) {
    const source = path.join(dir, name);
    const raw = interpolate(yaml.parse(fs.readFileSync(source, "utf8")) ?? {}, env) as RawTool;
    into.push(normalizeToolFile(raw, source, applicationDir, name.replace(/\.ya?ml$/, "")));
  }
}

function normalizeToolFile(raw: RawTool, source: string, applicationDir: string | undefined, fallbackId: string): ToolFile {
  const kind = String(raw.kind ?? "").toLowerCase();
  if (kind !== "tracker" && kind !== "scm" && kind !== "database") {
    throw new Error(`${source} has kind "${raw.kind ?? ""}". Use tracker, scm, or database.`);
  }
  const id = String(raw.id ?? fallbackId).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(id)) throw new Error(`${source} has an invalid id "${id}".`);
  const enabled = raw.enabled !== false;
  const description = String(raw.description ?? "").trim();
  const label = String(raw.label ?? "").trim();
  if (kind === "tracker") {
    const type = String(raw.type ?? "jira").toLowerCase();
    if (type !== "jira") throw new Error(`${source} has tracker type "${type}". Supported: jira.`);
    return { id, kind, applicationDir, enabled, label: label || "Jira", description, type, baseUrl: cleanUrl(raw.base_url), emailEnv: clean(raw.email_env), tokenEnv: clean(raw.token_env), source };
  }
  if (kind === "scm") {
    const provider = String(raw.provider ?? id).toLowerCase() as ScmProviderId;
    if (!scmProviders.includes(provider)) throw new Error(`${source} has scm provider "${provider}". Use ${scmProviders.join(", ")}.`);
    const region = clean(raw.region);
    const namespace = clean(raw.namespace);
    if (enabled && provider === "codecommit" && !region) throw new Error(`${source} uses CodeCommit and needs region.`);
    if (enabled && provider !== "codecommit" && !namespace) throw new Error(`${source} needs namespace.`);
    return {
      id,
      kind,
      applicationDir,
      enabled,
      label: label || scmLabels[provider],
      description,
      provider,
      namespace,
      region,
      apiUrl: cleanUrl(raw.api_url),
      webUrl: cleanUrl(raw.web_url),
      userEnv: clean(raw.user_env),
      tokenEnv: clean(raw.token_env),
      source,
    };
  }
  const driver = String(raw.driver ?? id).toLowerCase() as DatabaseDriver;
  if (!databaseDrivers.includes(driver)) throw new Error(`${source} has database driver "${driver}". Use postgres or mongodb.`);
  const urlEnv = clean(raw.url_env) || (driver === "postgres" ? "DATABASE_URL" : "MONGODB_URL");
  return { id, kind, applicationDir, enabled, label: label || databaseLabels[driver], description, driver, urlEnv, source };
}

function trackerChoice(file: ToolFile): ToolChoice {
  const ready = file.enabled && Boolean(file.baseUrl);
  return {
    id: file.id,
    label: file.label,
    summary: file.description || (file.baseUrl ? `Issue tracker at ${hostOf(file.baseUrl)}.` : "Add base_url to this tool file."),
    ready,
    reason: ready ? undefined : file.enabled ? `${file.label} has no site URL in ${path.basename(file.source)}.` : disabledReason(file),
  };
}

function scmChoice(app: Application, provider: ScmProviderId, files: ToolFile[]): ToolChoice {
  const file = files.find((item) => item.kind === "scm" && item.enabled && (item.id === provider || item.provider === provider));
  const owns = app.scm.provider === provider;
  const ready = owns || Boolean(file);
  const namespace = file?.namespace || (owns ? app.scm.namespace : "");
  const region = file?.region || (owns ? app.scm.region : "");
  const where = provider === "codecommit" ? (region ? `in ${region}` : "") : namespace ? `· ${namespace}` : "";
  return {
    id: provider,
    label: scmLabels[provider],
    summary: ready ? `${scmLabels[provider]} ${where}`.trim() + "." : `Not set up for ${app.name}. Add tools/${provider}.yaml in this application's folder.`,
    ready,
    reason: ready ? undefined : `Not set up for ${app.name}. Add tools/${provider}.yaml in this application's folder.`,
  };
}

function databaseChoice(app: Application, driver: DatabaseDriver, files: ToolFile[]): ToolChoice {
  const file = files.find((item) => item.kind === "database" && item.enabled && (item.id === driver || item.driver === driver));
  return {
    id: driver,
    label: file?.label || databaseLabels[driver],
    summary: file ? file.description || `Connection string stays in ${file.urlEnv}. It is not shown to the agent.` : `Not set up for ${app.name}. Add tools/${driver}.yaml in this application's folder.`,
    ready: Boolean(file),
    reason: file ? undefined : `Not set up for ${app.name}. Add tools/${driver}.yaml in this application's folder.`,
  };
}

function pickTool(requested: string | undefined, choices: ToolChoice[], fallback: string, label: string) {
  const id = requested?.trim().toLowerCase() || fallback;
  const choice = choices.find((item) => item.id === id);
  if (!choice) throw new Error(`Unknown ${label} "${id}". Choices: ${choices.map((item) => item.id).join(", ")}.`);
  if (!choice.ready) throw new Error(choice.reason || `${choice.label} is not set up for this application.`);
  return choice.id;
}

function readyId(preferred: string | undefined, choices: ToolChoice[], fallback: string) {
  const wanted = preferred?.trim().toLowerCase();
  if (wanted && choices.some((item) => item.id === wanted && item.ready)) return wanted;
  if (choices.some((item) => item.id === fallback && item.ready)) return fallback;
  return choices.find((item) => item.ready)?.id ?? fallback;
}

function visibleFiles(app: Application, files: ToolFile[]) {
  return files.filter((file) => !file.applicationDir || file.applicationDir === app.dir);
}

function scmSettings(app: Application, file: ToolFile): ScmSettings {
  const provider = file.provider ?? app.scm.provider;
  return {
    provider,
    namespace: file.namespace || (provider === app.scm.provider ? app.scm.namespace : ""),
    region: file.region || (provider === app.scm.provider ? app.scm.region : undefined),
    apiUrl: file.apiUrl,
    webUrl: file.webUrl,
    userEnv: file.userEnv || (provider === app.scm.provider ? app.scm.userEnv : undefined),
    tokenEnv: file.tokenEnv || (provider === app.scm.provider ? app.scm.tokenEnv : undefined),
  };
}

function repositoryCloneUrl(scm: ScmSettings, name: string) {
  const template =
    scm.provider === "bitbucket"
      ? `${scm.webUrl ?? "https://bitbucket.org"}/{namespace}/{name}`
      : scm.provider === "github"
        ? `${scm.webUrl ?? "https://github.com"}/{namespace}/{name}`
        : scm.provider === "gitlab"
          ? `${scm.webUrl ?? "https://gitlab.com"}/{namespace}/{name}`
          : "https://git-codecommit.{region}.amazonaws.com/v1/repos/{name}";
  return template.replaceAll("{name}", name).replaceAll("{namespace}", scm.namespace).replaceAll("{region}", scm.region ?? "");
}

function sameTracker(left?: Application["tracker"], right?: Application["tracker"]) {
  return (left?.baseUrl || "") === (right?.baseUrl || "") && (left?.emailEnv || "") === (right?.emailEnv || "") && (left?.tokenEnv || "") === (right?.tokenEnv || "");
}

function disabledReason(file: ToolFile) {
  return `${file.label} is disabled in ${path.basename(file.source)}.`;
}

function hostOf(url: string) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

function clean(value?: string) {
  const text = value?.trim();
  return text || undefined;
}

function cleanUrl(value?: string) {
  return clean(value)?.replace(/\/+$/, "");
}

interface RawTool {
  id?: string;
  kind?: string;
  enabled?: boolean;
  label?: string;
  description?: string;
  type?: string;
  base_url?: string;
  email_env?: string;
  token_env?: string;
  provider?: string;
  namespace?: string;
  region?: string;
  api_url?: string;
  web_url?: string;
  user_env?: string;
  driver?: string;
  url_env?: string;
}
