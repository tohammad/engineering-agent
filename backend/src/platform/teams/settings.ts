export interface TeamsPerson {
  /** Their work email, lower case. People are matched by this (or by their Entra object id). */
  email: string;
  /** Their Entra object id, when an email is not enough. */
  aadId: string;
  name: string;
  role: "viewer" | "approver";
}

export interface TeamsBotSettings {
  /** Off until the app id, app secret and tenant id are all set. */
  enabled: boolean;
  appId: string;
  appSecret: string;
  tenantId: string;
  people: TeamsPerson[];
  events: Array<"needs_approval" | "completed" | "failed" | "quota" | "review_done">;
  approveGates: string[];
  consoleUrl: string;
  digestAt: string | null;
  /** Extra reply hosts to trust, for testing against an emulator. Empty in real use. */
  serviceHosts: string[];
}

export const noTeamsBot: TeamsBotSettings = { enabled: false, appId: "", appSecret: "", tenantId: "", people: [], events: [], approveGates: [], consoleUrl: "", digestAt: null, serviceHosts: [] };

const eventNames = ["needs_approval", "completed", "failed", "quota", "review_done"] as const;
const gateNames = ["gate_implementation", "gate_pr", "gate_merge", "gate_deploy"];
const fromEnv = (env: NodeJS.ProcessEnv, name: unknown) => (name ? String(env[String(name)] ?? "").trim() : "");

/** `teams:` in agent.yaml (the chat bot; the channel webhook is `notifications:`). Secrets are named by environment variable. */
export function normalizeTeamsBot(raw: Record<string, any> | undefined, env: NodeJS.ProcessEnv = process.env): TeamsBotSettings {
  if (!raw || raw.enabled === false) return noTeamsBot;
  const where = "agent.yaml teams";
  const people: TeamsPerson[] = [];
  (Array.isArray(raw.people) ? raw.people : []).forEach((item: Record<string, unknown>, index: number) => {
    const email = String(item?.email ?? "").trim().toLowerCase();
    const aadId = String(item?.aad_id ?? "").trim().toLowerCase();
    if (!email && !aadId) throw new Error(`${where}.people[${index}] needs an email or an aad_id.`);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error(`${where}.people[${index}].email "${email}" is not an email address.`);
    if (aadId && !/^[0-9a-f-]{36}$/.test(aadId)) throw new Error(`${where}.people[${index}].aad_id "${aadId}" is not an Entra object id.`);
    const role = String(item?.role ?? "viewer").toLowerCase();
    if (role !== "viewer" && role !== "approver") throw new Error(`${where}.people[${index}].role is "${role}". Use viewer or approver.`);
    const key = email || aadId;
    if (people.some((person) => (person.email || person.aadId) === key)) throw new Error(`${where}.people lists ${key} twice.`);
    people.push({ email, aadId, name: String(item?.name ?? "").trim() || email || aadId, role });
  });
  const events = (Array.isArray(raw.events) ? raw.events.map((item: unknown) => String(item).trim().toLowerCase()) : [...eventNames]) as string[];
  const badEvent = events.find((item) => !(eventNames as readonly string[]).includes(item));
  if (badEvent) throw new Error(`${where}.events has "${badEvent}". Use ${eventNames.join(", ")}.`);
  const approveGates = (Array.isArray(raw.approve_gates) ? raw.approve_gates.map((item: unknown) => String(item).trim()) : ["gate_implementation", "gate_pr"]) as string[];
  const badGate = approveGates.find((item) => !gateNames.includes(item));
  if (badGate) throw new Error(`${where}.approve_gates has "${badGate}". Use ${gateNames.join(", ")}.`);
  const digestAt = raw.digest_at === undefined || raw.digest_at === null || raw.digest_at === "" ? null : String(raw.digest_at).trim();
  if (digestAt && !/^([01]\d|2[0-3]):[0-5]\d$/.test(digestAt)) throw new Error(`${where}.digest_at is "${digestAt}". Use a 24-hour time such as 09:00.`);
  const appId = fromEnv(env, raw.app_id_env);
  const appSecret = fromEnv(env, raw.app_secret_env);
  const tenantId = fromEnv(env, raw.tenant_id_env);
  if (tenantId && !/^[0-9a-f-]{36}$/i.test(tenantId)) throw new Error(`The tenant id in ${raw.tenant_id_env} is not an Entra tenant id.`);
  return { enabled: Boolean(appId && appSecret && tenantId), appId, appSecret, tenantId, people, events: events as TeamsBotSettings["events"], approveGates, consoleUrl: String(raw.console_url ?? "").trim().replace(/\/+$/, ""), digestAt, serviceHosts: Array.isArray(raw.service_hosts) ? raw.service_hosts.map((item: unknown) => String(item).trim().toLowerCase()) : [] };
}
