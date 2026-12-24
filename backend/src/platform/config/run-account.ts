import type { CliOptions } from "../../types.js";
import { applicationByProject } from "./application.js";
import type { AgentConfig } from "./index.js";

/** The account named by the last `--account=<id>` flag, or "" when the flags do not name one. */
export function accountFromArgs(args: string[] | undefined): string {
  const flag = [...(args ?? [])].reverse().find((arg) => arg.startsWith("--account="));
  return flag?.slice("--account=".length).trim() ?? "";
}

type AccountChoice = Pick<AgentConfig, "accounts" | "defaultAccountId" | "applications">;

/**
 * The account a run should use. An explicit choice other than the installation default is kept.
 * Otherwise a story uses the account its application names in intake.args, such as --account=personal.
 */
export function accountForRun(config: AccountChoice, options: Pick<CliOptions, "account" | "storyKeys" | "applicationId">): string | undefined {
  const requested = options.account?.trim().toLowerCase() ?? "";
  if (requested && requested !== config.defaultAccountId.trim().toLowerCase()) return options.account;
  const app = applicationOf(config, options);
  const named = accountFromArgs(app?.intake?.args);
  if (named && config.accounts.some((item) => item.id.toLowerCase() === named.toLowerCase())) return named;
  return options.account;
}

function applicationOf(config: AccountChoice, options: Pick<CliOptions, "storyKeys" | "applicationId">) {
  if (options.applicationId) {
    const named = config.applications.find((item) => item.enabled && item.id === options.applicationId);
    if (named) return named;
  }
  const key = options.storyKeys[0];
  if (!key) return undefined;
  try {
    return applicationByProject(config.applications, key);
  } catch {
    return undefined;
  }
}
