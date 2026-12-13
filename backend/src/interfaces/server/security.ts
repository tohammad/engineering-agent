import fs from "node:fs";
import path from "node:path";

import { AgentConfig } from "../../platform/config/index.js";
import { securityFor } from "../../platform/security/settings.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

export interface SecurityWarning {
  id: string;
  level: "high" | "medium" | "info";
  title: string;
  detail: string;
}

export interface DataFlow {
  id: string;
  label: string;
  /** True when it sends information to a service outside this machine and your own network. */
  leaves: boolean;
  goesTo: string;
  what: string;
  configured: boolean;
}

export interface Security {
  /** Problems with how this installation is set up, worst first. */
  warnings: SecurityWarning[];
  dataFlows: DataFlow[];
  /** What the agent already does to keep information in. */
  safeguards: Array<{ label: string; detail: string }>;
  secrets: { mode: "confirm" | "block" | "mask" | "off"; sensitiveEnvironments: string[] };
}

const rank = { high: 0, medium: 1, info: 2 } as const;

/** Whether other users of this machine can read the file. */
function readableByOthers(file: string) {
  try {
    return (fs.statSync(file).mode & 0o044) !== 0;
  } catch {
    return false;
  }
}

/** What leaves this machine and where, what is wrong with the set-up, and what the agent does to protect information. */
export function buildSecurity(config: AgentConfig, env: NodeJS.ProcessEnv = actorEnv()): Security {
  const apps = config.applications.filter((app) => app.enabled);
  const settings = securityFor(config.applications);
  const warnings: SecurityWarning[] = [];

  const voice = config.ui?.voice;
  if (!voice || voice.dictation) {
    warnings.push({
      id: "voice-dictation",
      level: "info",
      title: "Voice dictation sends audio to your browser's speech service",
      detail: "The microphone button uses the browser's own speech recognition. In Chrome and Edge the audio goes to Google or Microsoft to be turned into text; this agent never receives it. People are told this before their first use, and are asked not to dictate passwords, keys or personal data. To switch dictation off for everyone, set ui.voice.dictation: false in agent.yaml.",
    });
  }
  if (config.server.sso.enabled) {
    warnings.push({
      id: "sso-no-roles",
      level: "medium",
      title: "Everyone who can sign in has the same access",
      detail: `People on the allowed list (${[...config.server.sso.allowedDomains.map((item) => `@${item}`), ...config.server.sso.allowedEmails].join(", ")}) can start runs, approve, deploy and change settings. There are no roles yet. In Entra, turn on "Assignment required" for the application, so only the people you assign can reach the sign-in at all.`,
    });
  }
  if (!config.server.token && !config.server.sso.enabled) {
    warnings.push({
      id: "open-access",
      level: "high",
      title: "This server has no access token",
      detail: "Anyone who can reach this server's port can start runs, read tasks, logs and attached files, and use the agent's credentials to change Jira and your repositories. Set MOBILE_TRIGGER_TOKEN in backend/.env, and restart.",
    });
  }
  const envFile = path.join(config.paths.backendRoot, ".env");
  if (fs.existsSync(envFile) && readableByOthers(envFile)) {
    warnings.push({ id: "env-readable", level: "medium", title: "backend/.env can be read by other users of this machine", detail: "It holds your tokens. Restrict it: chmod 600 backend/.env." });
  }
  if (settings.secrets === "off") {
    warnings.push({ id: "secrets-off", level: "medium", title: "Secret checking is off", detail: "A key or password typed into a note, attached, or written in a Jira story would be sent to the model provider without a warning. Set security.secrets to confirm or block in the application's policy.yaml." });
  }
  for (const app of apps) {
    if (app.execution === "cloud") {
      warnings.push({ id: `cloud-${app.id}`, level: "medium", title: `${app.name} runs the agent in the cloud`, detail: "A cloud agent works on a copy of your repositories on the provider's servers. Use local execution for code that must not leave this machine." });
    }
    for (const environment of app.delivery.deploy.environments) {
      if (settings.sensitiveEnvironments.includes(environment.id.toLowerCase()) && !environment.requireApproval) {
        warnings.push({ id: `deploy-${app.id}-${environment.id}`, level: "high", title: `${app.name}: deploying to ${environment.label || environment.id} needs no approval`, detail: `A story with the right label would deploy to ${environment.label || environment.id} without a person approving it. Set requireApproval: true for it in application.yaml.` });
      }
    }
  }
  if (config.workflowConfig.tracker?.add_comments === true || config.workflowConfig.tracker?.live_progress === true) {
    warnings.push({ id: "tracker-visible", level: "info", title: "Reports and progress are posted on the Jira ticket", detail: "Everyone who can see the ticket can read the root cause report, the progress comment, and attached reports. Secret-like values are masked before they are posted, but check what a report says before sharing a ticket widely." });
  }
  warnings.push({
    id: "agent-reach",
    level: "info",
    title: "The agent can run shell commands and fetch web pages",
    detail: "To read code, run tests and look things up, the agent has a shell and web access, and it runs without asking each time. Anything it can read on this machine it could in principle send out, so keep secrets out of the repositories it works on and out of what you give it. A prompt injection in a ticket, a file, or a web page is the way this would go wrong.",
  });
  if (apps.some((app) => app.logs)) {
    warnings.push({ id: "logs-to-agent", level: "info", title: "Log lines are given to the agent", detail: "A bug investigation reads recent error lines from your logs. Tokens and card numbers are masked first, but names, emails and other personal data in a log line are not." });
  }
  warnings.sort((left, right) => rank[left.level] - rank[right.level]);

  const claude = config.accounts.some((account) => account.engine === "claude");
  const cursor = config.accounts.some((account) => account.engine === "cursor");
  const dataFlows: DataFlow[] = [
    ...(claude ? [{ id: "claude", label: "Claude (the agent)", leaves: true, goesTo: "Anthropic", what: "The story and its comments, your notes, every file you attach, the code and files the agent reads, command output, and log lines. Whatever the agent reads can be sent.", configured: true }] : []),
    ...(cursor ? [{ id: "cursor", label: "Cursor (second opinion)", leaves: true, goesTo: "Cursor and its model providers", what: "The pull request diff and the code around it, and what the reviewer reads. A cloud run copies the repository.", configured: true }] : []),
    { id: "jira", label: "Jira", leaves: true, goesTo: "Atlassian", what: "Comments, progress, root cause reports, attachments you add, and status changes. They are visible to everyone who can see the ticket.", configured: Boolean(env.JIRA_API_TOKEN?.trim()) },
    ...(apps.some((app) => app.scm?.provider === "bitbucket" || app.scm?.provider === "github")
      ? [{ id: "scm", label: "Bitbucket or GitHub", leaves: true, goesTo: "your source host", what: "Branches, commits, and pull request text. Never the agent's own tokens.", configured: true }]
      : []),
    ...(apps.some((app) => app.delivery.deploy.jenkins) ? [{ id: "jenkins", label: "Jenkins", leaves: false, goesTo: "your Jenkins", what: "A request to build and deploy a branch.", configured: Boolean(env.JENKINS_API_TOKEN?.trim()) }] : []),
    ...(apps.some((app) => app.logs?.provider === "datadog")
      ? [{ id: "datadog", label: "Datadog", leaves: false, goesTo: "Datadog", what: "A search query goes out; log lines come back and a bug investigation gives masked lines to the agent.", configured: Boolean(env.DD_API_KEY?.trim()) }]
      : []),
    ...(apps.some((app) => app.testManagement) ? [{ id: "xray", label: "Xray", leaves: true, goesTo: "Xray (Atlassian)", what: "Test case titles, steps, and results.", configured: Boolean(env.XRAY_CLIENT_ID?.trim()) }] : []),
  ];

  const safeguards = [
    { label: "Secrets are checked before they go out", detail: `Notes, the requirement, attached files, and Jira stories are scanned for keys, passwords, tokens and card numbers. Mode: ${settings.secrets}. A hit asks you to confirm, or refuses, and a Jira story with one is held back.` },
    { label: "Secret-like values are masked in what is kept", detail: "Log lines are masked before the agent sees them, and root cause reports are masked before they are saved and posted." },
    { label: "The agent does not get this tool's keys", detail: "The tracker, source host, Jenkins, Claude and Xray credentials are removed from the environment of the test suites, the services under test, and the data scripts. The code that runs there comes from the branch being tested." },
    ...(apps.some((app) => app.isolation?.mode === "worktree")
      ? [{ label: "Runs work on their own copy of the code", detail: "Each run works in its own worktree, not in your main checkout, so a run cannot leave changes in it." }]
      : []),
    { label: "The agent is told not to handle secrets", detail: "Its instructions say never to print, copy, log, commit or put a secret in code, tests or reports, and to report one it finds without repeating the value." },
    { label: "Read-only stages cannot edit files", detail: "Investigating a bug, impact analysis, test design and review run without the editing tools." },
    { label: "Keys are never sent to this page", detail: "The Guide shows only whether a key is set, never its value." },
    { label: "Approvals can be added, never removed, by a run", detail: "A label or flag cannot switch off an approval that an application or environment requires." },
  ];
  return { warnings, dataFlows, safeguards, secrets: { mode: settings.secrets, sensitiveEnvironments: settings.sensitiveEnvironments } };
}
