import { notifyEvents, type NotifyEvent, type QuietHours } from "../notify/settings.js";
import { seal } from "./crypto.js";
import type { UserAlerts } from "./types.js";

/** Hosts a Teams Workflows or incoming webhook URL lives on. Anything else is refused, so a saved link can never point inside the network. */
const microsoftHosts = /(^|\.)(logic\.azure\.com|webhook\.office\.com|powerplatform\.com|office\.com)$/;

/** Why a URL cannot be used as a personal alert link, or null if it can. */
export function webhookProblem(url: string, extraHosts: string[] = []): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "That is not a web address.";
  }
  if (parsed.protocol !== "https:") return "The link must start with https://.";
  if (parsed.username || parsed.password) return "The link must not contain a user name or password.";
  if (parsed.port && parsed.port !== "443") return "The link must use the normal secure port.";
  const host = parsed.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(":")) return "Use the link Teams gave you, not an IP address.";
  if (!microsoftHosts.test(host) && !extraHosts.includes(host)) return "That does not look like a Teams Workflows link. It should come from Teams (Workflows > Post to a chat or channel when a webhook request is received).";
  return null;
}

const levels = ["warn", "critical", "exhausted"] as const;
const time = /^([01]\d|2[0-3]):[0-5]\d$/;

export interface AlertsInput {
  events?: unknown;
  scope?: unknown;
  quotaLevel?: unknown;
  quietHours?: unknown;
  /** A new link to save; null removes the saved one; absent keeps it. */
  teamsWebhookUrl?: unknown;
}

/**
 * Checks what a person sent and returns their alerts with it applied. A mistake is an error that says what to change, so a
 * typo cannot quietly turn alerts off. A link is only stored sealed, and only when the server has a key to seal it with.
 */
export function applyAlertsInput(current: UserAlerts, input: AlertsInput, options: { key: Buffer | null; extraHosts?: string[] }): UserAlerts {
  const next: UserAlerts = { ...current };
  if (input.events !== undefined) {
    if (!Array.isArray(input.events)) throw new Error("Choose which events to hear about.");
    const events = input.events.map((item) => String(item).toLowerCase());
    const bad = events.find((item) => !(notifyEvents as readonly string[]).includes(item));
    if (bad) throw new Error(`"${bad}" is not an event. Use ${notifyEvents.join(", ")}.`);
    next.events = [...new Set(events)] as NotifyEvent[];
  }
  if (input.scope !== undefined) {
    if (input.scope !== "mine" && input.scope !== "all") throw new Error('Scope is "mine" or "all".');
    next.scope = input.scope;
  }
  if (input.quotaLevel !== undefined) {
    if (!(levels as readonly unknown[]).includes(input.quotaLevel)) throw new Error("The quota level is warn, critical or exhausted.");
    next.quotaLevel = input.quotaLevel as UserAlerts["quotaLevel"];
  }
  if (input.quietHours !== undefined) {
    if (input.quietHours === null) next.quietHours = null;
    else {
      const raw = input.quietHours as Record<string, unknown>;
      const from = String(raw.from ?? "");
      const to = String(raw.to ?? "");
      if (!time.test(from) || !time.test(to)) throw new Error('Quiet hours need a start and an end as 24-hour times, such as 22:00 and 07:00.');
      if (from === to) throw new Error("Quiet hours that start and end at the same time leave no quiet period.");
      const timeZone = String(raw.timeZone ?? "").trim();
      try {
        new Intl.DateTimeFormat("en", { timeZone });
      } catch {
        throw new Error("Pick a time zone from the list.");
      }
      const urgent = (Array.isArray(raw.urgent) ? raw.urgent.map((item) => String(item).toLowerCase()) : []) as string[];
      const bad = urgent.find((item) => !(notifyEvents as readonly string[]).includes(item));
      if (bad) throw new Error(`"${bad}" is not an event.`);
      next.quietHours = { from, to, timeZone, urgent: urgent as NotifyEvent[] } satisfies QuietHours;
    }
  }
  if (input.teamsWebhookUrl !== undefined) {
    if (input.teamsWebhookUrl === null || input.teamsWebhookUrl === "") delete next.teamsWebhookSealed;
    else {
      const url = String(input.teamsWebhookUrl).trim();
      const problem = webhookProblem(url, options.extraHosts);
      if (problem) throw new Error(problem);
      if (!options.key) throw new Error("This server has no key to keep a link safely (SETTINGS_ENCRYPTION_KEY), so it will not store one. Ask whoever runs the agent to set it.");
      next.teamsWebhookSealed = seal(url, options.key);
    }
  }
  return next;
}
