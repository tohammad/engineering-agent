import type { NotifyEvent, QuietHours } from "../notify/settings.js";

/** What one person chose about the alerts sent to them. */
export interface UserAlerts {
  /** Their own Teams Workflows URL, sealed with the settings key. It is never sent back to the browser. */
  teamsWebhookSealed?: string;
  /** Which kinds of thing they hear about. */
  events: NotifyEvent[];
  /** What they hear about: only what they started or asked for, or everything the agent does. */
  scope: "mine" | "all";
  /** The least quota level that reaches them. */
  quotaLevel: "warn" | "critical" | "exhausted";
  quietHours: QuietHours | null;
}

/** An account a person signs in as when they run browser tests against an environment. The password is sealed and never sent back. */
export interface QaAccount {
  email: string;
  passwordSealed: string;
  /** The secret an authenticator app was enrolled with, for an account that asks for a one-time code. Sealed like the password. */
  totpSecretSealed?: string;
  updatedAt: string;
}

export interface UserSettings {
  /** The signed-in identity: an email under single sign-on. */
  userId: string;
  updatedAt: string;
  alerts: UserAlerts;
  /** Test accounts by "<environment>:<role>". */
  qa?: { accounts: Record<string, QaAccount> };
}

export const defaultAlerts: UserAlerts = { events: ["needs_approval", "failed", "completed", "review_done"], scope: "mine", quotaLevel: "critical", quietHours: null };

/** What the browser gets: everything except the secret itself. */
export interface PublicAlerts {
  events: NotifyEvent[];
  scope: "mine" | "all";
  quotaLevel: "warn" | "critical" | "exhausted";
  quietHours: QuietHours | null;
  /** Whether a personal alert link is saved, and the host it points to, never the link. */
  webhook: { saved: boolean; host?: string };
}
