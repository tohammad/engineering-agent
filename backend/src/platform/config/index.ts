import path from "node:path";
import { AgentAccount, AgentEngine } from "./accounts.js";
import { interpolate } from "./env.js";
import { IntakeSettings, normalizeIntake, RawIntake } from "../../pipeline/intake/settings.js";
import { normalizeSso, type SsoSettings } from "../auth/settings.js";
import { normalizeTeamsBot, type TeamsBotSettings } from "../teams/settings.js";
import { normalizeWhatsapp, type WhatsappSettings } from "../whatsapp/settings.js";
import { normalizeNotifications, type NotifySettings } from "../notify/settings.js";
import { normalizeAccountPlan, normalizeUsageSettings, type UsageSettings } from "../usage/settings.js";
import { defaultPrivacy, privacyCategories, type PrivacyCategory, type PrivacySettings } from "../privacy/masker.js";
import { normalizeReceipts, type ReceiptSettings } from "../receipts/settings.js";
import { loadToolFiles, ToolFile } from "./tools.js";
import { AgentPaths, backendRoot as defaultBackendRoot } from "./paths.js";
import { Application, ScmProviderId } from "../../types.js";
import { loadApplications } from "./application.js";
import { cleanChoices, stageRouting, type StageChoice } from "../engines/routing.js";
import { aiCredit } from "./credit.js";
import { readYaml, slugify } from "./util.js";
import { RawWorkflow, normalizeWorkflowConfig } from "./workflow.js";

export const scmProviders: Record<ScmProviderId, string> = {
  bitbucket: "Bitbucket",
  github: "GitHub",
  gitlab: "GitLab",
  codecommit: "AWS CodeCommit",
};

export const trackerTypes = { jira: "Jira" } as const;

export type TrackerType = keyof typeof trackerTypes;

export interface TrackerSettings {
  type: TrackerType;
  label: string;
  baseUrl: string;
  /** Source of the issue key regular expression, without anchors. */
  keyPattern: string;
  /** Statuses that mean work has not started yet, for when an issue started on the roadmap. */
  notStartedStatuses?: string[];
  /** Statuses that end the work on the roadmap, even where the tracker still counts them as in progress. */
  doneStatuses?: string[];
}

export type HistoryDriverName = "off" | "postgres" | "mongodb";

export interface HistorySettings {
  driver: HistoryDriverName;
  url: string;
  /** MongoDB database name when the url does not include one. */
  database: string;
}

export interface AgentConfig {
  product: { name: string; slug: string };
  tracker: TrackerSettings;
  paths: AgentPaths;
  /** What the console offers. Voice can be turned off here, as dictation uses the browser's own speech service. */
  ui: { voice: { enabled: boolean; dictation: boolean; readAloud: boolean } };
  /** How token use is counted and when people are warned. */
  usage: UsageSettings;
  notifications: NotifySettings;
  whatsapp: WhatsappSettings;
  /** The Teams chat bot (the channel webhook is `notifications`). */
  teamsBot: TeamsBotSettings;
  server: { port: number; /** A second, local-only port that serves nothing but the chat webhooks, so a tunnel can point at it and never at the console. 0 is off. */ webhookPort: number; token: string; /** Sign in with the organisation's identity provider. Off unless server.sso.enabled is true. */ sso: SsoSettings };
  history: HistorySettings;
  /** How much agent work runs at once. Anything beyond waits its turn in the queue. */
  work: { maxConcurrent: number };
  /** The model and effort of each stage that starts a Claude session. A stage left out uses CLAUDE_MODEL and CLAUDE_EFFORT. */
  claude: { stages: Record<string, { model?: string; effort?: string }> };
  /** agent.yaml credit_ai: false keeps every mention of AI out of commits, pull requests and tracker text. */
  creditAi: boolean;
  /** What is masked before text reaches the agent. See platform/privacy. */
  privacy: { settings: Pick<PrivacySettings, "mode" | "categories" | "allowEmailDomains">; binaryAttachments: "warn" | "skip"; /** Say it on the story in the tracker when a run ends. */ reportInTracker: boolean };
  /** Delivery receipts on a public ledger. Off unless agent.yaml turns them on. */
  receipts: ReceiptSettings;
  /** Stories the agent picks up from the tracker by itself. */
  intake: IntakeSettings;
  applications: Application[];
  /** Tool files from config/tools and each application's tools folder. */
  toolFiles: ToolFile[];
  workflowConfig: RawWorkflow;
  accounts: AgentAccount[];
  defaultAccountId: string;
}

