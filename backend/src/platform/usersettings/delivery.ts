import fs from "node:fs";
import path from "node:path";

import { teamsCard } from "../notify/cards.js";
import type { Message } from "../notify/cards.js";
import type { Channel } from "../notify/notifier.js";
import { inQuietHours, summaryMessage } from "../notify/quiet.js";
import { unseal } from "./crypto.js";
import type { UserSettingsStore } from "./store.js";
import type { UserSettings } from "./types.js";
import { webhookProblem } from "./validate.js";

type Post = (url: string, body: unknown) => Promise<{ ok: boolean; status: number }>;

const rank = { warn: 1, critical: 2, exhausted: 3 } as const;

const defaultPost: Post = async (url, body) => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000), redirect: "error" });
  return { ok: response.ok, status: response.status };
};

export interface UserAlertsOptions {
  store: UserSettingsStore;
  /** Null when the server has no key: then no personal link can have been saved, and nothing is sent. */
  key: Buffer | null;
  product: string;
  consoleUrl: string;
  extraHosts?: string[];
  /** Where messages held for someone's quiet hours are kept. */
  heldFile?: string;
  post?: Post;
  log?: (line: string) => void;
}

/**
 * Sends each person the alerts they chose, to their own Teams link: what they started or asked for (or everything, if they chose
 * that), only the kinds they picked, and held for their own quiet hours as one summary. One person's bad link never stops another's.
 */
export class UserAlerts implements Channel {
  readonly name = "Personal alerts";
  readonly selfScheduled = true;
  private users: UserSettings[] = [];
  private readonly post: Post;
  private readonly log: (line: string) => void;
  private held: Record<string, Message[]> = {};

  constructor(private readonly options: UserAlertsOptions) {
    this.post = options.post ?? defaultPost;
    this.log = options.log ?? (() => undefined);
    try {
      if (options.heldFile) this.held = JSON.parse(fs.readFileSync(options.heldFile, "utf8")) as Record<string, Message[]>;
    } catch {
      this.held = {};
    }
  }

  /** Reads everyone's choices again. Called at start-up, then every half minute, so a change takes effect without a restart. */
  async refresh() {
    this.users = (await this.options.store.list()).filter((user) => user.alerts.teamsWebhookSealed);
  }

  private saveHeld() {
    if (!this.options.heldFile) return;
    try {
      fs.mkdirSync(path.dirname(this.options.heldFile), { recursive: true });
      fs.writeFileSync(this.options.heldFile, JSON.stringify(this.held), { mode: 0o600 });
    } catch {
      // Held in memory until the next write works.
    }
  }

  wants(event: Message["event"]) {
    return this.options.key !== null && this.users.some((user) => user.alerts.events.includes(event));
  }

  /** Whether this person should hear about this message: the kind, whose it is, and for quota how serious. */
  static receives(user: UserSettings, message: Message): boolean {
    const alerts = user.alerts;
    if (!alerts.events.includes(message.event)) return false;
    if (message.event === "quota") return rank[message.level ?? "critical"] >= rank[alerts.quotaLevel];
    return alerts.scope === "all" || (message.owner !== undefined && message.owner.toLowerCase() === user.userId.toLowerCase());
  }

  private url(user: UserSettings): string | null {
    if (!user.alerts.teamsWebhookSealed || !this.options.key) return null;
    const url = unseal(user.alerts.teamsWebhookSealed, this.options.key);
    // Checked again here: whatever is in the database, a link that is not Microsoft's is never posted to.
    if (!url || webhookProblem(url, this.options.extraHosts)) return null;
    return url;
  }

  private async deliver(user: UserSettings, message: Message) {
    const url = this.url(user);
    if (!url) throw new Error("the saved link cannot be used");
    const result = await this.post(url, teamsCard(message, this.options.product, this.options.consoleUrl));
    if (!result.ok) throw new Error(`Teams answered HTTP ${result.status}`);
  }

  async send(message: Message, now = new Date()) {
    for (const user of this.users) {
      if (!UserAlerts.receives(user, message)) continue;
      const quiet = user.alerts.quietHours;
      if (quiet && !quiet.urgent.includes(message.event) && inQuietHours(now, quiet)) {
        this.held[user.userId] = [...(this.held[user.userId] ?? []), message].slice(-100);
        this.saveHeld();
        continue;
      }
      await this.deliver(user, message).catch((error) => this.log(`Alert to ${user.userId} failed: ${error instanceof Error ? error.message : String(error)}`));
    }
  }

  /** Sends each person whose quiet hours have ended what was held for them, as one summary. */
  async flush(now = new Date()) {
    for (const user of this.users) {
      const items = this.held[user.userId];
      if (!items?.length) continue;
      const quiet = user.alerts.quietHours;
      if (quiet && inQuietHours(now, quiet)) continue;
      try {
        await this.deliver(user, summaryMessage(items, this.options.consoleUrl));
        delete this.held[user.userId];
        this.saveHeld();
      } catch (error) {
        this.log(`Summary to ${user.userId} failed, will try again: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  /** The "send me a test" button: one card to this person's own link, and what happened. */
  async test(userId: string): Promise<{ ok: boolean; message: string }> {
    const user = await this.options.store.get(userId);
    if (!user?.alerts.teamsWebhookSealed) return { ok: false, message: "No alert link is saved yet." };
    if (!this.options.key) return { ok: false, message: "This server has no key to read saved links with." };
    try {
      await this.deliver(user, { event: "completed", tone: "good", title: "Test message", text: "If you can read this, the agent can reach you here.", link: "#settings" });
      return { ok: true, message: "Sent. Check Teams." };
    } catch (error) {
      return { ok: false, message: `It did not go through: ${error instanceof Error ? error.message : String(error)}.` };
    }
  }
}
