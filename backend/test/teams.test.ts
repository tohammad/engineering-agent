import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { parseActivity } from "../src/interfaces/teams/inbound.js";
import { startTeamsBot } from "../src/interfaces/server/teams-api.js";
import { botTokenProblem, forgetKeys } from "../src/platform/teams/auth.js";
import { TeamsClient, adaptiveCard, toTeamsMarkdown } from "../src/platform/teams/client.js";
import { teamsChannel } from "../src/platform/teams/channel.js";
import { normalizeTeamsBot } from "../src/platform/teams/settings.js";
import { runEndedMessage } from "../src/platform/notify/cards.js";

const appId = "11111111-1111-1111-1111-111111111111";
const tenant = "22222222-2222-2222-2222-222222222222";
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1" } as { kid: string; kty: string; n: string; e: string };
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
function token(claims: Record<string, unknown> = {}, key = privateKey, kid = "k1") {
  const body = `${b64({ alg: "RS256", kid, typ: "JWT" })}.${b64({ iss: "https://api.botframework.com", aud: appId, exp: Math.floor(Date.now() / 1000) + 3600, serviceurl: "https://smba.trafficmanager.net/emea/", ...claims })}`;
  return `Bearer ${body}.${crypto.sign("RSA-SHA256", Buffer.from(body), key).toString("base64url")}`;
}
const keysFetch = async () => new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });

test("settings name secrets by variable, match people by email or Entra id, and refuse what is unclear", () => {
  assert.equal(normalizeTeamsBot(undefined).enabled, false);
  const on = normalizeTeamsBot({ app_id_env: "A", app_secret_env: "S", tenant_id_env: "T", people: [{ email: "Ana@Example.com", role: "approver" }, { aad_id: tenant }], digest_at: "09:00" }, { A: appId, S: "s", T: tenant });
  assert.deepEqual([on.enabled, on.people.map((p) => [p.email, p.aadId ? "id" : "", p.role]), on.approveGates], [true, [["ana@example.com", "", "approver"], ["", "id", "viewer"]], ["gate_implementation", "gate_pr"]]);
  assert.equal(normalizeTeamsBot({ app_id_env: "A", app_secret_env: "S", tenant_id_env: "T" }, { A: appId }).enabled, false, "all three are needed");
  assert.throws(() => normalizeTeamsBot({ people: [{ name: "x" }] }), /email or an aad_id/);
  assert.throws(() => normalizeTeamsBot({ people: [{ email: "nope" }] }), /not an email/);
  assert.throws(() => normalizeTeamsBot({ people: [{ email: "a@b.co", role: "boss" }] }), /viewer or approver/);
  assert.throws(() => normalizeTeamsBot({ people: [{ email: "a@b.co" }, { email: "A@B.co" }] }), /twice/);
  assert.throws(() => normalizeTeamsBot({ approve_gates: ["gate_x"] }), /gate_deploy/);
  assert.throws(() => normalizeTeamsBot({ tenant_id_env: "T" }, { T: "not-a-tenant" }), /tenant id/);
});

test("the Bot Framework token must be ours: right key, issuer, app, service address, and not expired", async () => {
  forgetKeys();
  const now = Date.now();
  assert.equal(await botTokenProblem(token(), appId, "https://smba.trafficmanager.net/emea", keysFetch, now), null);
  assert.match((await botTokenProblem(undefined, appId, "https://smba.trafficmanager.net/emea", keysFetch, now))!, /No bearer/);
  assert.match((await botTokenProblem(token({ aud: "other" }), appId, "https://smba.trafficmanager.net/emea", keysFetch, now))!, /different app/);
  assert.match((await botTokenProblem(token({ iss: "https://evil.example" }), appId, "https://smba.trafficmanager.net/emea", keysFetch, now))!, /not issued by the Bot Framework/);
  assert.match((await botTokenProblem(token({ exp: Math.floor(now / 1000) - 3600 }), appId, "https://smba.trafficmanager.net/emea", keysFetch, now))!, /expired/);
  assert.match((await botTokenProblem(token(), appId, "https://other.example", keysFetch, now))!, /different service address/);
  const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  assert.match((await botTokenProblem(token({}, other), appId, "https://smba.trafficmanager.net/emea", keysFetch, now))!, /signature is wrong/);
  assert.match((await botTokenProblem(token({}, privateKey, "unknown"), appId, "https://smba.trafficmanager.net/emea", keysFetch, now))!, /not one of the Bot Framework/);
  const none = `Bearer ${b64({ alg: "none" })}.${b64({ aud: appId })}.`;
  assert.match((await botTokenProblem(none, appId, "", keysFetch, now))!, /RS256|not readable|No bearer/);
  assert.match((await botTokenProblem(token(), "", "", keysFetch, now))!, /no app id/);
});

