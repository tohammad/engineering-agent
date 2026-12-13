import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { runEndedMessage, quotaMessage, reviewDoneMessage } from "../src/platform/notify/cards.js";
import { Notifier } from "../src/platform/notify/notifier.js";
import { seal, settingsKey, unseal } from "../src/platform/usersettings/crypto.js";
import { UserAlerts } from "../src/platform/usersettings/delivery.js";
import { publicAlerts, saveAlerts } from "../src/platform/usersettings/service.js";
import { FileUserSettingsStore } from "../src/platform/usersettings/store.js";
import { defaultAlerts } from "../src/platform/usersettings/types.js";
import { applyAlertsInput, webhookProblem } from "../src/platform/usersettings/validate.js";

const key = Buffer.alloc(32, 7);
const good = "https://prod-12.westeurope.logic.azure.com:443/workflows/abc/triggers/manual/paths/invoke?sig=SECRETSIG";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "us-"));

test("a saved link is sealed with a real key, readable only with it, and any change to it is noticed", () => {
  const sealed = seal(good, key);
  assert.ok(!sealed.includes("SECRETSIG") && !sealed.includes("logic.azure.com"), "nothing readable is stored");
  assert.equal(unseal(sealed, key), good);
  assert.notEqual(seal(good, key), seal(good, key), "a fresh nonce each time");
  assert.equal(unseal(sealed, Buffer.alloc(32, 8)), null, "another key cannot read it");
  const parts = sealed.split(".");
  parts[3] = `${parts[3].slice(0, -2)}AA`;
  assert.equal(unseal(parts.join("."), key), null, "a changed one is refused, not read wrongly");
  assert.equal(unseal("garbage", key), null);
  assert.equal(settingsKey({}), null);
  assert.equal(settingsKey({ SETTINGS_ENCRYPTION_KEY: "a".repeat(64) })!.length, 32);
  assert.throws(() => settingsKey({ SETTINGS_ENCRYPTION_KEY: "short" }), /32 bytes/);
});

test("only a Teams link can be saved: https, Microsoft's hosts, no credentials, no addresses inside the network", () => {
  assert.equal(webhookProblem(good), null);
  assert.equal(webhookProblem("https://acme.webhook.office.com/webhookb2/xyz"), null);
  assert.equal(webhookProblem("https://default1234.12.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/x/triggers/manual/paths/invoke?sig=1"), null);
  for (const bad of ["http://prod-1.logic.azure.com/x", "https://evil.example/x", "https://prod-1.logic.azure.com.evil.example/x", "https://u:p@prod-1.logic.azure.com/x", "https://prod-1.logic.azure.com:8443/x", "https://169.254.169.254/latest/meta-data", "https://127.0.0.1/x", "https://localhost/x", "https://[::1]/x", "not a url", "file:///etc/passwd"]) assert.ok(webhookProblem(bad), bad);
  assert.equal(webhookProblem("https://hooks.gov.example/x", ["hooks.gov.example"]), null, "an administrator can allow another host on purpose");
});

test("a person's input is checked strictly, and a link is refused when the server has no key", () => {
  const apply = (input: object, k: Buffer | null = key) => applyAlertsInput(defaultAlerts, input, { key: k });
  assert.deepEqual(apply({ events: ["failed", "failed", "quota"] }).events, ["failed", "quota"]);
  assert.throws(() => apply({ events: ["bored"] }), /not an event/);
  assert.throws(() => apply({ events: "failed" }), /Choose which events/);
  assert.throws(() => apply({ scope: "everyone" }), /mine.*all/);
  assert.throws(() => apply({ quotaLevel: "loud" }), /warn, critical or exhausted/);
  assert.throws(() => apply({ quietHours: { from: "10pm", to: "07:00", timeZone: "UTC" } }), /24-hour times/);
  assert.throws(() => apply({ quietHours: { from: "22:00", to: "22:00", timeZone: "UTC" } }), /no quiet period/);
  assert.throws(() => apply({ quietHours: { from: "22:00", to: "07:00", timeZone: "Mars/Base" } }), /time zone/);
  assert.deepEqual(apply({ quietHours: { from: "22:00", to: "07:00", timeZone: "Asia/Kolkata", urgent: ["quota"] } }).quietHours, { from: "22:00", to: "07:00", timeZone: "Asia/Kolkata", urgent: ["quota"] });
  assert.equal(apply({ quietHours: null }).quietHours, null);
  assert.throws(() => apply({ teamsWebhookUrl: "https://evil.example/x" }), /Teams Workflows link/);
  assert.throws(() => apply({ teamsWebhookUrl: good }, null), /SETTINGS_ENCRYPTION_KEY/);
  const withLink = apply({ teamsWebhookUrl: good });
  assert.ok(withLink.teamsWebhookSealed && !JSON.stringify(withLink).includes("SECRETSIG"));
  assert.equal(applyAlertsInput(withLink, { scope: "all" }, { key }).teamsWebhookSealed, withLink.teamsWebhookSealed, "changing something else keeps the link");
  assert.equal(applyAlertsInput(withLink, { teamsWebhookUrl: null }, { key }).teamsWebhookSealed, undefined, "null removes it");
});

