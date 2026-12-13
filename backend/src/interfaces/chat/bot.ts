import crypto from "node:crypto";

import { RateLimiter } from "../../platform/security/ratelimit.js";
import { Command, helpText, parseCommand } from "./commands.js";

/** Someone allowed to talk to the agent in a chat: a phone number on WhatsApp, an account on Teams. */
export interface ChatPerson {
  /** What the chat uses to reach them, and what an incoming message says it is from. */
  id: string;
  name: string;
  role: "viewer" | "approver";
}

/** The settings of one chat service that the bot's rules read. */
export interface ChatSettings {
  people: ChatPerson[];
  /** The gates that may be approved from a chat. */
  approveGates: string[];
  consoleUrl: string;
}

export interface Inbound {
  /** The service's id for the message, so a retried delivery is handled once. */
  id: string;
  /** Who sent it: matches a `ChatPerson.id`. */
  from: string;
  name?: string;
  kind: "text" | "button" | "audio" | "other";
  text?: string;
  /** The id of the button that was tapped. */
  buttonId?: string;
  mediaId?: string;
}

export interface Button {
  id: string;
  title: string;
}

/** What the bot needs from a chat service to talk back. */
export interface ChatClient {
  sendText(to: string, text: string): Promise<unknown>;
  sendButtons(to: string, text: string, buttons: Button[]): Promise<unknown>;
  download?(mediaId: string): Promise<{ data: Uint8Array; mime: string }>;
}

export type Transcribe = (data: Uint8Array, mime: string) => Promise<string>;

/** Enough of a number or an account id to tell people apart in a record, not enough to identify them. */
export const masked = (id: string) => `…${id.slice(-4)}`;

export interface RunSummary {
  id: string;
  keys: string[];
  summary: string;
  status: "starting" | "running" | "awaiting" | "stopped" | "completed" | "paused";
  /** The gate it is waiting at, when it is waiting for an approval. */
  gate?: string;
  phase?: string;
  updatedAt: string;
  error?: string;
}

/** What the bot can do in the agent. The server supplies these; each one answers with the sentence to send back. */
export interface BotActions {
  runs(): Promise<RunSummary[]>;
  start(keys: string[], by: string): Promise<string>;
  approve(runId: string, by: string): Promise<string>;
  pause(runId: string, by: string): Promise<string>;
  /** `later` sends the person a message when the review is done. */
  review(ref: string, by: string, later: (text: string) => Promise<void>): Promise<string>;
  usage(): Promise<string>;
}

export interface BotContext {
  /** Names the service in log lines. */
  service?: string;
  settings: ChatSettings;
  client: ChatClient;
  actions: BotActions;
  keyPattern: RegExp;
  transcribe?: Transcribe;
  audit: (entry: Record<string, unknown>) => void;
  log?: (line: string) => void;
  now?: () => number;
}

interface Pending {
  from: string;
  command: Extract<Command, { type: "start" | "review" | "approve" }>;
  expires: number;
}

const gateWords: Record<string, string> = { gate_implementation: "implementation", gate_pr: "pull request", gate_merge: "merge", gate_deploy: "deploy" };
const statusWords: Record<RunSummary["status"], string> = { starting: "starting", running: "running", awaiting: "waiting for approval", stopped: "stopped on an error", completed: "finished", paused: "paused" };

/**
 * Talks to people in a chat (WhatsApp, Teams). Only numbers listed in the settings are answered, each with a role: a viewer can look, an approver
 * can also start, approve and pause. Anything that spends money, writes on a pull request or lets a run go on is confirmed with a tap first.
 */
export class ChatBot {
  private readonly seen = new Set<string>();
  private readonly pending = new Map<string, Pending>();
  /** A person (or a stolen phone, or a loop) cannot send more than this: it protects the quota and the audit record. */
  private readonly limiter = new RateLimiter(30, 10 * 60_000);
  private readonly told = new Set<string>();

  constructor(private readonly ctx: BotContext) {}

  private get now() {
    return this.ctx.now?.() ?? Date.now();
  }

  private person(phone: string): ChatPerson | undefined {
    return this.ctx.settings.people.find((item) => item.id === phone);
  }

  private link(path = "") {
    return this.ctx.settings.consoleUrl ? `${this.ctx.settings.consoleUrl}/${path}` : "";
  }

