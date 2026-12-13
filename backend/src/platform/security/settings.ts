import type { Application } from "../../types.js";
import type { ExtraPattern } from "./secrets.js";

/**
 * confirm: a person must say to send it anyway (a Jira story with a secret is held back, as nobody can be asked). block: never sent.
 * mask: it is not a reason to stop: secrets and personal data are replaced by stand-ins before anything reaches the agent (platform/privacy), and the
 * run goes on. off: not checked here (the masking in platform/privacy still applies).
 */
export type SecretsMode = "confirm" | "block" | "mask" | "off";

/** Whether a secret found in what is about to be sent is a reason to refuse it. Under mask and off it is not: the masking handles it. */
export const refusesSecrets = (mode: SecretsMode) => mode === "confirm" || mode === "block";

export interface SecuritySettings {
  secrets: SecretsMode;
  extraPatterns: ExtraPattern[];
  /** Environments where a deploy or a test deserves a warning, by id. */
  sensitiveEnvironments: string[];
}

export const defaultSecurity: SecuritySettings = { secrets: "confirm", extraPatterns: [], sensitiveEnvironments: ["prod", "production"] };

const strictness: Record<SecretsMode, number> = { off: 0, mask: 1, confirm: 2, block: 3 };

/** The settings of one application, or of every enabled one together (the strictest mode, all patterns) when none is named. */
export function securityFor(applications: Application[], applicationId?: string): SecuritySettings {
  const chosen = applicationId ? applications.filter((app) => app.id === applicationId) : applications.filter((app) => app.enabled);
  const settings = chosen.map((app) => app.policy?.security ?? defaultSecurity);
  if (settings.length === 0) return defaultSecurity;
  return {
    secrets: settings.reduce<SecretsMode>((mode, item) => (strictness[item.secrets] > strictness[mode] ? item.secrets : mode), "off"),
    extraPatterns: settings.flatMap((item) => item.extraPatterns),
    sensitiveEnvironments: [...new Set(settings.flatMap((item) => item.sensitiveEnvironments.map((name) => name.toLowerCase())))],
  };
}
