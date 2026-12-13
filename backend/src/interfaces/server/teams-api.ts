import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import { notifier } from "../../platform/notify/notifier.js";
import { botTokenProblem, trustedServiceUrl } from "../../platform/teams/auth.js";
import { TeamsClient } from "../../platform/teams/client.js";
import { teamsChannel, personKey } from "../../platform/teams/channel.js";
import { ConversationStore } from "../../platform/teams/conversations.js";
import { ChatBot } from "../chat/bot.js";
import { parseActivity } from "../teams/inbound.js";
import { ChatHooks, chatActions, scheduleDigest, webhookAllowed } from "./chat-actions.js";

/**
 * Turns the Teams chat bot on when it is configured: the endpoint Microsoft's Bot Service calls, the bot that answers the people on
 * the list in a one-to-one chat, the alerts it sends, and the morning summary. Returns the HTTP handler, or undefined when it is off.
 */
export function startTeamsBot(hooks: ChatHooks, fetchFn?: typeof fetch) {
  const { config } = hooks;
  const settings = config.teamsBot;
  if (!settings.enabled) return undefined;
  if (settings.people.length === 0) console.warn("The Teams bot is configured but no one is listed under teams.people, so it will not answer or message anyone.");
  const client = new TeamsClient(settings, fetchFn);
  const conversations = new ConversationStore(path.join(config.paths.stateDir, "teams-conversations.json"));
  const auditFile = path.join(config.paths.stateDir, "teams-audit.jsonl");
  const audit = (entry: Record<string, unknown>) => {
    try {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true });
      fs.appendFileSync(auditFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
    } catch {
      // Best effort: a full disk must not stop a reply.
    }
  };
  const need = (personId: string) => {
    const ref = conversations.get(personId);
    if (!ref) throw new Error(`${personId} has not written to the bot yet.`);
    return ref;
  };

  const bot = new ChatBot({
    service: "Teams",
    settings: { people: settings.people.map((person) => ({ id: personKey(person), name: person.name, role: person.role })), approveGates: settings.approveGates, consoleUrl: settings.consoleUrl },
    client: { sendText: (to, text) => client.sendText(need(to), text), sendButtons: (to, text, buttons) => client.sendButtons(need(to), text, buttons) },
    actions: chatActions(hooks, "teams"),
    keyPattern: hooks.keyPattern,
    audit,
    log: (line) => console.error(line),
  });
  notifier.addChannel(teamsChannel(settings, client, conversations, (line) => console.error(line)));
  scheduleDigest({
    hooks,
    at: settings.digestAt,
    consoleUrl: settings.consoleUrl,
    stateFile: path.join(config.paths.stateDir, "teams-bot.json"),
    label: "Teams",
    send: async (text) => {
      for (const person of settings.people) {
        const ref = conversations.get(personKey(person));
        if (!ref) continue;
        await client.sendText(ref, text).catch((error) => console.error(`Teams digest to ${person.name}: ${error instanceof Error ? error.message : String(error)}`));
      }
    },
  });
  console.log(`The Teams bot is on for ${settings.people.length} ${settings.people.length === 1 ? "person" : "people"}${settings.digestAt ? `, with a morning summary at ${settings.digestAt}` : ""}. People must write to it once before it can message them.`);

  const known = new Map<string, { email: string; aadId: string }>();
  async function who(meta: NonNullable<ReturnType<typeof parseActivity>>["meta"]) {
    const cached = known.get(meta.userId);
    if (cached) return cached;
    const found = await client.member({ serviceUrl: meta.serviceUrl, conversationId: meta.conversationId }, meta.userId);
    const identity = { email: found.email, aadId: found.aadId || meta.aadId };
    known.set(meta.userId, identity);
    return identity;
  }

  async function process(activity: unknown) {
    const parsed = parseActivity(activity);
    if (!parsed) return;
    const { message, meta } = parsed;
    // Only people from our own tenant, and only those on the list: anyone else is not answered, so a stranger learns nothing.
    if (meta.tenantId !== settings.tenantId.toLowerCase()) return void audit({ action: "ignored", reason: "tenant" });
    const identity = await who(meta);
    const person = settings.people.find((item) => (item.email && item.email === identity.email) || (item.aadId && item.aadId === identity.aadId));
    if (!person) return void audit({ action: "ignored", reason: "not listed", who: identity.email ? `…@${identity.email.split("@")[1] ?? ""}` : "unknown" });
    const key = personKey(person);
    // Alerts need a one-to-one chat to go to; a channel or group chat is not a place for approving things.
    if (meta.conversationType !== "personal") return void (await client.sendText({ serviceUrl: meta.serviceUrl, conversationId: meta.conversationId }, "Message me in a one-to-one chat. I do not take commands in a channel or group chat.").catch(() => undefined));
    conversations.set(key, { serviceUrl: meta.serviceUrl, conversationId: meta.conversationId, name: person.name, at: new Date().toISOString() });
    await bot.handle({ ...message, from: key });
  }

  /** POST is a message from the Bot Service, checked against Microsoft's signing keys before anything in it is trusted. */
  return async function handle(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== "/webhooks/teams") return false;
    if (request.method !== "POST") return false;
    if (!webhookAllowed(hooks, request, response)) return true;
    const raw = await hooks.readRaw(request, 1024 * 1024);
    let activity: { serviceUrl?: string } | undefined;
    try {
      activity = JSON.parse(raw.toString("utf8"));
    } catch {
      hooks.send(response, 400, { error: "Not JSON" });
      return true;
    }
    // The token goes with every reply, so the reply address must be Microsoft's even before the token is checked.
    if (!trustedServiceUrl(String(activity?.serviceUrl ?? ""), settings.serviceHosts)) {
      console.error("Teams message refused: the service address is not a Microsoft one.");
      hooks.send(response, 401, { error: "Unauthorized" });
      return true;
    }
    const problem = await botTokenProblem(request.headers.authorization, settings.appId, String(activity?.serviceUrl ?? ""), fetchFn).catch((error) => (error instanceof Error ? error.message : "The token could not be checked."));
    if (problem) {
      console.error(`Teams message refused: ${problem}`);
      hooks.send(response, 401, { error: "Unauthorized" });
      return true;
    }
    hooks.send(response, 200, {});
    void process(activity).catch((error) => console.error(`Teams message failed: ${error instanceof Error ? error.message : String(error)}`));
    return true;
  };
}