  async handle(message: Inbound): Promise<void> {
    if (this.seen.has(message.id)) return;
    this.seen.add(message.id);
    if (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value as string);
    const person = this.person(message.from);
    if (!person) {
      // Not answered at all: a stranger learns nothing, not even that this number is an agent.
      this.ctx.audit({ action: "ignored", phone: masked(message.from) });
      return;
    }
    if (!this.limiter.allow(person.id, this.now)) {
      if (!this.told.has(person.id)) {
        this.told.add(person.id);
        await this.ctx.client.sendText(person.id, "You are sending too fast. Try again in a few minutes.").catch(() => undefined);
      }
      return void this.ctx.audit({ action: "rate_limited", person: person.name });
    }
    this.told.delete(person.id);
    try {
      await this.dispatch(person, message);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.ctx.log?.(`${this.ctx.service ?? "Chat"} message from ${person.name} failed: ${message}`);
      // A refusal the agent made on purpose (a run already going, a limit used up) is worth saying; anything else is not shown.
      const status = (error as { status?: number }).status;
      await this.ctx.client.sendText(person.id, status && status < 500 ? message : "Something went wrong on my side. Try again in a moment.").catch(() => undefined);
    }
  }

  private async dispatch(person: ChatPerson, message: Inbound) {
    const reply = (text: string) => this.ctx.client.sendText(person.id, text);
    if (message.kind === "button") return this.button(person, message.buttonId ?? "");
    let text = message.text ?? "";
    if (message.kind === "audio") {
      if (!this.ctx.transcribe || !message.mediaId || !this.ctx.client.download) return void (await reply("Voice notes are not turned on. Type it instead, or send *help*."));
      const media = await this.ctx.client.download(message.mediaId);
      text = await this.ctx.transcribe(media.data, media.mime);
      if (!text) return void (await reply("I could not make out that voice note. Try again, or type it."));
      await reply(`I heard: “${text.slice(0, 300)}”`);
    } else if (message.kind === "other") {
      return void (await reply("I only read text and voice notes. Send *help* to see what I can do."));
    }
    if (text.length > 1000) return void (await reply("That is too long for me. Keep it to a command, or use the console."));
    await this.command(person, parseCommand(text, this.ctx.keyPattern));
  }

  private can(person: ChatPerson) {
    return person.role === "approver";
  }

  private async command(person: ChatPerson, command: Command) {
    const { actions, client } = this.ctx;
    const reply = (text: string) => client.sendText(person.id, text);
    const audit = (extra: Record<string, unknown> = {}) => this.ctx.audit({ person: person.name, phone: masked(person.id), action: command.type, ...extra });
    if (command.type === "help" || command.type === "unknown") return void (await reply(command.type === "help" ? helpText(this.can(person)) : `I did not understand that.\n\n${helpText(this.can(person))}`));
    if (command.type === "usage") return void (await reply(await actions.usage()));
    if (command.type === "status") {
      const runs = await actions.runs();
      const need = runs.filter((run) => run.status === "awaiting" || run.status === "stopped");
      const going = runs.filter((run) => run.status === "running" || run.status === "starting");
      const lines = [need.length ? `*Needs you (${need.length})*` : "Nothing needs you right now.", ...need.slice(0, 6).map((run) => `• ${run.keys.join(", ")}: ${run.status === "stopped" ? "stopped on an error" : `waiting for ${gateWords[run.gate ?? ""] ?? "approval"}`}`), ...(going.length ? ["", `*Running (${going.length})*`, ...going.slice(0, 6).map((run) => `• ${run.keys.join(", ")}${run.phase ? `: ${run.phase}` : ""}`)] : [])];
      return void (await reply(lines.join("\n")));
    }
    if (command.type === "details") {
      const run = findRun(await actions.runs(), command.key);
      if (!run) return void (await reply(`I do not have a run for ${command.key}.`));
      return void (await reply([`*${run.keys.join(", ")}*: ${statusWords[run.status]}`, run.summary, run.error ? `Error: ${run.error.slice(0, 300)}` : "", this.link("#tasks")].filter(Boolean).join("\n")));
    }
    if (!this.can(person)) {
      audit({ refused: true });
      return void (await reply("Your number can look but not start, approve or pause things. Ask an approver."));
    }
    if (command.type === "pause") {
      const run = findRun(await actions.runs(), command.key);
      if (!run) return void (await reply(`I do not have a run for ${command.key}.`));
      audit({ run: run.id });
      return void (await reply(await actions.pause(run.id, person.name)));
    }
    if (command.type === "approve") return this.askApprove(person, command, false);
    // Starting and reviewing spend tokens (and a review may be posted), so each is confirmed.
    const what = command.type === "start" ? `Start ${command.keys.join(", ")}? The agent will plan, write code and open a pull request. This uses your quota.` : `Review ${command.ref}? This uses your quota. Nothing is posted on the pull request.`;
    await this.confirm(person, command, `${what}\n${await actions.usage()}`, "Yes, go");
  }

