import fs from "node:fs";
import path from "node:path";
import type { AccountPlan } from "../usage/types.js";
import type { AgentConfig } from "./index.js";
import { actorEnv, isIsolated, missingKey } from "../usercredentials/actor.js";

export type AgentEngine = "cursor" | "claude";

export interface AgentAccount {
  id: string;
  email: string;
  apiKeyEnv: string;
  engine: AgentEngine;
  /** What the account may use: its plan name and the limits to warn against. Absent when none are declared. */
  usagePlan?: AccountPlan;
}

type AccountConfig = Pick<AgentConfig, "accounts" | "defaultAccountId" | "paths">;

/** Holds the account chosen with `npm run account -- <id>`. */
export function accountFile(config: Pick<AgentConfig, "paths">) {
  return path.join(config.paths.backendRoot, ".active-account");
}

export function resolveAccount(config: AccountConfig, override?: string): AgentAccount {
  const requested = (override || readSavedAccount(config) || config.defaultAccountId).trim().toLowerCase();
  const account = config.accounts.find((item) => item.id === requested);
  if (!account) {
    const known = config.accounts.map((item) => item.id).join(", ");
    throw new Error(known ? `Unknown agent account "${requested}". Use ${known}.` : "No agent accounts are configured in config/accounts.yaml.");
  }
  return account;
}

/** Token from `claude setup-token`. A Claude account uses it when its API key is empty, so runs bill the Claude subscription. */
export const claudeOAuthTokenEnv = "CLAUDE_CODE_OAUTH_TOKEN";

export interface AccountCredential {
  /** The environment variable the engine receives the value as. */
  variable: string;
  value: string;
  /** Shown in logs and the console, such as "API key" or "Claude subscription". */
  label: string;
}

/** The account's API key; for a Claude account without one, the Claude subscription token. */
export function accountCredential(account: AgentAccount, env: NodeJS.ProcessEnv = actorEnv()): AccountCredential {
  const key = env[account.apiKeyEnv]?.trim();
  if (key) return { variable: account.engine === "claude" ? "ANTHROPIC_API_KEY" : account.apiKeyEnv, value: key, label: "API key" };
  if (account.engine === "claude") {
    const token = env[claudeOAuthTokenEnv]?.trim();
    if (token) return { variable: claudeOAuthTokenEnv, value: token, label: "Claude subscription" };
    if (isIsolated()) throw missingKey("Claude");
    throw new Error(
      `Missing ${account.apiKeyEnv} for ${account.id} (${account.email}). Add an Anthropic API key to backend/.env, or run claude setup-token and set ${claudeOAuthTokenEnv} to use your Claude subscription.`
    );
  }
  if (isIsolated()) throw missingKey("Cursor");
  throw new Error(`Missing ${account.apiKeyEnv} for ${account.id} (${account.email}). Add that Cursor API key to backend/.env, then run npm run account -- ${account.id}.`);
}

/** How an account's use is paid for. "api" is billed per token to an API account; "subscription" is part of a Claude plan and has no separate bill. */
export interface AccountBilling {
  mode: "api" | "subscription" | "none";
  /** Short words for a badge. */
  label: string;
  /** One sentence for a person who is about to spend. */
  note: string;
  /** True when each run is billed on its own, so a person should know before starting one. */
  separateBilling: boolean;
}

export function accountBilling(account: AgentAccount, env: NodeJS.ProcessEnv = actorEnv()): AccountBilling {
  let credential: AccountCredential | undefined;
  try {
    credential = accountCredential(account, env);
  } catch {
    credential = undefined;
  }
  if (!credential) return { mode: "none", label: "No credential", note: `No credential is set for ${account.id}, so it cannot run.`, separateBilling: false };
  if (credential.label === "Claude subscription") return { mode: "subscription", label: "Claude subscription", note: "Part of your Claude subscription: no separate bill. Your plan's own limits apply.", separateBilling: false };
  return { mode: "api", label: account.engine === "cursor" ? "Cursor API key" : "Paid API", note: account.engine === "cursor" ? "Billed to the Cursor account behind the API key." : "Billed per token to your Anthropic API account. This is a separate bill from any Claude subscription.", separateBilling: true };
}

/** The credential's label, or "" when the account has none yet. */
export function credentialLabel(account: AgentAccount, env: NodeJS.ProcessEnv = actorEnv()) {
  try {
    return accountCredential(account, env).label;
  } catch {
    return "";
  }
}

export function saveActiveAccount(config: AccountConfig, id: string) {
  const account = resolveAccount(config, id);
  fs.writeFileSync(accountFile(config), `${account.id}\n`);
  return account;
}

export function formatAccount(account: AgentAccount) {
  return `${account.id} (${account.engine}, ${account.email})`;
}

export function formatAccountList(config: AccountConfig, activeId: string) {
  return config.accounts
    .map((account) => `${account.id === activeId ? "*" : " "} ${account.id.padEnd(10)} ${account.engine.padEnd(7)} ${account.email}`)
    .join("\n");
}

function readSavedAccount(config: AccountConfig) {
  // .cursor-account is the earlier name of the same file.
  for (const file of [accountFile(config), path.join(config.paths.backendRoot, ".cursor-account")]) {
    if (fs.existsSync(file)) return fs.readFileSync(file, "utf8").trim();
  }
  return "";
}
