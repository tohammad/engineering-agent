import fs from "node:fs";
import http from "node:http";
import path from "node:path";

import type { AgentConfig } from "../../platform/config/index.js";
import { whatsappChannel } from "../../platform/whatsapp/channel.js";
import { WhatsappClient, outsideWindow } from "../../platform/whatsapp/client.js";
import { challengeAnswer, validSignature } from "../../platform/whatsapp/signature.js";
import { notifier } from "../../platform/notify/notifier.js";
import { ChatBot } from "../chat/bot.js";
import { ChatHooks, chatActions, scheduleDigest, webhookAllowed } from "./chat-actions.js";
import { failureHint, parseFailures, parseWebhook } from "../whatsapp/inbound.js";
import { openAiTranscriber } from "../whatsapp/transcribe.js";

/**
 * Turns WhatsApp on when it is configured: the webhook Meta calls, the bot that answers people on the list, the channel that sends
 * alerts, and the morning summary. Returns the HTTP handler for the webhook, or undefined when WhatsApp is off.
 */
export function startWhatsapp(hooks: ChatHooks) {
  const { config } = hooks;
  const settings = config.whatsapp;
  if (!settings.enabled) return undefined;
  if (settings.people.length === 0) console.warn("WhatsApp is configured but no one is listed under whatsapp.people, so it will not message or answer anyone.");
  if (!settings.appSecret) console.warn("WhatsApp: no app secret is set, so incoming messages cannot be verified and the webhook will refuse them.");
  const client = new WhatsappClient(settings);
  const auditFile = path.join(config.paths.stateDir, "whatsapp-audit.jsonl");
  const audit = (entry: Record<string, unknown>) => {
    try {
      fs.mkdirSync(path.dirname(auditFile), { recursive: true });
      fs.appendFileSync(auditFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
    } catch {
      // The record is best effort: a full disk must not stop a reply.
    }
  };

  const bot = new ChatBot({
    service: "WhatsApp",
    settings: { people: settings.people.map((person) => ({ id: person.phone, name: person.name, role: person.role })), approveGates: settings.approveGates, consoleUrl: settings.consoleUrl },
    client,
    actions: chatActions(hooks, "whatsapp"),
    keyPattern: hooks.keyPattern,
    ...(settings.voiceNotes ? { transcribe: openAiTranscriber(settings.voiceNotes.apiKey) } : {}),
    audit,
    log: (line) => console.error(line),
  });
  notifier.addChannel(whatsappChannel(settings, client, (line) => console.error(line)));

  scheduleDigest({
    hooks,
    at: settings.digestAt,
    consoleUrl: settings.consoleUrl,
    stateFile: path.join(config.paths.stateDir, "whatsapp.json"),
    label: "WhatsApp",
    send: async (text) => {
      for (const person of settings.people) {
        try {
          await client.sendText(person.phone, text);
        } catch (error) {
          if (outsideWindow(error) && settings.template) await client.sendTemplate(person.phone, settings.template.name, settings.template.language, ["Morning summary", text.slice(0, 900)]).catch((inner) => console.error(`WhatsApp digest to ${person.name}: ${inner instanceof Error ? inner.message : String(inner)}`));
          else console.error(`WhatsApp digest to ${person.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    },
  });

  console.log(`WhatsApp is on for ${settings.people.length} ${settings.people.length === 1 ? "person" : "people"}${settings.digestAt ? `, with a morning summary at ${settings.digestAt}` : ""}${settings.voiceNotes ? ", and voice notes" : ""}.`);

  /** GET answers Meta's set-up handshake; POST is a message, checked against Meta's signature before anything is read from it. */
  return async function handle(request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== "/webhooks/whatsapp") return false;
    if (!webhookAllowed(hooks, request, response)) return true;
    if (request.method === "GET") {
      const answer = challengeAnswer(url.searchParams, settings.verifyToken);
      if (answer === null) hooks.send(response, 403, { error: "Forbidden" });
      else {
        response.writeHead(200, { "Content-Type": "text/plain" });
        response.end(answer);
      }
      return true;
    }
    if (request.method !== "POST") return false;
    const raw = await hooks.readRaw(request, 1024 * 1024);
    if (!validSignature(raw, request.headers["x-hub-signature-256"] as string | undefined, settings.appSecret)) {
      hooks.send(response, 401, { error: "Bad signature" });
      return true;
    }
    // Answered at once, as Meta expects; the work happens after.
    hooks.send(response, 200, { ok: true });
    let payload: unknown;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      return true;
    }
    // A message Meta accepted but could not deliver is reported here, and nowhere else.
    for (const failure of parseFailures(payload)) {
      console.error(`WhatsApp could not deliver a message to …${failure.to.slice(-4)}: ${failure.title} (${failure.code}). ${failure.detail} ${failureHint(failure.code)}`);
      audit({ action: "delivery_failed", phone: `…${failure.to.slice(-4)}`, code: failure.code, title: failure.title });
    }
    for (const message of parseWebhook(payload)) void bot.handle(message);
    return true;
  };
}
