import type { Inbound } from "../chat/bot.js";

export interface ActivityMeta {
  serviceUrl: string;
  conversationId: string;
  conversationType: string;
  tenantId: string;
  /** Teams' own id for the sender: not an email, and not stable across tenants. */
  userId: string;
  aadId: string;
  name: string;
}

/** A message a person sent the bot in Teams, or a tap on one of its buttons. Anything else (typing, reactions, updates) is skipped. */
export function parseActivity(activity: any): { message: Omit<Inbound, "from">; meta: ActivityMeta } | null {
  if (!activity || activity.type !== "message" || !activity.id || !activity.from?.id || !activity.conversation?.id || !activity.serviceUrl) return null;
  const meta: ActivityMeta = {
    serviceUrl: String(activity.serviceUrl),
    conversationId: String(activity.conversation.id),
    conversationType: String(activity.conversation.conversationType ?? "personal"),
    tenantId: String(activity.channelData?.tenant?.id ?? activity.conversation.tenantId ?? "").toLowerCase(),
    userId: String(activity.from.id),
    aadId: String(activity.from.aadObjectId ?? "").toLowerCase(),
    name: String(activity.from.name ?? ""),
  };
  const id = String(activity.id);
  const tapped = activity.value && typeof activity.value === "object" ? String((activity.value as { id?: unknown }).id ?? "") : "";
  if (tapped) return { message: { id, kind: "button", buttonId: tapped, name: meta.name }, meta };
  // A mention of the bot in a channel arrives as <at>Name</at> in the text.
  const text = String(activity.text ?? "").replace(/<at>.*?<\/at>/gi, "").replace(/&nbsp;/g, " ").replace(/<[^>]+>/g, "").trim();
  if (!text) return null;
  return { message: { id, kind: "text", text, name: meta.name }, meta };
}
