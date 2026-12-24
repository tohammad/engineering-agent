import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";

import { ChatBot } from "../src/interfaces/chat/bot.js";
import { webhookAllowed } from "../src/interfaces/server/chat-actions.js";
import { RateLimiter } from "../src/platform/security/ratelimit.js";
import { trustedServiceUrl } from "../src/platform/teams/auth.js";
import { normalizeTeamsBot } from "../src/platform/teams/settings.js";
import { normalizeWhatsapp } from "../src/platform/whatsapp/settings.js";
import { challengeAnswer } from "../src/platform/whatsapp/signature.js";

test("the rate limiter allows a number in a window, per key, and forgets old hits", () => {
  const limiter = new RateLimiter(2, 1000);
  assert.deepEqual([limiter.allow("a", 0), limiter.allow("a", 10), limiter.allow("a", 20), limiter.allow("b", 20)], [true, true, false, true]);
  assert.equal(limiter.allow("a", 1500), true);
});

test("a reply address must be Microsoft's: https, a Bot Framework or Teams host, no credentials in it", () => {
  for (const good of ["https://smba.trafficmanager.net/emea/", "https://smba.botframework.com/", "https://api.botframework.us/"]) assert.equal(trustedServiceUrl(good), true, good);
  for (const bad of ["http://smba.trafficmanager.net/", "https://evil.example/", "https://smba.trafficmanager.net.evil.example/", "https://user:pw@smba.trafficmanager.net/", "ftp://x", "not a url", ""]) assert.equal(trustedServiceUrl(bad), false, bad);
  assert.equal(trustedServiceUrl("https://localhost.test/", ["localhost.test"]), true, "an emulator can be allowed on purpose");
});

test("the handshake token is compared without leaking where it differs, and a different length is simply wrong", () => {
  const ask = (token: string) => challengeAnswer(new URLSearchParams(`hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=9`), "secret-token");
  assert.equal(ask("secret-token"), "9");
  assert.equal(ask("secret-tokeN"), null);
  assert.equal(ask("secret"), null);
  assert.equal(ask(""), null);
});

test("either bot can be switched off in one line without removing its secrets", () => {
  const env = { A: "11111111-1111-1111-1111-111111111111", S: "s", T: "22222222-2222-2222-2222-222222222222", W: "w", P: "1" };
  assert.equal(normalizeTeamsBot({ app_id_env: "A", app_secret_env: "S", tenant_id_env: "T" }, env).enabled, true);
  assert.equal(normalizeTeamsBot({ enabled: false, app_id_env: "A", app_secret_env: "S", tenant_id_env: "T" }, env).enabled, false);
  assert.equal(normalizeWhatsapp({ access_token_env: "W", phone_number_id_env: "P" }, env).enabled, true);
  assert.equal(normalizeWhatsapp({ enabled: false, access_token_env: "W", phone_number_id_env: "P" }, env).enabled, false);
});


test("webhooks refuse a body that says it is too large, and a flood from one address", () => {
  const answers: number[] = [];
  const hooks = { send: (_response: http.ServerResponse, status: number) => { answers.push(status); } };
  const request = (length: number, ip: string) => ({ headers: { "content-length": String(length) }, socket: { remoteAddress: ip } }) as unknown as http.IncomingMessage;
  const response = {} as http.ServerResponse;
  assert.equal(webhookAllowed(hooks, request(10, "1.1.1.1"), response), true);
  assert.equal(webhookAllowed(hooks, request(5 * 1024 * 1024, "1.1.1.1"), response), false);
  let refused = 0;
  for (let i = 0; i < 300; i += 1) if (!webhookAllowed(hooks, request(10, "2.2.2.2"), response)) refused += 1;
  assert.ok(refused > 0, "a flood is refused");
  assert.deepEqual([answers[0], answers.includes(429)], [413, true]);
});

test("a person who sends too fast is slowed down once and the rest is recorded, not acted on", async () => {
  const sent: string[] = [];
  const audit: string[] = [];
  let clock = 0;
  const bot = new ChatBot({
    settings: { people: [{ id: "p1", name: "Ana", role: "approver" }], approveGates: [], consoleUrl: "" },
    client: { sendText: async (_to, text) => { sent.push(text); return {}; }, sendButtons: async () => ({}) },
    actions: { runs: async () => [], usage: async () => "", start: async () => "", approve: async () => "", pause: async () => "", review: async () => "" },
    keyPattern: /[A-Z]{2,}-\d+/,
    audit: (entry) => audit.push(String(entry.action)),
    now: () => clock,
  });
  for (let i = 0; i < 40; i += 1) { clock += 1000; await bot.handle({ id: `m${i}`, from: "p1", kind: "text", text: "help" }); }
  assert.equal(sent.filter((text) => /too fast/.test(text)).length, 1, "told once");
  assert.equal(audit.filter((action) => action === "rate_limited").length, 10);
  assert.equal(sent.length, 31, "thirty answers and one warning");
});
