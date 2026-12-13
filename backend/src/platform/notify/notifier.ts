import { Message, teamsCard } from "./cards.js";
import { HeldMessages, inQuietHours, summaryMessage } from "./quiet.js";
import { NotifySettings, noNotifications } from "./settings.js";

/** Somewhere a message can be sent: Teams, WhatsApp. Each decides which events it wants. */
export interface Channel {
  name: string;
  wants(event: Message["event"]): boolean;
  send(message: Message): Promise<void>;
  /** The channel keeps its own quiet hours (each person has theirs), so the installation's do not hold what it is sent. */
  selfScheduled?: boolean;
}

/**
 * Sends messages to the channels that want them. It never gets in the way: a failed send is logged and forgotten, one channel
 * failing does not stop another, and the same message is not sent twice within an hour.
 */
export class Notifier {
  private settings: NotifySettings = noNotifications;
  private product = "Engineering Agent";
  private readonly channels = new Map<string, Channel>();
  private readonly recent = new Map<string, number>();
  private held = new HeldMessages(undefined);
  log: (message: string) => void = (message) => console.error(message);
  /** Replaced in tests. */
  post: (url: string, body: unknown) => Promise<{ ok: boolean; status: number }> = async (url, body) => {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    return { ok: response.ok, status: response.status };
  };

  /** `heldFile` is where messages held for the quiet hours are kept, so a restart does not lose them. */
  configure(settings: NotifySettings, product: string, heldFile?: string) {
    this.settings = settings;
    this.product = product;
    this.held = new HeldMessages(heldFile);
  }

  /** Adds (or replaces) a channel. */
  addChannel(channel: Channel) {
    this.channels.set(channel.name, channel);
  }

  get enabled() {
    return Boolean(this.settings.teamsWebhookUrl) || this.channels.size > 0;
  }

  wants(event: Message["event"]) {
    return (Boolean(this.settings.teamsWebhookUrl) && this.settings.events.includes(event)) || [...this.channels.values()].some((channel) => channel.wants(event));
  }

  private async teams(message: Message) {
    if (!this.settings.teamsWebhookUrl || !this.settings.events.includes(message.event)) return;
    const result = await this.post(this.settings.teamsWebhookUrl, teamsCard(message, this.product, this.settings.consoleUrl));
    if (!result.ok) throw new Error(`Teams did not accept the notification "${message.title}" (HTTP ${result.status}).`);
  }

  /**
   * Sends one message. `key` identifies the thing it is about, so a repeat is dropped. In quiet hours it is held for the summary
   * instead (unless its event is urgent). Returns whether it was sent or held.
   */
  async send(message: Message, key = `${message.event}:${message.title}`, now = Date.now()): Promise<boolean> {
    if (!this.wants(message.event)) return false;
    const last = this.recent.get(key);
    if (last !== undefined && now - last < 3_600_000) return false;
    this.recent.set(key, now);
    const quiet = this.settings.quietHours;
    if (quiet && !quiet.urgent.includes(message.event) && inQuietHours(new Date(now), quiet)) {
      this.held.add(message, new Date(now));
      // People's own alerts follow their own quiet hours, not the installation's.
      await this.deliver(message, key, "self");
      return true;
    }
    return this.deliver(message, key, "all");
  }

  /** When the quiet hours have ended, sends everything that was held as one summary. Returns how many it covered. */
  async flushHeld(now = new Date()): Promise<number> {
    const quiet = this.settings.quietHours;
    if (!quiet || inQuietHours(now, quiet)) return 0;
    const items = this.held.all();
    if (items.length === 0) return 0;
    const delivered = await this.deliver(summaryMessage(items, this.settings.consoleUrl), `summary:${now.getTime()}`, "installation");
    // Kept if nothing got it, so the next minute tries again.
    if (delivered) this.held.clear();
    return delivered ? items.length : 0;
  }

  private async deliver(message: Message, key: string, to: "all" | "self" | "installation"): Promise<boolean> {
    const channels = [...this.channels.values()].filter((channel) => channel.wants(message.event) && (to === "all" || (to === "self") === Boolean(channel.selfScheduled)));
    const sends: Array<[string, Promise<void>]> = [...(to === "self" ? [] : [["Teams", this.teams(message)] as [string, Promise<void>]]), ...channels.map((channel): [string, Promise<void>] => [channel.name, channel.send(message)])];
    const results = await Promise.allSettled(sends.map(([, promise]) => promise));
    let delivered = false;
    results.forEach((result, index) => {
      if (result.status === "fulfilled") {
        if (sends[index][0] !== "Teams" || this.settings.teamsWebhookUrl) delivered = true;
      } else this.log(`Could not send the notification "${message.title}" to ${sends[index][0]}: ${result.reason instanceof Error ? result.reason.message : String(result.reason)}`);
    });
    if (!delivered) this.recent.delete(key);
    return delivered;
  }

  /** For the "send a test" command: sends regardless of the event list and says what happened. */
  async test(): Promise<string> {
    if (!this.enabled) return "No Teams webhook is set. Name the variable in agent.yaml notifications.teams_webhook_env and set it in backend/.env.";
    const message: Message = { event: "completed", tone: "good", title: "Test message", text: "If you can read this, the agent can reach your channel.", link: "#tasks" };
    const lines: string[] = [];
    if (this.settings.teamsWebhookUrl) {
      try {
        const result = await this.post(this.settings.teamsWebhookUrl, teamsCard(message, this.product, this.settings.consoleUrl));
        lines.push(result.ok ? "Teams: sent. Check the channel." : `Teams answered HTTP ${result.status}. Check the workflow's URL and that it is turned on.`);
      } catch (error) {
        lines.push(`Teams: could not reach it: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    for (const channel of this.channels.values()) {
      try {
        await channel.send(message);
        lines.push(`${channel.name}: sent.`);
      } catch (error) {
        lines.push(`${channel.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return lines.join("\n");
  }
}

export const notifier = new Notifier();