test("messages become markdown and cards, and activities become text or button taps, ignoring the rest", () => {
  assert.equal(toTeamsMarkdown("*Hello* there\nline two"), "**Hello** there\n\nline two");
  assert.equal(toTeamsMarkdown("2 * 3 * 4"), "2 * 3 * 4", "arithmetic is not bold");
  const card = adaptiveCard("*Pick*", [{ id: "approve:AB-1", title: "Approve" }]) as { attachments: Array<{ content: { actions: Array<{ data: { id: string } }> } }> };
  assert.equal(card.attachments[0].content.actions[0].data.id, "approve:AB-1");
  const base = { type: "message", id: "a1", serviceUrl: "https://smba.trafficmanager.net/emea/", from: { id: "29:x", name: "Ana", aadObjectId: "AAA" }, conversation: { id: "c1", conversationType: "channel" }, channelData: { tenant: { id: "T1" } } };
  const text = parseActivity({ ...base, text: "<at>Agent</at> status " })!;
  assert.deepEqual([text.message.kind, text.message.text, text.meta.conversationType, text.meta.tenantId, text.meta.aadId], ["text", "status", "channel", "t1", "aaa"]);
  assert.equal(parseActivity({ ...base, text: "", value: { id: "approve:AB-1" } })!.message.buttonId, "approve:AB-1");
  assert.equal(parseActivity({ ...base, type: "typing" }), null);
  assert.equal(parseActivity({ ...base, text: "  " }), null);
  assert.equal(parseActivity(null), null);
});

test("the client gets a token once, reuses it, sends to the conversation, and reads who a member is", async () => {
  const calls: Array<{ url: string; method: string; body?: any }> = [];
  let tokens = 0;
  const client = new TeamsClient({ appId, appSecret: "s", tenantId: tenant }, async (url, init) => {
    calls.push({ url: String(url), method: String(init?.method), body: init?.body && String(url).includes("/activities") ? JSON.parse(String(init.body)) : undefined });
    if (String(url).includes("oauth2")) { tokens += 1; return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 }); }
    if (String(url).includes("/members/")) return new Response(JSON.stringify({ email: "Ana@Example.com", objectId: "AAA", name: "Ana" }), { status: 200 });
    return new Response(JSON.stringify({ id: "m" }), { status: 200 });
  });
  const ref = { serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "a:1" };
  await client.sendText(ref, "*hi*");
  await client.sendButtons(ref, "pick", [{ id: "x", title: "X" }]);
  assert.equal(tokens, 1);
  assert.equal(calls[1].url, "https://smba.trafficmanager.net/emea/v3/conversations/a%3A1/activities");
  assert.equal(calls[1].body.text, "**hi**");
  assert.deepEqual(await client.member(ref, "29:x"), { email: "ana@example.com", aadId: "aaa", name: "Ana" });
  const refused = new TeamsClient({ appId, appSecret: "s", tenantId: tenant }, async () => new Response(JSON.stringify({ error_description: "bad secret\r\nTrace" }), { status: 401 }));
  await assert.rejects(() => refused.sendText(ref, "x"), /bad secret/);
});

test("the alert channel needs each person to have written to the bot once, and gives approvers buttons", async () => {
  const log: string[] = [];
  const client = { sendText: async (ref: { conversationId: string }) => { log.push(`text ${ref.conversationId}`); return {}; }, sendButtons: async (ref: { conversationId: string }) => { log.push(`buttons ${ref.conversationId}`); return {}; } };
  const settings = normalizeTeamsBot({ app_id_env: "A", app_secret_env: "S", tenant_id_env: "T", events: ["needs_approval"], people: [{ email: "ana@x.co", role: "approver" }, { email: "vik@x.co" }, { email: "new@x.co" }] }, { A: appId, S: "s", T: tenant });
  const chats = new Map([["ana@x.co", { serviceUrl: "u", conversationId: "c-ana", name: "Ana", at: "" }], ["vik@x.co", { serviceUrl: "u", conversationId: "c-vik", name: "Vik", at: "" }]]);
  const channel = teamsChannel(settings, client, { get: (id) => chats.get(id) }, (line) => log.push(`log ${line}`));
  await channel.send(runEndedMessage({ runId: "AB-1", storyKeys: ["AB-1"], status: "waiting", pendingGate: "gate_pr" })!);
  assert.deepEqual(log.slice(0, 2), ["buttons c-ana", "text c-vik"]);
  assert.match(log[2], /new@x\.co has not written to the bot yet/);
  assert.equal(channel.wants("failed"), false);
  await assert.rejects(() => teamsChannel(settings, client, { get: () => undefined }).send(runEndedMessage({ storyKeys: ["AB-1"], status: "failed" })!), /has not written/);
});

