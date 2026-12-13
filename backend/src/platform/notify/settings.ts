export const notifyEvents = ["needs_approval", "completed", "failed", "quota", "review_done"] as const;
export type NotifyEvent = (typeof notifyEvents)[number];

export interface NotifySettings {
  /** A Teams Workflows ("Post to a channel when a webhook request is received") URL. Empty turns notifications off. */
  teamsWebhookUrl: string;
  /** Where the console is reached from the people who get the message, so each card can link to the run. */
  consoleUrl: string;
  events: NotifyEvent[];
  /** The least quota level that sends a message. */
  quotaLevel: "warn" | "critical" | "exhausted";
  /** Hours when nothing is sent one by one: it is held and sent as a single summary when they end. Null sends everything at once. */
  quietHours: QuietHours | null;
  /** Extra hosts a person may save an alert link for (a sovereign cloud, say). Microsoft's own are always allowed. */
  webhookHosts: string[];
}

export interface QuietHours {
  /** 24-hour local times. `from` later than `to` means overnight, such as 22:00 to 07:00. */
  from: string;
  to: string;
  timeZone: string;
  /** Events that are sent at once even in quiet hours. */
  urgent: NotifyEvent[];
}

export const noNotifications: NotifySettings = { teamsWebhookUrl: "", consoleUrl: "", events: [], quotaLevel: "critical", quietHours: null, webhookHosts: [] };

/** `notifications:` in agent.yaml. The URL itself is a secret, so the file names the environment variable that holds it. */
export function normalizeNotifications(raw: Record<string, unknown> | undefined, env: NodeJS.ProcessEnv = process.env, defaultTimeZone = "UTC"): NotifySettings {
  if (!raw || raw.enabled === false) return noNotifications;
  const where = "agent.yaml notifications";
  const variable = String(raw.teams_webhook_env ?? "").trim();
  if (variable && !/^[A-Z_][A-Z0-9_]*$/.test(variable)) throw new Error(`${where}.teams_webhook_env is "${variable}". Name an environment variable, such as TEAMS_WEBHOOK_URL.`);
  const url = variable ? String(env[variable] ?? "").trim() : "";
  if (url && !/^https:\/\//.test(url)) throw new Error(`${variable} must be an https URL.`);
  const given = Array.isArray(raw.events) ? raw.events.map((item) => String(item).trim().toLowerCase()) : [...notifyEvents];
  const unknown = given.filter((item) => !(notifyEvents as readonly string[]).includes(item));
  if (unknown.length) throw new Error(`${where}.events has "${unknown[0]}". Use ${notifyEvents.join(", ")}.`);
  const quotaLevel = String(raw.quota_level ?? "critical").trim().toLowerCase();
  if (quotaLevel !== "warn" && quotaLevel !== "critical" && quotaLevel !== "exhausted") throw new Error(`${where}.quota_level is "${quotaLevel}". Use warn, critical or exhausted.`);
  return { teamsWebhookUrl: url, consoleUrl: String(raw.console_url ?? "").trim().replace(/\/+$/, ""), events: given as NotifyEvent[], quotaLevel, quietHours: normalizeQuietHours(raw.quiet_hours as Record<string, unknown> | undefined, where, defaultTimeZone), webhookHosts: (Array.isArray(raw.webhook_hosts) ? raw.webhook_hosts : []).map((item) => String(item).trim().toLowerCase()).filter(Boolean) };
}

const time = /^([01]\d|2[0-3]):[0-5]\d$/;

function normalizeQuietHours(raw: Record<string, unknown> | undefined, where: string, defaultTimeZone: string): QuietHours | null {
  if (!raw || raw.enabled === false) return null;
  const from = String(raw.from ?? "").trim();
  const to = String(raw.to ?? "").trim();
  if (!time.test(from) || !time.test(to)) throw new Error(`${where}.quiet_hours needs from and to as 24-hour times, such as from: "22:00" and to: "07:00".`);
  if (from === to) throw new Error(`${where}.quiet_hours.from and to are the same time, which leaves no quiet period.`);
  const timeZone = String(raw.timezone ?? defaultTimeZone).trim();
  try {
    new Intl.DateTimeFormat("en", { timeZone });
  } catch {
    throw new Error(`${where}.quiet_hours.timezone is "${timeZone}", which is not a time zone. Use a name such as Asia/Kolkata.`);
  }
  const urgent = (Array.isArray(raw.urgent) ? raw.urgent.map((item) => String(item).trim().toLowerCase()) : []) as string[];
  const bad = urgent.find((item) => !(notifyEvents as readonly string[]).includes(item));
  if (bad) throw new Error(`${where}.quiet_hours.urgent has "${bad}". Use ${notifyEvents.join(", ")}.`);
  return { from, to, timeZone, urgent: urgent as NotifyEvent[] };
}
