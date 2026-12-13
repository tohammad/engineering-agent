import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";

loadEnv();
const config = loadConfig();
const w = config.whatsapp;
const raw = process.env;
const rows: Array<[boolean, string]> = [];
const check = (ok: boolean, text: string) => rows.push([ok, text]);

check(w.enabled, w.enabled ? "Access token and phone number id are set." : "Not enabled: set the variables named by whatsapp.access_token_env and whatsapp.phone_number_id_env in backend/.env (and make sure whatsapp.enabled is not false).");
check(Boolean(w.verifyToken), w.verifyToken ? "Verify token is set." : "No verify token: set the variable named by whatsapp.verify_token_env. Meta needs the same text when you add the webhook.");
check(Boolean(w.appSecret), w.appSecret ? "App secret is set." : "No app secret: set the variable named by whatsapp.app_secret_env. Without it every incoming message is refused.");
check(w.people.length > 0, w.people.length ? `Listed: ${w.people.map((person) => `${person.name} (${person.role}, …${person.phone.slice(-4)})`).join(", ")}.` : "No one is listed under whatsapp.people, so nobody can message or be messaged.");
check(config.server.webhookPort > 0, config.server.webhookPort ? `Webhooks listen on 127.0.0.1:${config.server.webhookPort} only. Point the tunnel at that port.` : "server.webhook_port is not set, so the webhooks share the console port. Set it before using a tunnel.");
check(w.approveGates.length > 0, w.approveGates.length ? `Approvable from WhatsApp: ${w.approveGates.join(", ")}.` : "No gate can be approved from WhatsApp (approve_gates is empty).");
try {
  const mode = (await import("node:fs")).statSync(`${config.paths.backendRoot}/.env`).mode & 0o077;
  check(mode === 0, mode === 0 ? "backend/.env is private to you." : "backend/.env can be read by other users on this machine: run chmod 600 backend/.env.");
} catch {
  // No .env file: the variables come from the environment.
}
for (const [ok, text] of rows) console.log(`${ok ? "OK  " : "TODO"} ${text}`);

if (w.enabled) {
  try {
    const response = await fetch(`https://graph.facebook.com/v21.0/${w.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, { headers: { Authorization: `Bearer ${w.accessToken}` }, signal: AbortSignal.timeout(10_000) });
    const body = (await response.json().catch(() => ({}))) as { display_phone_number?: string; verified_name?: string; quality_rating?: string; error?: { message?: string; code?: number } };
    if (response.ok) console.log(`OK   Meta accepted the token. Sending number: ${body.display_phone_number ?? "?"} (${body.verified_name ?? "unnamed"}).`);
    else console.log(`TODO Meta refused the token: ${body.error?.message ?? `HTTP ${response.status}`}${body.error?.code === 190 ? " (a temporary token lasts 24 hours: make a new one, or create a permanent one with a system user)" : ""}.`);
  } catch (error) {
    console.log(`TODO Could not reach Meta: ${error instanceof Error ? error.message : String(error)}`);
  }
}
void raw;

if (process.argv[2] === "hello" && w.enabled) {
  // Meta's own sample template, which a new number may send at any time, so it works even when the 24-hour window is closed.
  const { WhatsappClient } = await import("../../platform/whatsapp/client.js");
  const client = new WhatsappClient(w);
  for (const person of w.people) {
    try {
      const result = (await client.sendTemplate(person.phone, "hello_world", "en_US")) as { contacts?: Array<{ input: string; wa_id: string }>; messages?: Array<{ id: string }> };
      console.log(`\nMeta accepted the hello_world template for ${person.name}. It addressed ${result.contacts?.[0]?.wa_id ?? "?"} (you wrote ${person.phone}). Message id ${result.messages?.[0]?.id?.slice(0, 24) ?? "?"}…`);
    } catch (error) {
      console.log(`\nMeta refused the template for ${person.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  console.log("Look at your phone. If it still does not come, the reason is reported to the webhook: set it up (see the steps) and the listener will print it.");
}
console.log(`\nWebhook address to give Meta: https://<your tunnel>/webhooks/whatsapp   (verify token: the value of ${config.whatsapp.verifyToken ? "your verify-token variable" : "the variable you set"})`);
console.log("Send yourself a test message: npm run notify -- test");
