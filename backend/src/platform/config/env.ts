import fs from "node:fs";
import path from "node:path";
import { backendRoot } from "./paths.js";

export function loadEnv(dir = backendRoot) {
  const file = path.join(dir, ".env");
  if (!fs.existsSync(file)) return;

  for (const rawLine of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function requireEnv(names: string[], env: NodeJS.ProcessEnv = process.env) {
  const missing = names.filter((name) => !env[name]?.trim());
  if (missing.length > 0) {
    throw new Error(`Missing environment: ${missing.join(", ")}. Copy backend/.env.example to backend/.env.`);
  }
}

export function envFlag(env: NodeJS.ProcessEnv, name: string) {
  const value = env[name]?.trim();
  if (!value) return undefined;
  return /^(1|true|yes)$/i.test(value);
}

/** Replaces ${NAME} and ${NAME:-fallback} in every string of a parsed YAML value. */
export function interpolate<T>(value: T, env: NodeJS.ProcessEnv = process.env): T {
  if (typeof value === "string") {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name: string, fallback?: string) => {
      const current = env[name];
      return current !== undefined && current !== "" ? current : fallback ?? "";
    }) as T;
  }
  if (Array.isArray(value)) return value.map((item) => interpolate(item, env)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, interpolate(item, env)])) as T;
  }
  return value;
}

/** Variables that let a process act as the orchestrator in Jira, source control, Jenkins, or this server's own API. */
const serviceSecret = /^(JIRA_API_TOKEN|BITBUCKET_API_TOKEN|BITBUCKET_APP_PASSWORD|GITHUB_TOKEN|GITLAB_TOKEN|JENKINS_API_TOKEN|JENKINS_TOKEN|JIRA_WEBHOOK_SECRET|MOBILE_TRIGGER_TOKEN|CURSOR_API_KEY\w*|WHATSAPP_\w+|TEAMS_\w+|OPENAI_API_KEY|SETTINGS_ENCRYPTION_KEY|SANDBOX_\w+|TESTSTACK_\w+|CONSOLE_KAFKA_\w+|TEST_SEED_SOURCE_URL|HEDERA_\w+|LOCAL_\w+_(EMAIL|PASSWORD))$/;

/**
 * The environment for something that runs code on the orchestrator's behalf, such as the coding agent or a repository's
 * setup commands. The orchestrator keeps the tokens for the tracker, source control, and Jenkins, so those never reach it.
 */
export function withoutServiceSecrets(env: NodeJS.ProcessEnv = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !serviceSecret.test(name)));
}

/** Credentials of this tool's own that a test, a service under test, or a data script has no use for. */
const toolSecret = /^(ANTHROPIC_API_KEY|CLAUDE_CODE_OAUTH_TOKEN|XRAY_CLIENT_ID|XRAY_CLIENT_SECRET|TEST_MONGODB_URL)$/;

/** This server's own settings. A service that listens on PORT would otherwise take the console's port. */
const ownSetting = /^(PORT|UI_PORT|AGENT_API_URL)$/;

/**
 * The environment for the suites, the services under test, and the test data steps. It is the orchestrator's own
 * environment without its tokens for the tracker, source control, Jenkins, Claude, and Xray, because the code that
 * runs here comes from the branch under test, and without its own server settings (PORT, UI_PORT, AGENT_API_URL).
 * Variables set to an empty string are dropped too: a program that reads its settings from the environment treats ""
 * as a value and loses its own default, which an unset variable would keep.
 */
export function childEnvironment(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(withoutServiceSecrets(env)).filter(([name, value]) => value !== "" && value !== undefined && !toolSecret.test(name) && !ownSetting.test(name)));
}
