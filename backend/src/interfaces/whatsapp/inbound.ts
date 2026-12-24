import type { Inbound } from "../chat/bot.js";

export type { Inbound };

/** What Meta's webhook body holds, as far as this agent reads it. */
export function parseWebhook(payload: any): Inbound[] {
  const out: Inbound[] = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      const value = change?.value;
      const names = new Map<string, string>((Array.isArray(value?.contacts) ? value.contacts : []).map((contact: any) => [String(contact?.wa_id ?? ""), String(contact?.profile?.name ?? "")]));
      for (const message of Array.isArray(value?.messages) ? value.messages : []) {
        const base = { id: String(message?.id ?? ""), from: String(message?.from ?? "").replace(/[^\d]/g, ""), name: names.get(String(message?.from ?? "")) || undefined };
        if (!base.id || !base.from) continue;
        if (message.type === "text") out.push({ ...base, kind: "text", text: String(message.text?.body ?? "") });
        else if (message.type === "interactive" && message.interactive?.button_reply) out.push({ ...base, kind: "button", buttonId: String(message.interactive.button_reply.id ?? ""), text: String(message.interactive.button_reply.title ?? "") });
        else if (message.type === "audio") out.push({ ...base, kind: "audio", mediaId: String(message.audio?.id ?? "") });
        else out.push({ ...base, kind: "other" });
      }
    }
  }
  return out;
}

export interface DeliveryFailure {
  messageId: string;
  /** The recipient's number, digits only. */
  to: string;
  code: number;
  title: string;
  detail: string;
}

/** Messages WhatsApp accepted but could not deliver. Meta says so afterwards, in a status update, not when the message is sent. */
export function parseFailures(payload: any): DeliveryFailure[] {
  const out: DeliveryFailure[] = [];
  for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
    for (const change of Array.isArray(entry?.changes) ? entry.changes : []) {
      for (const status of Array.isArray(change?.value?.statuses) ? change.value.statuses : []) {
        if (status?.status !== "failed") continue;
        const error = Array.isArray(status.errors) ? status.errors[0] : undefined;
        out.push({ messageId: String(status.id ?? ""), to: String(status.recipient_id ?? "").replace(/[^\d]/g, ""), code: Number(error?.code ?? 0), title: String(error?.title ?? "Failed"), detail: String(error?.error_data?.details ?? error?.message ?? "") });
      }
    }
  }
  return out;
}

const hints: Record<number, string> = {
  131031: "The WhatsApp Business Account is locked by Meta. Open Business Settings > Security Center / WhatsApp Manager for the reason, complete the business information and ask for a review.",
  131047: "More than 24 hours since this person last wrote to the number: send it a message first, or use an approved template.",
  131026: "The message could not be delivered: the number may not be on WhatsApp, or has not accepted the invitation (test numbers only reach numbers you verified).",
  131030: "This number is not on the allowed recipient list for the test number: add and verify it under API Setup > To.",
  131048: "Meta is limiting messages because of spam reports or a low quality rating.",
  190: "The access token is invalid or expired: a temporary token lasts 24 hours.",
};

export const failureHint = (code: number) => hints[code] ?? "See https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes/";
