import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";

import { ChatBot, RunSummary } from "../src/interfaces/chat/bot.js";
import { parseCommand } from "../src/interfaces/chat/commands.js";
import { buildDigest, digestDue } from "../src/interfaces/chat/digest.js";
import { parseWebhook } from "../src/interfaces/whatsapp/inbound.js";
import { Notifier } from "../src/platform/notify/notifier.js";
import { runEndedMessage } from "../src/platform/notify/cards.js";
import { whatsappChannel } from "../src/platform/whatsapp/channel.js";
import { WhatsappClient, WhatsappError } from "../src/platform/whatsapp/client.js";
import { normalizeWhatsapp, type WhatsappSettings } from "../src/platform/whatsapp/settings.js";
import { challengeAnswer, validSignature } from "../src/platform/whatsapp/signature.js";

const pattern = /[A-Z][A-Z0-9]+-\d+/;
const settings = (over: Partial<WhatsappSettings> = {}): WhatsappSettings => ({ enabled: true, accessToken: "t", phoneNumberId: "1", verifyToken: "v", appSecret: "s", people: [{ phone: "923001111111", name: "Ana", role: "approver" }, { phone: "923002222222", name: "Vik", role: "viewer" }], events: ["needs_approval", "failed"], approveGates: ["gate_implementation", "gate_pr"], consoleUrl: "http://c", template: null, digestAt: null, voiceNotes: null, ...over });

test("settings name secrets by variable, normalise phone numbers, and refuse anything unclear about who may act", () => {
  assert.equal(normalizeWhatsapp(undefined).enabled, false);
  const on = normalizeWhatsapp({ access_token_env: "T", phone_number_id_env: "P", verify_token_env: "V", app_secret_env: "S", people: [{ phone: "+92 300 1111111", name: "Ana", role: "approver" }, { phone: "923002222222" }], digest_at: "09:00" }, { T: "tok", P: "99", V: "v", S: "s" });
  assert.deepEqual([on.enabled, on.people.map((p) => [p.phone, p.role]), on.approveGates, on.digestAt], [true, [["923001111111", "approver"], ["923002222222", "viewer"]], ["gate_implementation", "gate_pr"], "09:00"]);
  assert.equal(normalizeWhatsapp({ access_token_env: "T", phone_number_id_env: "P" }, {}).enabled, false, "no token, no WhatsApp");
  assert.throws(() => normalizeWhatsapp({ people: [{ phone: "12" }] }), /country code/);
  assert.throws(() => normalizeWhatsapp({ people: [{ phone: "923001111111", role: "admin" }] }), /viewer or approver/);
  assert.throws(() => normalizeWhatsapp({ people: [{ phone: "923001111111" }, { phone: "+92 300 1111111" }] }), /twice/);
  assert.throws(() => normalizeWhatsapp({ approve_gates: ["gate_prod"] }), /gate_deploy/);
  assert.throws(() => normalizeWhatsapp({ digest_at: "9am" }), /24-hour/);
  assert.throws(() => normalizeWhatsapp({ events: ["lunch"] }), /Use needs_approval/);
});

test("Meta's signature must match the body, and the set-up handshake needs our token", () => {
  const body = Buffer.from('{"a":1}');
  const header = `sha256=${crypto.createHmac("sha256", "secret").update(body).digest("hex")}`;
  assert.equal(validSignature(body, header, "secret"), true);
  assert.equal(validSignature(Buffer.from('{"a":2}'), header, "secret"), false);
  assert.equal(validSignature(body, header, ""), false, "no secret means nothing is trusted");
  assert.equal(validSignature(body, undefined, "secret"), false);
  assert.equal(validSignature(body, "sha256=zz", "secret"), false);
  assert.equal(challengeAnswer(new URLSearchParams("hub.mode=subscribe&hub.verify_token=v&hub.challenge=42"), "v"), "42");
  assert.equal(challengeAnswer(new URLSearchParams("hub.mode=subscribe&hub.verify_token=x&hub.challenge=42"), "v"), null);
  assert.equal(challengeAnswer(new URLSearchParams("hub.mode=subscribe&hub.verify_token=&hub.challenge=42"), ""), null);
});

