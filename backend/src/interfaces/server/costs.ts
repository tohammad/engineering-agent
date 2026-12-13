import { AgentConfig } from "../../platform/config/index.js";
import { credentialLabel } from "../../platform/config/accounts.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

/**
 * free: no charge for using it. licensed: part of a paid product, no charge per call. metered: use is paid for or
 * counted against a plan. infrastructure: it starts real work on machines you pay for.
 */
export type CostLevel = "free" | "licensed" | "metered" | "infrastructure";

export interface CostItem {
  id: string;
  label: string;
  /** Whether this installation is set up to use it. */
  configured: boolean;
  level: CostLevel;
  summary: string;
  /** Warn the person before they use it. */
  warn: boolean;
}

/** What the engine knows about the cost of the tools it can use. An application can say otherwise in policy.yaml (costs:). */
interface Known {
  label: string;
  level: CostLevel;
  summary: string;
}

const known: Record<string, Known> = {
  jira: { label: "Jira", level: "free", summary: "API access is part of your Jira plan. It has rate limits, which the agent stays well under." },
  bitbucket: { label: "Bitbucket", level: "free", summary: "API access is part of your Bitbucket plan." },
  github: { label: "GitHub", level: "free", summary: "API access is part of your GitHub plan." },
  jenkins: { label: "Jenkins", level: "infrastructure", summary: "No licence cost for the API, but every deploy starts a real build and deploys to an environment, which uses your build agents and that environment's infrastructure." },
  xray: { label: "Xray", level: "licensed", summary: "Xray is a paid Jira app, licensed per user. API calls are not charged separately." },
  datadog: { label: "Datadog logs", level: "free", summary: "Creating and using the keys is free, and searching logs that are already indexed is not billed per search. The API has a rate limit. Logs kept only in an archive or cold tier may cost extra to read." },
  cloudwatch: { label: "AWS CloudWatch logs", level: "metered", summary: "AWS can charge for log queries, depending on how much data is scanned." },
  mongodb: { label: "Test database", level: "free", summary: "A local test database has no cost." },
};

const level = (value: unknown, fallback: CostLevel): CostLevel => (value === "free" || value === "licensed" || value === "metered" || value === "infrastructure" ? value : fallback);

/** The cost notes for this installation: the tools it is set up with, and what using each can cost. */
export function buildCosts(config: AgentConfig, env: NodeJS.ProcessEnv = actorEnv()): CostItem[] {
  const apps = config.applications.filter((app) => app.enabled);
  const overrides = Object.assign({}, ...apps.map((app) => app.policy?.costs ?? {})) as Record<string, { level?: string; summary?: string; warn?: boolean }>;
  const items: Array<Omit<CostItem, "warn"> & { warn?: boolean }> = [];

  const accounts = config.accounts;
  const claude = accounts.filter((account) => account.engine === "claude");
  const cursor = accounts.filter((account) => account.engine === "cursor");
  if (claude.length > 0) {
    const labels = [...new Set(claude.map((account) => credentialLabel(account, env)).filter(Boolean))];
    const subscription = labels.some((label) => /subscription/i.test(label));
    const apiKey = labels.some((label) => /api key/i.test(label));
    items.push({
      id: "claude",
      label: "Claude (the agent)",
      configured: labels.length > 0,
      level: "metered",
      summary: `${apiKey ? "An API key is billed per token by Anthropic. " : ""}${subscription ? "A subscription token uses your plan's usage limits, and heavy runs can reach them. " : ""}${labels.length === 0 ? "No Claude credential is set. " : ""}Every story, bug investigation, grooming and review is an agent session. The fast profile, review-off, and the urgent labels use less; controlled and strict review use more.`.trim(),
      warn: true,
    });
  }
  if (cursor.length > 0) {
    items.push({
      id: "cursor",
      label: "Cursor (second opinion)",
      configured: cursor.some((account) => Boolean(credentialLabel(account, env))),
      level: "metered",
      summary: "A review by the Cursor account uses that account's plan. A second opinion adds one session per review round.",
      warn: true,
    });
  }
  items.push({ id: "jira", label: known.jira.label, configured: Boolean(env.JIRA_API_TOKEN?.trim()), level: known.jira.level, summary: known.jira.summary });
  for (const app of apps) {
    const provider = (app.scm?.provider ?? "").toLowerCase();
    if ((provider === "bitbucket" || provider === "github") && !items.some((item) => item.id === provider)) {
      items.push({ id: provider, label: known[provider].label, configured: true, level: known[provider].level, summary: known[provider].summary });
    }
    if (app.delivery.deploy.jenkins && !items.some((item) => item.id === "jenkins")) {
      items.push({ id: "jenkins", label: known.jenkins.label, configured: Boolean(env.JENKINS_API_TOKEN?.trim()), level: known.jenkins.level, summary: known.jenkins.summary, warn: true });
    }
    if (app.testManagement && !items.some((item) => item.id === "xray")) {
      items.push({ id: "xray", label: known.xray.label, configured: Boolean(env.XRAY_CLIENT_ID?.trim()), level: known.xray.level, summary: known.xray.summary });
    }
    if (app.logs && !items.some((item) => item.id === app.logs!.provider)) {
      const id = app.logs.provider;
      items.push({ id, label: known[id].label, configured: id === "datadog" ? Boolean(env[app.logs.apiKeyEnv ?? "DD_API_KEY"]?.trim()) : Boolean(env.AWS_ACCESS_KEY_ID?.trim() || env.AWS_PROFILE?.trim()), level: known[id].level, summary: known[id].summary, warn: id === "cloudwatch" });
    }
    if (env.TEST_MONGODB_URL?.trim() && !items.some((item) => item.id === "mongodb")) {
      items.push({ id: "mongodb", label: known.mongodb.label, configured: true, level: known.mongodb.level, summary: known.mongodb.summary });
    }
  }
  return items.map((item) => {
    const own = overrides[item.id];
    const finalLevel = level(own?.level, item.level);
    return {
      ...item,
      level: finalLevel,
      summary: own?.summary?.trim() || item.summary,
      warn: typeof own?.warn === "boolean" ? own.warn : item.warn ?? (finalLevel === "metered" || finalLevel === "infrastructure"),
    };
  });
}