test("the Teams endpoint refuses unsigned messages, ignores strangers and other tenants, and answers a listed person in their own chat", async () => {
  forgetKeys();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "teams-"));
  const settings = normalizeTeamsBot({ app_id_env: "A", app_secret_env: "S", tenant_id_env: "T", people: [{ email: "ana@x.co", role: "approver" }] }, { A: appId, S: "s", T: tenant });
  const sent: Array<{ url: string; body: any }> = [];
  const fetchFn = (async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("botframework.com/v1/.well-known/keys")) return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
    if (u.includes("oauth2")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
    if (u.includes("/members/")) return new Response(JSON.stringify(u.includes("29%3Astranger") ? { email: "evil@else.com", objectId: "zzz" } : { email: "ana@x.co", objectId: "aaa" }), { status: 200 });
    if (u.includes("/activities")) { sent.push({ url: u, body: JSON.parse(String(init?.body)) }); return new Response("{}", { status: 200 }); }
    throw new Error(`unexpected ${u}`);
  }) as typeof fetch;
  const send = (response: http.ServerResponse, status: number, payload: unknown) => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(JSON.stringify(payload)); };
  const readRaw = (request: http.IncomingMessage) => new Promise<Buffer>((resolve) => { const chunks: Buffer[] = []; request.on("data", (c) => chunks.push(c)); request.on("end", () => resolve(Buffer.concat(chunks))); });
  const handler = startTeamsBot({ config: { teamsBot: settings, paths: { stateDir }, usage: { timeZone: "UTC" } } as never, keyPattern: /[A-Z]{2,}-\d+/, runs: () => [{ id: "AB-1", keys: ["AB-1"], summary: "Thing", status: "awaiting", gate: "gate_pr", updatedAt: new Date().toISOString() }], startStories: async () => [], resume: async () => [], pause: () => false, startReview: () => ({ id: "x" }), reviewResult: () => undefined, usageReport: async () => ({ alerts: [] }) as never, readRaw, send }, fetchFn)!;
  const server = http.createServer(async (request, response) => { if (!(await handler(request, response, new URL(request.url ?? "/", "http://x")))) send(response, 404, {}); });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/webhooks/teams`;
  const activity = (over: Record<string, unknown> = {}, from = "29:ana") => ({ type: "message", id: `id${Math.random()}`, text: "status", serviceUrl: "https://smba.trafficmanager.net/emea/", from: { id: from }, conversation: { id: "a:1", conversationType: "personal" }, channelData: { tenant: { id: tenant } }, ...over });
  const post = (body: unknown, auth?: string) => fetch(base, { method: "POST", body: JSON.stringify(body), headers: auth ? { Authorization: auth } : {} });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 150));
  try {
    assert.equal((await post(activity())).status, 401, "no token");
    assert.equal((await post(activity(), token({ aud: "other" }))).status, 401, "token for another app");
    assert.equal((await post(activity({ serviceUrl: "https://evil.example/" }), token())).status, 401, "token for another service address");
    assert.equal(sent.length, 0);
    assert.equal((await post(activity({}, "29:stranger"), token())).status, 200);
    await settle();
    assert.equal(sent.length, 0, "a stranger gets no reply");
    assert.equal((await post(activity({ channelData: { tenant: { id: "other" } } }), token())).status, 200);
    await settle();
    assert.equal(sent.length, 0, "another tenant gets no reply");
    assert.equal((await post(activity(), token())).status, 200);
    await settle();
    assert.equal(sent.length, 1);
    assert.match(sent[0].body.text, /\*\*Needs you \(1\)\*\*/);
    assert.equal(sent[0].url, "https://smba.trafficmanager.net/emea/v3/conversations/a%3A1/activities");
    const stored = JSON.parse(fs.readFileSync(path.join(stateDir, "teams-conversations.json"), "utf8"));
    assert.equal(stored["ana@x.co"].conversationId, "a:1");
    // In a channel the person is told to write privately, and nothing is run.
    assert.equal((await post(activity({ conversation: { id: "ch", conversationType: "channel" }, text: "<at>Bot</at> approve AB-1" }), token())).status, 200);
    await settle();
    assert.match(sent[1].body.text, /one-to-one chat/);
    // A tap on a card button comes back as a value, and approves a gate the settings allow.
    assert.equal((await post(activity({ text: "", value: { id: "details:AB-1" } }), token())).status, 200);
    await settle();
    assert.match(sent[2].body.text, /AB-1/);
    const audit = fs.readFileSync(path.join(stateDir, "teams-audit.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line));
    assert.deepEqual(audit.filter((entry) => entry.action === "ignored").map((entry) => entry.reason), ["not listed", "tenant"]);
  } finally {
    server.close();
  }
});

test("the app package is a real zip with a manifest for our bot and two PNG icons", async () => {
  const { teamsAppPackage, solidPng } = await import("../src/platform/teams/package.js");
  const zip = teamsAppPackage({ appId, name: "Engineering Agent", description: "Approve from Teams." });
  assert.equal(zip.readUInt32LE(0), 0x04034b50);
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 22 + 10), 3, "three files");
  const text = zip.toString("latin1");
  for (const name of ["manifest.json", "color.png", "outline.png"]) assert.ok(text.includes(name), name);
  assert.ok(text.includes(`"botId": "${appId}"`));
  const png = solidPng(32, [1, 2, 3]);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 32, "width");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zip-"));
  fs.writeFileSync(path.join(tmp, "app.zip"), zip);
  const { spawnSync } = await import("node:child_process");
  const listing = spawnSync("unzip", ["-t", path.join(tmp, "app.zip")], { encoding: "utf8" });
  if (listing.error === undefined) assert.match(listing.stdout, /No errors detected/, "a standard unzip accepts it");
});