test("a webhook body becomes text, button, and voice messages, and skips what has no id or sender", () => {
  const messages = parseWebhook({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "923001111111", profile: { name: "Ana" } }], messages: [
    { id: "m1", from: "923001111111", type: "text", text: { body: "status" } },
    { id: "m2", from: "923001111111", type: "interactive", interactive: { button_reply: { id: "approve:AB-1", title: "Approve" } } },
    { id: "m3", from: "923001111111", type: "audio", audio: { id: "media9" } },
    { id: "m4", from: "923001111111", type: "image" },
    { from: "923001111111", type: "text", text: { body: "no id" } },
  ] } }] }] });
  assert.deepEqual(messages.map((m) => [m.id, m.kind]), [["m1", "text"], ["m2", "button"], ["m3", "audio"], ["m4", "other"]]);
  assert.equal(messages[0].name, "Ana");
  assert.equal(messages[1].buttonId, "approve:AB-1");
  assert.equal(messages[2].mediaId, "media9");
  assert.deepEqual(parseWebhook({}), []);
  assert.deepEqual(parseWebhook(null), []);
});

test("plain words become commands, with keys found by the installation's pattern", () => {
  assert.deepEqual(parseCommand("Start proj-43262 and PROJ-43263", /[A-Z]+-\d+/), { type: "start", keys: ["PROJ-43262", "PROJ-43263"] });
  assert.deepEqual(parseCommand("what needs me?", pattern), { type: "status" });
  assert.deepEqual(parseCommand("approve AB-1", pattern), { type: "approve", key: "AB-1" });
  assert.deepEqual(parseCommand("pause ab-1", pattern), { type: "pause", key: "AB-1" });
  assert.deepEqual(parseCommand("how's AB-7", pattern), { type: "details", key: "AB-7" });
  assert.deepEqual(parseCommand("review the PR service#18280", pattern), { type: "review", ref: "service#18280" });
  assert.deepEqual(parseCommand("usage", pattern), { type: "usage" });
  assert.deepEqual(parseCommand("hello", pattern), { type: "help" });
  assert.deepEqual(parseCommand("start", pattern), { type: "unknown" }, "start with nothing to start");
  assert.deepEqual(parseCommand("make me a sandwich", pattern), { type: "unknown" });
});

interface Sent { to: string; text: string; buttons?: Array<{ id: string; title: string }> }
function harness(over: Partial<WhatsappSettings> = {}, runs: RunSummary[] = []) {
  const sent: Sent[] = [];
  const calls: string[] = [];
  const audit: Array<Record<string, unknown>> = [];
  const bot = new ChatBot({
    settings: { people: settings(over).people.map((p) => ({ id: p.phone, name: p.name, role: p.role })), approveGates: settings(over).approveGates, consoleUrl: settings(over).consoleUrl },
    client: { sendText: async (to, text) => { sent.push({ to, text }); return {}; }, sendButtons: async (to, text, buttons) => { sent.push({ to, text, buttons }); return {}; }, download: async () => ({ data: new Uint8Array([1]), mime: "audio/ogg" }) },
    actions: { runs: async () => runs, usage: async () => "Quota: fine.", start: async (keys, by) => { calls.push(`start ${keys.join(",")} by ${by}`); return "Started."; }, approve: async (id, by) => { calls.push(`approve ${id} by ${by}`); return "Approved."; }, pause: async (id) => { calls.push(`pause ${id}`); return "Pausing."; }, review: async (ref, by, later) => { calls.push(`review ${ref}`); await later("done"); return "Reviewing."; } },
    keyPattern: pattern,
    transcribe: over.voiceNotes ? async () => "start AB-9" : undefined,
    audit: (entry) => audit.push(entry),
  });
  let n = 0;
  const say = (from: string, text: string) => bot.handle({ id: `m${++n}`, from, kind: "text", text });
  const tap = (from: string, buttonId: string) => bot.handle({ id: `m${++n}`, from, kind: "button", buttonId });
  return { bot, sent, calls, audit, say, tap, bot2: bot };
}
const ana = "923001111111";
const vik = "923002222222";
const waiting: RunSummary = { id: "AB-1", keys: ["AB-1"], summary: "Thing", status: "awaiting", gate: "gate_pr", updatedAt: new Date().toISOString() };