  private async confirm(person: ChatPerson, command: Pending["command"], text: string, yes: string) {
    const token = crypto.randomBytes(8).toString("hex");
    this.pending.set(token, { from: person.id, command, expires: this.now + 10 * 60_000 });
    for (const [key, item] of this.pending) if (item.expires < this.now) this.pending.delete(key);
    await this.ctx.client.sendButtons(person.id, text, [{ id: `confirm:${token}`, title: yes }, { id: `cancel:${token}`, title: "Cancel" }]);
  }

  /** Approving checks that the run is really waiting, and that the gate is one the settings allow from a phone. */
  private async askApprove(person: ChatPerson, command: { type: "approve"; key: string }, direct: boolean) {
    const { client, actions, settings } = this.ctx;
    const run = findRun(await actions.runs(), command.key);
    if (!run) return void (await client.sendText(person.id, `I do not have a run for ${command.key}.`));
    if (run.status !== "awaiting" || !run.gate) return void (await client.sendText(person.id, `${run.keys.join(", ")} is ${statusWords[run.status]}, not waiting for an approval.`));
    if (!settings.approveGates.includes(run.gate)) {
      this.ctx.audit({ person: person.name, action: "approve", run: run.id, refused: "gate" });
      return void (await client.sendText(person.id, `The ${gateWords[run.gate] ?? "next"} approval has to be given in the console.${this.link("#tasks") ? `\n${this.link("#tasks")}` : ""}`));
    }
    if (direct) {
      this.ctx.audit({ person: person.name, phone: masked(person.id), action: "approve", run: run.id, gate: run.gate });
      return void (await client.sendText(person.id, await actions.approve(run.id, person.name)));
    }
    await this.confirm(person, { type: "approve", key: run.id }, `Approve the ${gateWords[run.gate] ?? "next"} step for ${run.keys.join(", ")}?`, "Yes, approve");
  }

  private async button(person: ChatPerson, id: string) {
    const { client, actions } = this.ctx;
    const [kind, value] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    if (kind === "details") return this.command(person, { type: "details", key: value });
    if (kind === "pause") return this.command(person, { type: "pause", key: value });
    if (kind === "approve") {
      if (!this.can(person)) return void (await client.sendText(person.id, "Your number can look but not approve. Ask an approver."));
      // The tap on the alert itself is the person's choice, so it is not asked again.
      return this.askApprove(person, { type: "approve", key: value }, true);
    }
    if (kind === "cancel") {
      if (this.pending.get(value)?.from === person.id) this.pending.delete(value);
      return void (await client.sendText(person.id, "Cancelled."));
    }
    if (kind !== "confirm") return void (await client.sendText(person.id, "I did not understand that button."));
    const pending = this.pending.get(value);
    // Someone else's tap neither confirms it nor cancels it: it stays for the person it was asked of.
    if (pending && pending.from !== person.id) return void (await client.sendText(person.id, "That confirmation was not for you."));
    if (!pending || pending.expires < this.now) {
      this.pending.delete(value);
      return void (await client.sendText(person.id, "That confirmation has expired. Ask me again."));
    }
    this.pending.delete(value);
    if (!this.can(person)) return void (await client.sendText(person.id, "Your number can look but not start or approve."));
    const { command } = pending;
    this.ctx.audit({ person: person.name, phone: masked(person.id), action: command.type, confirmed: true, detail: command.type === "start" ? command.keys : command.type === "review" ? command.ref : command.key });
    if (command.type === "start") return void (await client.sendText(person.id, await actions.start(command.keys, person.name)));
    if (command.type === "review") return void (await client.sendText(person.id, await actions.review(command.ref, person.name, (text) => client.sendText(person.id, text).then(() => undefined))));
    return void (await client.sendText(person.id, await actions.approve(command.key, person.name)));
  }
}

const findRun = (runs: RunSummary[], key: string) => runs.find((run) => run.keys.includes(key) || run.id === key);