export interface LoadOptions {
  backendRoot?: string;
  /** Defaults to AGENT_CONFIG_DIR, then the generic starter in backend/starter-config. */
  configDir?: string;
  env?: NodeJS.ProcessEnv;
}

const defaultKeyPattern = "[A-Z][A-Z0-9]+-\\d+";

export const flag = (value: unknown, fallback: boolean) => (value === undefined || value === null || value === "" ? fallback : value === true || String(value).trim().toLowerCase() === "true");

/** `ui.voice` in agent.yaml. Everything is on unless turned off; turning voice off turns all of it off. */
function webhookPort(value: unknown, mainPort: number) {
  if (value === undefined || value === null || value === "") return 0;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error(`agent.yaml server.webhook_port is "${value}". Use a port from 1024 to 65535.`);
  if (port === mainPort) throw new Error("agent.yaml server.webhook_port must differ from server.port.");
  return port;
}

export function normalizeUi(raw: { voice?: { enabled?: unknown; dictation?: unknown; read_aloud?: unknown }; theme?: { brand?: unknown } } | undefined) {
  const enabled = flag(raw?.voice?.enabled, true);
  const brand = String(raw?.theme?.brand ?? "").trim();
  if (brand && !/^#[0-9a-fA-F]{6}$/.test(brand)) throw new Error(`agent.yaml ui.theme.brand is "${brand}". Use a six-digit hex colour such as #0049C0.`);
  return { voice: { enabled, dictation: enabled && flag(raw?.voice?.dictation, true), readAloud: enabled && flag(raw?.voice?.read_aloud, true) }, ...(brand ? { theme: { brand } } : {}) };
}

const statusList = (value: unknown, fallback: string[]) => (Array.isArray(value) && value.length ? value.map((item) => String(item).trim()).filter(Boolean) : fallback);

export function loadConfig(options: LoadOptions = {}): AgentConfig {
  const env = options.env ?? process.env;
  const root = options.backendRoot ?? defaultBackendRoot;
  const configDir = path.resolve(root, options.configDir ?? env.AGENT_CONFIG_DIR?.trim() ?? "starter-config");
  const raw = interpolate(readYaml(path.join(configDir, "agent.yaml"), {}), env) as RawAgent;

  const workspaceRoot = path.resolve(root, raw.workspace?.root || "../..");
  const outputs = raw.outputs ?? {};
  const paths: AgentPaths = {
    backendRoot: root,
    configDir,
    promptsDir: path.resolve(root, "defaults", "prompts"),
    templatesDir: path.resolve(root, "defaults", "templates"),
    workspaceRoot,
    stateDir: path.resolve(root, raw.state?.dir || ".agent-runs"),
    uiDist: path.resolve(root, raw.server?.ui_dist || "../ui/dist"),
    outputs: {
      impactAnalysis: path.resolve(workspaceRoot, outputs.impact_analysis || "impact_analysis"),
      subtasks: path.resolve(workspaceRoot, outputs.subtasks || "subtasks"),
      pullRequests: path.resolve(workspaceRoot, outputs.pull_requests || "pull_requests"),
      integrationTests: path.resolve(workspaceRoot, outputs.integration_tests || "integration_tests"),
      attachments: path.resolve(workspaceRoot, outputs.attachments || "attachments"),
      stories: path.resolve(workspaceRoot, outputs.stories || "stories"),
      releases: path.resolve(workspaceRoot, outputs.releases || "releases"),
      grooming: path.resolve(workspaceRoot, outputs.grooming || "grooming"),
      testPlans: path.resolve(workspaceRoot, outputs.testPlans || "test_plans"),
      rootCause: path.resolve(workspaceRoot, outputs.rootCause || "root_cause"),
    },
  };

  const trackerType = (raw.tracker?.type || "jira").toLowerCase();
  if (!(trackerType in trackerTypes)) {
    throw new Error(`Unknown tracker type "${trackerType}" in agent.yaml. Supported: ${Object.keys(trackerTypes).join(", ")}.`);
  }
  const keyPattern = raw.tracker?.key_pattern?.trim() || defaultKeyPattern;
  try {
    new RegExp(`^${keyPattern}$`);
  } catch {
    throw new Error(`tracker.key_pattern "${keyPattern}" in agent.yaml is not a valid regular expression.`);
  }

  const name = raw.product?.name?.trim() || "Engineering Agent";
  const accountFile = readYaml(path.join(configDir, "accounts.yaml"), { accounts: [], default: "" }) as RawAccounts;

  const applications = loadApplications(configDir, env);
  const loaded: AgentConfig = {
    product: { name, slug: slugify(name) },
    tracker: {
      type: trackerType as TrackerType,
      label: trackerTypes[trackerType as TrackerType],
      baseUrl: (raw.tracker?.base_url ?? "").trim().replace(/\/+$/, ""),
      keyPattern,
      notStartedStatuses: statusList(raw.tracker?.not_started_statuses, ["To Do", "Backlog", "Open"]),
      doneStatuses: statusList(raw.tracker?.done_statuses, ["Done", "Closed", "Resolved"]),
    },
    paths,
    ui: normalizeUi(raw.ui),
    usage: normalizeUsageSettings(raw.usage as Record<string, unknown> | undefined, env),
    notifications: normalizeNotifications(raw.notifications as Record<string, unknown> | undefined, env, normalizeUsageSettings(raw.usage as Record<string, unknown> | undefined, env).timeZone),
    whatsapp: normalizeWhatsapp(raw.whatsapp as Record<string, unknown> | undefined, env),
    teamsBot: normalizeTeamsBot(raw.teams as Record<string, unknown> | undefined, env),
    server: {
      port: Number(raw.server?.port) || 8787,
      webhookPort: webhookPort(raw.server?.webhook_port, Number(raw.server?.port) || 8787),
      token: String(raw.server?.token ?? "").trim(),
      sso: normalizeSso(raw.server?.sso, configDir, env),
    },
    history: normalizeHistory(raw.history),
    work: { maxConcurrent: concurrency(raw.work?.max_concurrent) },
    claude: { stages: cleanChoices(raw.claude?.stages) },
    creditAi: raw.credit_ai !== false,
    privacy: normalizePrivacy(raw.privacy),
    intake: normalizeIntake(raw.intake),
    receipts: normalizeReceipts(raw.receipts, applications.map((app) => app.id)),
    applications,
    toolFiles: loadToolFiles(configDir, env),
    workflowConfig: normalizeWorkflowConfig(readYaml(path.join(configDir, "workflow.yaml"), {}).workflow ?? {}),
    accounts: (accountFile.accounts ?? []).map((account) => ({
      id: account.id,
      email: account.email ?? "",
      apiKeyEnv: account.api_key_env,
      engine: (account.engine === "claude" ? "claude" : "cursor") as AgentEngine,
      ...(normalizeAccountPlan(account, account.id) ? { usagePlan: normalizeAccountPlan(account, account.id) } : {}),
    })),
    defaultAccountId: accountFile.default ?? accountFile.accounts?.[0]?.id ?? "",
  };
  // The stages' models are read where a session starts, which may be the CLI or the server, so they are set up wherever the configuration is loaded.
  stageRouting.configure({ defaults: loaded.claude.stages as Record<string, StageChoice>, stateDir: loaded.paths.stateDir });
  aiCredit.configure(loaded.creditAi);
  return loaded;
}

export function normalizeHistory(raw: RawAgent["history"]): HistorySettings {
  const driver = (raw?.driver || "off").trim().toLowerCase();
  if (driver !== "off" && driver !== "postgres" && driver !== "mongodb") {
    throw new Error(`Unknown history.driver "${raw?.driver}". Supported: off, postgres, mongodb.`);
  }
  const url = (raw?.url ?? "").trim();
  if (driver !== "off" && !url) {
    throw new Error(`history.driver is ${driver}, but history.url is empty. Set RUN_HISTORY_URL.`);
  }
  return { driver, url, database: (raw?.database ?? "").trim() || "engineering_agent" };
}

/** Regular expression for one issue key, such as PROJ-123. */
export function issueKeyRegExp(config: Pick<AgentConfig, "tracker"> | string = defaultKeyPattern) {
  const source = typeof config === "string" ? config : config.tracker.keyPattern;
  return new RegExp(`^(?:${source})$`);
}

/** An example key for help text, from the first enabled application's project. */
export function issueKeyExample(config: Pick<AgentConfig, "applications">, number = 123) {
  const project = config.applications.find((app) => app.enabled)?.projects[0] ?? "PROJ";
  return `${project}-${number}`;
}

interface RawAgent {
  product?: { name?: string };
  tracker?: { type?: string; base_url?: string; key_pattern?: string; not_started_statuses?: unknown; done_statuses?: unknown };
  workspace?: { root?: string };
  outputs?: { impact_analysis?: string; subtasks?: string; pull_requests?: string; integration_tests?: string; attachments?: string; stories?: string; releases?: string; grooming?: string; testPlans?: string; rootCause?: string };
  state?: { dir?: string };
  server?: { port?: string | number; webhook_port?: string | number; token?: string; ui_dist?: string; sso?: Record<string, any> };
  ui?: { voice?: { enabled?: unknown; dictation?: unknown; read_aloud?: unknown } };
  usage?: Record<string, unknown>;
  notifications?: Record<string, unknown>;
  whatsapp?: Record<string, unknown>;
  teams?: Record<string, unknown>;
  history?: { driver?: string; url?: string; database?: string };
  work?: { max_concurrent?: number | string };
  claude?: { stages?: Record<string, { model?: string; effort?: string }> };
  credit_ai?: boolean;
  privacy?: { mode?: string; categories?: string[]; allow_email_domains?: string[]; binary_attachments?: string; report_in_tracker?: boolean };
  receipts?: Record<string, unknown>;
  intake?: RawIntake;
}

interface RawAccounts {
  accounts?: Array<{ id: string; email?: string; api_key_env: string; engine?: string; plan?: unknown; limits?: unknown; month_starts_on?: unknown }>;
  default?: string;
}

// Everything that used to be exported from here still is.
export * from "./application.js";
export * from "./workflow.js";

/** The most agent sessions at once. At least 1; the default is 3, enough for a bug, a review and a story together. */
function concurrency(value: number | string | undefined) {
  if (value === undefined || String(value).trim() === "") return 3;
  const count = Number(value);
  if (!Number.isInteger(count) || count < 1 || count > 20) throw new Error(`work.max_concurrent in agent.yaml must be a whole number from 1 to 20, not "${value}".`);
  return count;
}

/** Reads the `privacy:` part of agent.yaml. A mistake is an error, so a typo cannot quietly turn a protection off. */
function normalizePrivacy(raw: { mode?: string; categories?: string[]; allow_email_domains?: string[]; binary_attachments?: string; report_in_tracker?: boolean } | undefined): AgentConfig["privacy"] {
  const mode = String(raw?.mode ?? "mask").trim().toLowerCase();
  if (mode !== "mask" && mode !== "block") throw new Error(`privacy.mode in agent.yaml must be mask or block, not "${raw?.mode}". There is no off: personal data is always masked or stopped.`);
  const listed = Array.isArray(raw?.categories) ? raw!.categories!.map((item) => String(item).trim().toLowerCase()) : [];
  for (const item of listed) if (!(privacyCategories as readonly string[]).includes(item)) throw new Error(`privacy.categories in agent.yaml names "${item}", which is not a kind. Use: ${privacyCategories.join(", ")}.`);
  const binary = String(raw?.binary_attachments ?? "warn").trim().toLowerCase();
  if (binary !== "warn" && binary !== "skip") throw new Error(`privacy.binary_attachments in agent.yaml must be warn or skip, not "${raw?.binary_attachments}".`);
  return {
    settings: { mode, categories: listed.length ? (listed as PrivacyCategory[]) : [...privacyCategories], allowEmailDomains: Array.isArray(raw?.allow_email_domains) ? raw!.allow_email_domains!.map((item) => String(item).trim().toLowerCase()).filter(Boolean) : defaultPrivacy.allowEmailDomains },
    binaryAttachments: binary,
    reportInTracker: raw?.report_in_tracker !== false,
  };
}