test("a number that is not on the list gets no answer at all", async () => {
  const h = harness();
  await h.say("923009999999", "status");
  assert.deepEqual([h.sent.length, h.audit[0].action], [0, "ignored"]);
});

test("a viewer can look but cannot start, approve or pause", async () => {
  const h = harness({}, [waiting]);
  await h.say(vik, "status");
  assert.match(h.sent[0].text, /Needs you \(1\)/);
  await h.say(vik, "start AB-5");
  await h.say(vik, "approve AB-1");
  await h.say(vik, "pause AB-1");
  assert.equal(h.sent.slice(1).every((m) => /can look but not/.test(m.text)), true);
  await h.tap(vik, "approve:AB-1");
  assert.match(h.sent.at(-1)!.text, /can look but not approve/);
  assert.deepEqual(h.calls, []);
});

test("starting asks for a tap first, only the same person's tap counts, and a tap expires", async () => {
  let now = 1_000_000;
  const h = harness();
  const token = async () => (h.sent.at(-1)!.buttons![0].id);
  await h.say(ana, "start AB-5");
  assert.match(h.sent[0].text, /Start AB-5\?.*quota/s);
  assert.deepEqual(h.calls, [], "nothing started yet");
  const confirm = await token();
  await h.tap(vik, confirm);
  assert.deepEqual(h.calls, [], "someone else cannot confirm it");
  assert.match(h.sent.at(-1)!.text, /not for you/);
  await h.tap(ana, confirm);
  assert.deepEqual(h.calls, ["start AB-5 by Ana"]);
  await h.tap(ana, confirm);
  assert.match(h.sent.at(-1)!.text, /expired/, "a confirmation works once");
  await h.say(ana, "start AB-6");
  await h.tap(ana, `cancel:${(h.sent.at(-1)!.buttons![1].id).split(":")[1]}`);
  assert.equal(h.sent.at(-1)!.text, "Cancelled.");
  assert.equal(h.calls.length, 1);
  void now;
});

test("the Approve button on an alert approves at once, but only a gate the settings allow, and only when it is really waiting", async () => {
  const h = harness({}, [waiting, { ...waiting, id: "BC-1", keys: ["BC-1"], gate: "gate_deploy" }, { ...waiting, id: "CD-1", keys: ["CD-1"], status: "running", gate: undefined }]);
  await h.tap(ana, "approve:AB-1");
  assert.deepEqual(h.calls, ["approve AB-1 by Ana"]);
  await h.tap(ana, "approve:BC-1");
  assert.match(h.sent.at(-1)!.text, /deploy approval has to be given in the console/);
  await h.tap(ana, "approve:CD-1");
  assert.match(h.sent.at(-1)!.text, /not waiting for an approval/);
  await h.tap(ana, "approve:ZZ-9");
  assert.match(h.sent.at(-1)!.text, /do not have a run/);
  assert.equal(h.calls.length, 1);
  assert.ok(h.audit.some((entry) => entry.action === "approve" && entry.refused === "gate"));
});