test("settings are kept per person, the link never comes back, and the file is private", async () => {
  const dir = tmp();
  const store = new FileUserSettingsStore(dir);
  const ana = await saveAlerts(store, "ana@x.co", { events: ["failed"], teamsWebhookUrl: good, scope: "all" }, { key });
  assert.deepEqual([ana.events, ana.scope, ana.webhook], [["failed"], "all", { saved: true, host: "prod-12.westeurope.logic.azure.com" }]);
  assert.ok(!JSON.stringify(ana).includes("SECRETSIG") && !JSON.stringify(ana).includes("workflows"), "the browser never sees the link");
  const vik = await saveAlerts(store, "vik@x.co", { events: ["completed"] }, { key });
  assert.deepEqual([vik.events, vik.webhook], [["completed"], { saved: false }]);
  assert.deepEqual((await store.get("ana@x.co"))!.alerts.events, ["failed"], "one person's save does not touch another's");
  const mode = fs.statSync(path.join(dir, "user-settings.json")).mode & 0o777;
  assert.equal(mode & 0o077, 0, "only the owner can read the file");
  assert.ok(!fs.readFileSync(path.join(dir, "user-settings.json"), "utf8").includes("SECRETSIG"), "the link is not in the file in the clear");
  assert.equal(publicAlerts(undefined, key).webhook.saved, false);
});

async function channel(over: { quiet?: object; scope?: "mine" | "all"; events?: string[] } = {}) {
  const dir = tmp();
  const store = new FileUserSettingsStore(dir);
  await saveAlerts(store, "ana@x.co", { events: over.events ?? ["failed", "completed", "review_done", "quota"], scope: over.scope ?? "mine", teamsWebhookUrl: good, ...(over.quiet ? { quietHours: over.quiet } : {}) }, { key });
  await saveAlerts(store, "vik@x.co", { events: ["failed", "completed"], scope: "mine", teamsWebhookUrl: good.replace("abc", "vik") }, { key });
  const posts: Array<{ url: string; title: string }> = [];
  const alerts = new UserAlerts({ store, key, product: "Agent", consoleUrl: "", heldFile: path.join(dir, "held.json"), post: async (url, body) => { posts.push({ url, title: (body as { attachments: Array<{ content: { body: Array<{ text?: string }> } }> }).attachments[0].content.body[1].text! }); return { ok: true, status: 200 }; } });
  await alerts.refresh();
  return { alerts, posts, store, dir };
}

test("each person hears about their own things, only the kinds they chose, and quota at their level", async () => {
  const { alerts, posts } = await channel();
  await alerts.send(runEndedMessage({ owner: "ana@x.co", storyKeys: ["AB-1"], status: "failed", message: "x" })!);
  assert.deepEqual(posts.map((p) => p.url.includes("vik")), [false], "Ana's run goes to Ana, not Vik");
  posts.length = 0;
  await alerts.send(runEndedMessage({ owner: "Vik@X.co", storyKeys: ["AB-2"], status: "completed" })!);
  assert.deepEqual(posts.map((p) => p.url.includes("vik")), [true], "the match ignores case");
  posts.length = 0;
  await alerts.send(runEndedMessage({ storyKeys: ["AB-3"], status: "failed", message: "x" })!);
  assert.equal(posts.length, 0, "a run nobody owns goes to no one who chose only their own");
  await alerts.send(reviewDoneMessage({ id: "r", requestedBy: "ana@x.co", status: "done", repository: "s", pullRequestId: "1", rating: { score: 70, label: "Good", verdict: "approve" } }));
  assert.equal(posts.length, 1, "a review goes to who asked for it");
  posts.length = 0;
  await alerts.send(quotaMessage({ level: "warn", title: "claude: daily tokens 82% used", detail: "d" }));
  assert.equal(posts.length, 0, "warn is below the critical level");
  await alerts.send(quotaMessage({ level: "critical", title: "claude: daily tokens 96% used", detail: "d" }));
  assert.equal(posts.length, 1, "only Ana chose quota");
});

test("someone who chose everything hears everything, including runs nobody owns", async () => {
  const { alerts, posts } = await channel({ scope: "all" });
  await alerts.send(runEndedMessage({ storyKeys: ["AB-3"], status: "failed", message: "x" })!);
  assert.deepEqual(posts.map((p) => p.url.includes("vik")), [false]);
});

