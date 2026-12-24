import { request } from "./client";
import type { LogCatalogEntry } from "./logs";

export interface PhaseInfo {
  id: string;
  label: string;
}

export type SubtaskKind = "impact" | "development" | "testing" | "integration";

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

export interface CatalogApplication {
  id: string;
  name: string;
  /** Tracker project keys this application owns, such as PROJ. */
  projects: string[];
  provider: string;
  providerLabel: string;
  location: string;
  requestNoun: string;
  /** The application's own text for the first screen. */
  home?: { headline?: string; intro?: string };
  opensPullRequests: boolean;
  credentialHint: string;
  execution: string;
  defaultBranch: string;
  /** Agent account this application's intake runs use. The start form selects it for that application's stories. */
  accountId?: string;
  /** Browse link for this application's tracker, with {key} in place of the issue key. */
  browseUrlTemplate?: string;
  /** True when this application has a monthly timesheet. Absent on an older server. */
  timesheet?: boolean;
  /** True when this application has a Deploy page. Absent on an older server. */
  deploy?: boolean;
  repositories: string[];
  integration: {
    suites: Array<{ name: string; type: "playwright" | "command"; repository: string }>;
    services: string[];
    maxFixAttempts: number;
  };
  /** Tools this application can use. Absent on an older server. */
  toolChoices?: ApplicationToolChoices;
  /** Review, merge, and deploy settings. Absent on an older server. */
  delivery?: {
    canMerge: boolean;
    reviewLevel: string;
    secondOpinionAccount: string;
    mergeStrategy: string;
    jenkinsReady: boolean;
    environments: Array<{ id: string; label: string; requireApproval: boolean; jobs: Array<{ job: string; repository: string }> }>;
  };
}

export interface DeliveryDraft {
  review: string;
  reviewAccount: string;
  merge: string;
  mergeStrategy: string;
  deployEnv: string;
  deployOrder: "after_merge" | "before_merge";
  deployRef: "branch" | "base";
}

export interface ReviewFindingSummary {
  severity: "blocker" | "major" | "minor" | "nit";
  repository?: string;
  file?: string;
  line?: number;
  title: string;
  detail: string;
  suggestion?: string;
  reviewer?: string;
}

export interface ReviewSummary {
  level: string;
  passed: boolean;
  rounds: Array<{ round: number; reviewers: string[]; summary: string; findings: ReviewFindingSummary[]; blocking: number; passed: boolean }>;
}

export interface IntegrationSummary {
  passed: boolean;
  attempts: number;
  verifiedBy: "orchestrator" | "agent";
  suites: Array<{ name: string; status: "passed" | "failed" | "error" | "pre-existing"; passed: number; failed: number; flaky: number; skipped: number; reportDir?: string }>;
  report?: string;
}

/** How an account is paid for. separateBilling is true when each run is billed on its own. */
export interface AccountBilling {
  mode: "api" | "subscription" | "none";
  label: string;
  note: string;
  separateBilling: boolean;
}

export interface Catalog {
  product: { name: string };
  tracker: {
    label: string;
    /** Regular expression source for one issue key, without anchors. */
    keyPattern: string;
    keyExample: string;
    /** Browse link with {key} in place of the issue key. */
    browseUrlTemplate: string;
    addComments: boolean;
    updateStatus: boolean;
    createSubtasks: boolean;
    issueTypes: Record<SubtaskKind, string>;
    subtaskTitles: Record<SubtaskKind, string>;
  };
  applications: CatalogApplication[];
  /** credential is "API key", "Claude subscription", or "" when the server has neither. Older servers omit it. */
  accounts: Array<{ id: string; email: string; engine: string; credential?: string; billing?: AccountBilling }>;
  defaultAccountId: string;
  /** What using each tool can cost. Absent on an older server. */
  costs?: CostItem[];
  /** What leaves this machine, what is wrong with the set-up, and what the agent does to protect information. */
  security?: SecurityOverview;
  authRequired: boolean;
  /** What voice this installation allows. Absent on an older server: all of it. */
  voice?: { enabled: boolean; dictation: boolean; readAloud: boolean };
  /** This installation's brand colour, as a six-digit hex. */
  theme?: { brand?: string };
  /** Every tool the product understands, before an application is chosen. */
  tools?: ApplicationToolChoices;
  phaseLabels: Record<string, string>;
  /** Limits for the notes, attachments, and tagged files a run can carry. */
  context?: { maxAttachmentBytes: number; maxAttachments: number; maxTaggedFiles: number; maxNotesLength: number };
  gates: { approve_before_implementation: boolean; approve_before_pr: boolean };
  /** steps: which steps and sub-tasks the mode has on, by their --with/--skip names. Empty for deploy and on an older server. */
  modes: Array<{ id: string; label: string; summary: string; phases: PhaseInfo[]; steps?: Record<string, boolean> }>;
  prModes: Array<{ id: string; label: string; summary: string }>;
  reviewLevels?: Array<{ id: string; label: string; summary: string }>;
  mergeModes?: Array<{ id: string; label: string; summary: string }>;
  runtimes: Array<{ id: string; label: string; summary: string }>;
  /** Log search per application id. Absent on an older server. */
  logs?: Record<string, LogCatalogEntry>;
}

export function loadCatalog(token: string) {
  return request<Catalog>("/api/config", token);
}

export interface SecurityOverview {
  warnings: Array<{ id: string; level: "high" | "medium" | "info"; title: string; detail: string }>;
  dataFlows: Array<{ id: string; label: string; leaves: boolean; goesTo: string; what: string; configured: boolean }>;
  safeguards: Array<{ label: string; detail: string }>;
  secrets: { mode: "confirm" | "block" | "mask" | "off"; sensitiveEnvironments: string[] };
}

export interface CostItem {
  id: string;
  label: string;
  configured: boolean;
  level: "free" | "licensed" | "metered" | "infrastructure";
  summary: string;
  warn: boolean;
}

export interface CliOption {
  flag: string;
  value: string;
  summary: string;
  choices?: string[];
  default?: string;
}

export interface Reference {
  runner: string;
  commands: Array<{ id: string; command: string; summary: string; examples: string[] }>;
  runOptions: Array<{ title: string; hint: string; options: CliOption[] }>;
  labels: Array<{ label: string; flags: string[] }>;
  configFiles: Array<{ name: string; path: string; exists: boolean; controls: string; changeWhen: string; sections?: Array<{ key: string; summary: string }> }>;
  environment: Array<{ name: string; group: string; summary: string; set: boolean }>;
  notes: string[];
  costs?: CostItem[];
  security?: SecurityOverview;
}

export function loadReference(token: string) {
  return request<Reference>("/api/reference", token);
}