test("typing approve asks to confirm; reviews send their result later; a retried message is handled once", async () => {
  const h = harness({}, [waiting]);
  await h.say(ana, "approve AB-1");
  assert.deepEqual(h.calls, []);
  await h.tap(ana, h.sent.at(-1)!.buttons![0].id);
  assert.deepEqual(h.calls, ["approve AB-1 by Ana"]);
  await h.say(ana, "review service#18280");
  await h.tap(ana, h.sent.at(-1)!.buttons![0].id);
  assert.deepEqual(h.sent.slice(-2).map((m) => m.text).sort(), ["Reviewing.", "done"]);
  const before = h.sent.length;
  await h.bot.handle({ id: "dup", from: ana, kind: "text", text: "help" });
  await h.bot.handle({ id: "dup", from: ana, kind: "text", text: "help" });
  assert.equal(h.sent.length, before + 1);
});

test("a voice note is turned into text, echoed back, and still needs the confirming tap", async () => {
  const off = harness();
  await off.bot.handle({ id: "v0", from: ana, kind: "audio", mediaId: "x" });
  assert.match(off.sent[0].text, /not turned on/);
  const on = harness({ voiceNotes: { provider: "openai", apiKey: "k" } });
  await on.bot.handle({ id: "v1", from: ana, kind: "audio", mediaId: "x" });
  assert.match(on.sent[0].text, /I heard: “start AB-9”/);
  assert.match(on.sent[1].text, /Start AB-9\?/);
  assert.deepEqual(on.calls, []);
});

test("the alert channel sends buttons to approvers, plain text to viewers, and falls back to a template outside the 24-hour window", async () => {
  const log: string[] = [];
  const client = {
    sendText: async (to: string, text: string) => { log.push(`text ${to}`); return {}; },
    sendButtons: async (to: string, _t: string, buttons: Array<{ id: string }>) => { log.push(`buttons ${to} ${buttons.map((b) => b.id).join("|")}`); return {}; },
    sendTemplate: async (to: string, name: string) => { log.push(`template ${to} ${name}`); return {}; },
  };
  const message = runEndedMessage({ runId: "AB-1", storyKeys: ["AB-1"], status: "waiting", pendingGate: "gate_pr" })!;
  await whatsappChannel(settings(), client).send(message);
  assert.deepEqual(log, [`buttons ${ana} approve:AB-1|details:AB-1`, `text ${vik}`]);
  assert.equal(whatsappChannel(settings(), client).wants("completed"), false, "only the events asked for");
  const closed = { ...client, sendButtons: async () => { throw new WhatsappError("window closed", 400, 131047); } };
  log.length = 0;
  await whatsappChannel(settings({ template: { name: "alert", language: "en" } }), closed).send(message);
  assert.deepEqual(log.filter((line) => line.startsWith("template")), [`template ${ana} alert`]);
  await assert.rejects(() => whatsappChannel(settings(), { ...client, sendButtons: async () => { throw new Error("down"); }, sendText: async () => { throw new Error("down"); } }).send(message), /Ana: down/);
});

test("the notifier sends to every channel that wants an event, and one failing does not stop another", async () => {
  const notifier = new Notifier();
  const got: string[] = [];
  const logged: string[] = [];
  notifier.log = (line) => logged.push(line);
  notifier.addChannel({ name: "A", wants: (event) => event === "failed", send: async () => { got.push("A"); } });
  notifier.addChannel({ name: "B", wants: () => true, send: async () => { throw new Error("nope"); } });
  const failed = runEndedMessage({ storyKeys: ["AB-1"], status: "failed", message: "x" })!;
  assert.equal(notifier.wants("failed"), true);
  assert.equal(await notifier.send(failed), true, "A got it");
  assert.deepEqual(got, ["A"]);
  assert.ok(logged.some((line) => line.includes("to B: nope")));
  assert.equal(await notifier.send(failed), false, "the same thing again within the hour");
});

