import fs from "node:fs";
import path from "node:path";

import type { Message } from "./cards.js";
import type { QuietHours } from "./settings.js";

/** Whether `now` falls in the quiet hours, in their own time zone, including a period that crosses midnight. */
export function inQuietHours(now: Date, quiet: QuietHours): boolean {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: quiet.timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((part) => [part.type, part.value]));
  const local = `${parts.hour}:${parts.minute}`;
  return quiet.from < quiet.to ? local >= quiet.from && local < quiet.to : local >= quiet.from || local < quiet.to;
}

const rank: Record<Message["event"], number> = { needs_approval: 0, failed: 1, review_done: 2, quota: 3, completed: 4 };

/**
 * Everything that was held, as one card: what needs the person first, then what failed, then the rest. A thing that happened
 * twice (the same title) is listed once.
 */
export function summaryMessage(held: Message[], consoleUrl = ""): Message {
  const unique = held.filter((message, index) => held.findIndex((other) => other.title === message.title) === index).sort((a, b) => rank[a.event] - rank[b.event]);
  const count = (event: Message["event"]) => unique.filter((message) => message.event === event).length;
  const needs = count("needs_approval");
  const failed = count("failed");
  const shown = unique.slice(0, 12);
  const facts = [
    ...(needs ? [{ title: "Need you", value: String(needs) }] : []),
    ...(failed ? [{ title: "Failed", value: String(failed) }] : []),
    ...(count("completed") ? [{ title: "Finished", value: String(count("completed")) }] : []),
    ...(count("review_done") ? [{ title: "Reviews done", value: String(count("review_done")) }] : []),
    ...(count("quota") ? [{ title: "Quota warnings", value: String(count("quota")) }] : []),
  ];
  return {
    event: needs ? "needs_approval" : failed ? "failed" : "completed",
    tone: needs || failed ? "attention" : "good",
    title: `While you were away: ${unique.length} update${unique.length === 1 ? "" : "s"}`,
    text: [...shown.map((message) => `• ${message.title}`), ...(unique.length > shown.length ? [`…and ${unique.length - shown.length} more`] : []), ...(consoleUrl ? [] : [])].join("\n"),
    facts,
    link: "#tasks",
  };
}

interface Held {
  at: string;
  message: Message;
}

/** The messages waiting for the quiet hours to end. Kept in a file, so a restart overnight does not lose them. */
export class HeldMessages {
  constructor(private readonly file: string | undefined) {}

  private read(): Held[] {
    if (!this.file) return this.memory;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8")) as Held[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private memory: Held[] = [];

  private write(items: Held[]) {
    if (!this.file) {
      this.memory = items;
      return;
    }
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(items), { mode: 0o600 });
    } catch {
      this.memory = items;
    }
  }

  add(message: Message, at = new Date()) {
    // A bound, so a long quiet spell cannot grow the file without end.
    this.write([...this.read(), { at: at.toISOString(), message }].slice(-200));
  }

  all(): Message[] {
    return this.read().map((item) => item.message);
  }

  clear() {
    this.write([]);
  }
}