test("a person's own quiet hours hold their alerts and send one summary, without holding anyone else's", async () => {
  const { alerts, posts } = await channel({ quiet: { from: "22:00", to: "07:00", timeZone: "UTC", urgent: [] } });
  const night = new Date("2026-10-30T23:30:00Z");
  await alerts.send(runEndedMessage({ owner: "ana@x.co", storyKeys: ["AB-1"], status: "completed" })!, night);
  await alerts.send(runEndedMessage({ owner: "ana@x.co", storyKeys: ["AB-2"], status: "failed", message: "x" })!, night);
  await alerts.send(runEndedMessage({ owner: "vik@x.co", storyKeys: ["AB-9"], status: "completed" })!, night);
  assert.deepEqual(posts.map((p) => p.url.includes("vik")), [true], "Vik has no quiet hours, so he is told at once");
  await alerts.flush(new Date("2026-10-31T03:00:00Z"));
  assert.equal(posts.length, 1, "still night for Ana");
  await alerts.flush(new Date("2026-10-31T07:00:00Z"));
  assert.equal(posts.length, 2);
  assert.equal(posts[1].title, "While you were away: 2 updates");
  await alerts.flush(new Date("2026-10-31T07:01:00Z"));
  assert.equal(posts.length, 2, "not sent twice");
});

test("one person's broken link never stops another's, and a link that is not Microsoft's is never posted to", async () => {
  const dir = tmp();
  const store = new FileUserSettingsStore(dir);
  await saveAlerts(store, "ana@x.co", { events: ["failed"], scope: "all", teamsWebhookUrl: good }, { key });
  await saveAlerts(store, "vik@x.co", { events: ["failed"], scope: "all", teamsWebhookUrl: good.replace("abc", "vik") }, { key });
  // Tampering: someone with write access to the database swaps Ana's link for an internal address.
  const stored = (await store.get("ana@x.co"))!;
  await store.set({ ...stored, alerts: { ...stored.alerts, teamsWebhookSealed: seal("https://169.254.169.254/latest/meta-data", key) } });
  const posted: string[] = [];
  const logs: string[] = [];
  const alerts = new UserAlerts({ store, key, product: "Agent", consoleUrl: "", post: async (url) => { posted.push(url); return { ok: true, status: 200 }; }, log: (line) => logs.push(line) });
  await alerts.refresh();
  await alerts.send(runEndedMessage({ storyKeys: ["AB-1"], status: "failed", message: "x" })!);
  assert.deepEqual(posted.map((url) => url.includes("vik")), [true], "only Vik's went out");
  assert.ok(logs.some((line) => line.includes("ana@x.co") && /cannot be used/.test(line)));
  assert.deepEqual(await alerts.test("ana@x.co"), { ok: false, message: "It did not go through: the saved link cannot be used." });
  assert.equal((await alerts.test("nobody@x.co")).ok, false);
  assert.equal((await alerts.test("vik@x.co")).ok, true);
  const noKey = new UserAlerts({ store, key: null, product: "Agent", consoleUrl: "" });
  await noKey.refresh();
  assert.equal(noKey.wants("failed"), false, "without a key nothing can be read, so nothing is sent");
});

test("personal alerts follow their own quiet hours, not the installation's, and the installation's summary does not reach them", async () => {
  const { alerts, posts } = await channel();
  const notifier = new Notifier();
  const shared: string[] = [];
  notifier.post = async (_url, body) => { shared.push((body as { attachments: Array<{ content: { body: Array<{ text?: string }> } }> }).attachments[0].content.body[1].text!); return { ok: true, status: 200 }; };
  notifier.configure({ teamsWebhookUrl: "https://x.example/h", consoleUrl: "", events: ["completed", "failed"], quotaLevel: "critical", quietHours: { from: "00:00", to: "23:59", timeZone: "UTC", urgent: [] }, webhookHosts: [] }, "Agent");
  notifier.addChannel(alerts);
  const message = runEndedMessage({ owner: "ana@x.co", storyKeys: ["AB-1"], status: "completed" })!;
  await notifier.send(message, "k", new Date("2026-10-30T12:00:00Z").getTime());
  assert.equal(shared.length, 0, "the installation's channel is held in its quiet hours");
  assert.equal(posts.length, 1, "Ana, who set no quiet hours of her own, is told at once");
  assert.equal(await notifier.flushHeld(new Date("2026-10-31T23:59:30Z")), 1, "when the installation's quiet hours end its channel gets the summary");
  assert.equal(shared.length, 1);
  assert.equal(posts.length, 1, "and Ana does not get a second, summary copy");
});