test("the client sends the shapes the Cloud API expects, and reads a rejection's code", async () => {
  const requests: Array<{ url: string; body: any; auth: string }> = [];
  const client = new WhatsappClient({ accessToken: "tok", phoneNumberId: "77" }, async (url, init) => {
    requests.push({ url: String(url), body: init?.body ? JSON.parse(String(init.body)) : undefined, auth: String((init?.headers as Record<string, string>)?.Authorization) });
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  });
  await client.sendText("92300", "hi");
  await client.sendButtons("92300", "pick", [{ id: "a:1", title: "A very long button title indeed" }, { id: "b", title: "B" }, { id: "c", title: "C" }, { id: "d", title: "D" }]);
  await client.sendTemplate("92300", "alert", "en", ["T", "X"]);
  assert.equal(requests[0].url, "https://graph.facebook.com/v21.0/77/messages");
  assert.equal(requests[0].auth, "Bearer tok");
  assert.equal(requests[1].body.interactive.action.buttons.length, 3, "WhatsApp allows three buttons");
  assert.equal(requests[1].body.interactive.action.buttons[0].reply.title.length, 20);
  assert.deepEqual(requests[2].body.template.components[0].parameters.map((p: any) => p.text), ["T", "X"]);
  const refusing = new WhatsappClient({ accessToken: "t", phoneNumberId: "1" }, async () => new Response(JSON.stringify({ error: { message: "closed", code: 131047 } }), { status: 400 }));
  await assert.rejects(() => refusing.sendText("1", "x"), (error: WhatsappError) => error.code === 131047 && error.message === "closed");
});

test("the morning summary is due once a day from its time, and says what finished, waits and runs", () => {
  const at = new Date("2026-10-30T09:30:00Z");
  assert.equal(digestDue(at, "UTC", "09:00", undefined), true);
  assert.equal(digestDue(at, "UTC", "09:00", "2026-10-30"), false, "already sent today");
  assert.equal(digestDue(new Date("2026-10-30T08:59:00Z"), "UTC", "09:00", undefined), false);
  assert.equal(digestDue(at, "UTC", null, undefined), false);
  assert.equal(digestDue(new Date("2026-10-30T20:30:00Z"), "Asia/Kolkata", "02:00", "2026-10-30"), true, "in India it is already the 31st");
  const hours = (h: number) => new Date(at.getTime() - h * 3_600_000).toISOString();
  const text = buildDigest([{ ...waiting }, { id: "D", keys: ["DE-1"], summary: "Done thing", status: "completed", updatedAt: hours(3) }, { id: "O", keys: ["OL-1"], summary: "Old", status: "completed", updatedAt: hours(60) }, { id: "R", keys: ["RN-1"], summary: "Going", status: "running", updatedAt: hours(1) }], "Quota: fine.", at, "http://c");
  assert.match(text, /1 finished in the last day, 1 need you, 1 running/);
  assert.match(text, /AB-1/);
  assert.match(text, /Quota: fine\./);
});

test("a delivery failure Meta reports afterwards is read, so it is not mistaken for a sent message", async () => {
  const { parseFailures, failureHint } = await import("../src/interfaces/whatsapp/inbound.js");
  const failures = parseFailures({ entry: [{ changes: [{ value: { statuses: [{ id: "w1", status: "failed", recipient_id: "919971330837", errors: [{ code: 131031, title: "Business Account locked", error_data: { details: "Business account has been locked." } }] }, { id: "w2", status: "delivered", recipient_id: "1" }] } }] }] });
  assert.deepEqual(failures.map((f) => [f.to, f.code, f.title, f.detail]), [["919971330837", 131031, "Business Account locked", "Business account has been locked."]]);
  assert.match(failureHint(131031), /locked by Meta/);
  assert.match(failureHint(1), /error-codes/);
  assert.deepEqual(parseFailures({}), []);
  assert.deepEqual(parseWebhook({ entry: [{ changes: [{ value: { statuses: [{ id: "w1", status: "failed" }] } }] }] }), [], "a status is not a message");
});
