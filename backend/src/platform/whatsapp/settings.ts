export type WhatsappRole = "viewer" | "approver";

export interface WhatsappPerson {
  /** Digits only, with the country code, as WhatsApp writes it (no + or spaces). */
  phone: string;
  name: string;
  role: WhatsappRole;
}

export interface WhatsappSettings {
  /** Off until the access token and the phone number id are both set. */
  enabled: boolean;
  accessToken: string;
  phoneNumberId: string;
  verifyToken: string;
  appSecret: string;
  people: WhatsappPerson[];
  events: Array<"needs_approval" | "completed" | "failed" | "quota" | "review_done">;
  /** The gates that can be approved from the phone. Merge and deploy stay in the console unless added here. */
  approveGates: string[];
  consoleUrl: string;
  /** A template approved by Meta, used when a message must be sent outside WhatsApp's 24-hour reply window. */
  template: { name: string; language: string } | null;
  /** The daily summary: a local time like 09:00, or null for none. */
  digestAt: string | null;
  voiceNotes: { provider: "openai"; apiKey: string } | null;
}

export const noWhatsapp: WhatsappSettings = { enabled: false, accessToken: "", phoneNumberId: "", verifyToken: "", appSecret: "", people: [], events: [], approveGates: [], consoleUrl: "", template: null, digestAt: null, voiceNotes: null };

const eventNames = ["needs_approval", "completed", "failed", "quota", "review_done"] as const;
const gateNames = ["gate_implementation", "gate_pr", "gate_merge", "gate_deploy"];

const fromEnv = (env: NodeJS.ProcessEnv, name: unknown) => (name ? String(env[String(name)] ?? "").trim() : "");

/** `whatsapp:` in agent.yaml. Secrets are named by environment variable. Every mistake is an error so a typo cannot widen who may act. */
export function normalizeWhatsapp(raw: Record<string, any> | undefined, env: NodeJS.ProcessEnv = process.env): WhatsappSettings {
  if (!raw || raw.enabled === false) return noWhatsapp;
  const where = "agent.yaml whatsapp";
  const accessToken = fromEnv(env, raw.access_token_env);
  const phoneNumberId = fromEnv(env, raw.phone_number_id_env);
  const people: WhatsappPerson[] = [];
  (Array.isArray(raw.people) ? raw.people : []).forEach((item: Record<string, unknown>, index: number) => {
    const phone = String(item?.phone ?? "").replace(/[^\d]/g, "");
    if (phone.length < 8 || phone.length > 15) throw new Error(`${where}.people[${index}].phone "${String(item?.phone ?? "")}" is not a phone number with its country code, such as 923001234567.`);
    const role = String(item?.role ?? "viewer").toLowerCase();
    if (role !== "viewer" && role !== "approver") throw new Error(`${where}.people[${index}].role is "${role}". Use viewer or approver.`);
    if (people.some((person) => person.phone === phone)) throw new Error(`${where}.people lists ${phone} twice.`);
    people.push({ phone, name: String(item?.name ?? "").trim() || phone, role });
  });
  const events = (Array.isArray(raw.events) ? raw.events.map((item: unknown) => String(item).trim().toLowerCase()) : [...eventNames]) as string[];
  const badEvent = events.find((item) => !(eventNames as readonly string[]).includes(item));
  if (badEvent) throw new Error(`${where}.events has "${badEvent}". Use ${eventNames.join(", ")}.`);
  const approveGates = (Array.isArray(raw.approve_gates) ? raw.approve_gates.map((item: unknown) => String(item).trim()) : ["gate_implementation", "gate_pr"]) as string[];
  const badGate = approveGates.find((item) => !gateNames.includes(item));
  if (badGate) throw new Error(`${where}.approve_gates has "${badGate}". Use ${gateNames.join(", ")}.`);
  const digestAt = raw.digest_at === undefined || raw.digest_at === null || raw.digest_at === "" ? null : String(raw.digest_at).trim();
  if (digestAt && !/^([01]\d|2[0-3]):[0-5]\d$/.test(digestAt)) throw new Error(`${where}.digest_at is "${digestAt}". Use a 24-hour time such as 09:00.`);
  const template = raw.template?.name ? { name: String(raw.template.name).trim(), language: String(raw.template.language ?? "en").trim() } : null;
  const voiceKey = fromEnv(env, raw.voice_notes?.api_key_env);
  if (raw.voice_notes && String(raw.voice_notes.provider ?? "openai").toLowerCase() !== "openai") throw new Error(`${where}.voice_notes.provider must be openai.`);
  return {
    enabled: Boolean(accessToken && phoneNumberId),
    accessToken,
    phoneNumberId,
    verifyToken: fromEnv(env, raw.verify_token_env),
    appSecret: fromEnv(env, raw.app_secret_env),
    people,
    events: events as WhatsappSettings["events"],
    approveGates,
    consoleUrl: String(raw.console_url ?? "").trim().replace(/\/+$/, ""),
    template,
    digestAt,
    voiceNotes: voiceKey ? { provider: "openai", apiKey: voiceKey } : null,
  };
}

export const digits = (phone: string) => phone.replace(/[^\d]/g, "");
