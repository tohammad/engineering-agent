import assert from "node:assert/strict";
import test from "node:test";

import { quotaMessage, runEndedMessage, teamsCard } from "../src/platform/notify/cards.js";
import { Notifier } from "../src/platform/notify/notifier.js";
import { newQuotaAlerts } from "../src/platform/notify/quota.js";
import { normalizeNotifications } from "../src/platform/notify/settings.js";

test("notification settings name the variable, check the URL, and reject unknown events", () => {
  assert.equal(normalizeNotifications(undefined).teamsWebhookUrl, "");
  const on = normalizeNotifications({ teams_webhook_env: "HOOK", console_url: "http://localhost:5174/", events: ["failed", "quota"] }, { HOOK: "https://example.webhook.office.com/x" });
  assert.deepEqual([on.teamsWebhookUrl, on.consoleUrl, on.events], ["https://example.webhook.office.com/x", "http://localhost:5174", ["failed", "quota"]]);
  assert.equal(normalizeNotifications({ teams_webhook_env: "HOOK" }, {}).teamsWebhookUrl, "", "a variable that is not set turns it off, not an error");
  assert.throws(() => normalizeNotifications({ teams_webhook_env: "HOOK" }, { HOOK: "http://insecure" }), /https/);
  assert.equal(normalizeNotifications({ enabled: false, teams_webhook_env: "HOOK" }, { HOOK: "https://example.webhook.office.com/x" }).teamsWebhookUrl, "", "enabled: false turns it off even with the URL set");
  assert.throws(() => normalizeNotifications({ events: ["bored"] }), /Use needs_approval/);
  assert.throws(() => normalizeNotifications({ quota_level: "loud" }), /warn, critical or exhausted/);
});

test("a run that stopped becomes the right message, and a pause nobody needs to hear about becomes none", () => {
  assert.equal(runEndedMessage({ storyKeys: ["A-1"], status: "waiting" }), undefined);
  const gate = runEndedMessage({ storyKeys: ["A-1"], status: "waiting", pendingGate: "gate_pr" })!;
  assert.equal(gate.event, "needs_approval");
  assert.match(gate.title, /A-1 needs your approval/);
  assert.match(gate.text, /the pull request/);
  assert.equal(runEndedMessage({ storyKeys: ["A-1", "A-2"], status: "completed" })!.title, "A-1, A-2 is done");
  const failed = runEndedMessage({ storyKeys: ["A-1"], status: "failed", message: "x".repeat(900) })!;
  assert.equal(failed.event, "failed");
  assert.equal(failed.text.length, 400);
});

test("the Teams card carries the headline, the facts and a link only when the console address is known", () => {
  const message = runEndedMessage({ storyKeys: ["A-1"], status: "completed", application: "Shop" })!;
  const withLink = teamsCard(message, "Agent", "http://c") as { attachments: Array<{ content: { body: Array<{ text?: string }>; actions?: Array<{ url: string }> } }> };
  assert.equal(withLink.attachments[0].content.body[1].text, "A-1 is done");
  assert.equal(withLink.attachments[0].content.actions?.[0].url, "http://c/#tasks");
  assert.equal((teamsCard(message, "Agent", "") as typeof withLink).attachments[0].content.actions, undefined);
});

test("quota messages go out when an alert is new or worse, not every time it is seen", () => {
  const seen = new Map<string, number>();
  const warn = { level: "warn" as const, title: "claude: daily tokens 82% used", detail: "d" };
  assert.deepEqual(newQuotaAlerts([warn], seen, "critical"), [], "below the chosen level");
  const critical = { level: "critical" as const, title: "claude: daily tokens 96% used", detail: "d" };
  assert.equal(newQuotaAlerts([critical], seen, "critical").length, 1, "it got worse");
  assert.equal(newQuotaAlerts([{ ...critical, title: "claude: daily tokens 97% used" }], seen, "critical").length, 0, "same level, not again");
  const exhausted = { level: "exhausted" as const, title: "claude: daily tokens limit reached", detail: "d" };
  assert.equal(newQuotaAlerts([exhausted], seen, "critical").length, 1);
  newQuotaAlerts([], seen, "critical");
  assert.equal(newQuotaAlerts([critical], seen, "critical").length, 1, "gone and back is announced again");
  assert.equal(quotaMessage(exhausted).event, "quota");
});

test("the notifier skips events it was not asked for, drops repeats, and never throws", async () => {
  const sent: unknown[] = [];
  const notifier = new Notifier();
  const logged: string[] = [];
  notifier.log = (line) => logged.push(line);
  notifier.post = async (_url, body) => { sent.push(body); return { ok: true, status: 200 }; };
  const message = runEndedMessage({ storyKeys: ["A-1"], status: "failed", message: "boom" })!;
  assert.equal(await notifier.send(message), false, "off until configured");
  notifier.configure({ teamsWebhookUrl: "https://x.example/h", consoleUrl: "", events: ["failed"], quotaLevel: "critical", quietHours: null, webhookHosts: [] }, "Agent");
  assert.equal(await notifier.send(message, "k", 1000), true);
  assert.equal(await notifier.send(message, "k", 2000), false, "the same thing within the hour");
  assert.equal(await notifier.send(message, "k", 1000 + 3_700_000), true);
  assert.equal(await notifier.send(runEndedMessage({ storyKeys: ["A-1"], status: "completed" })!), false, "completed was not asked for");
  assert.equal(sent.length, 2);
  notifier.post = async () => { throw new Error("offline"); };
  assert.equal(await notifier.send(message, "k2"), false);
  notifier.post = async () => ({ ok: false, status: 400 });
  assert.equal(await notifier.send(message, "k3"), false);
  assert.ok(logged.some((line) => line.includes("offline")) && logged.some((line) => line.includes("HTTP 400")));
  assert.match(await notifier.test(), /HTTP 400/);
});

import { reviewDoneMessage } from "../src/platform/notify/cards.js";

test("a finished run says what a person needs to decide: the root cause, the pull request, the review, the tests, where it went", () => {
  const cause = { summary: "The export loop reads the whole file into memory before streaming it.", confidence: "high" as const, suspectFiles: ["a/export.ts", "a/stream.ts", "a/x.ts", "a/y.ts"], proposedFix: "Stream the rows in chunks." };
  const investigated = runEndedMessage({ storyKeys: ["AB-1"], status: "completed", summary: "Export fails on large files", rootCause: cause, application: "Shop" })!;
  assert.equal(investigated.title, "AB-1: root cause found (high confidence)");
  assert.match(investigated.text, /Export fails on large files\n.*reads the whole file/s);
  assert.deepEqual(investigated.facts!.map((f) => f.title), ["Likely files", "Proposed fix", "Application"]);
  assert.equal(investigated.facts![0].value, "a/export.ts, a/stream.ts, a/x.ts");
  assert.equal(runEndedMessage({ storyKeys: ["AB-1"], status: "completed", rootCause: { ...cause, confidence: "low" } })!.tone, "attention", "a low-confidence cause is not shown as good news");

  const fixed = runEndedMessage({ storyKeys: ["AB-2"], status: "completed", rootCause: cause, pullRequests: ["https://x/pr/9"], review: { passed: true, rounds: 2 }, tests: { passed: 40, failed: 0 } })!;
  assert.equal(fixed.title, "AB-2: bug fixed, pull request ready");
  assert.deepEqual(fixed.facts, [{ title: "Pull request", value: "https://x/pr/9" }, { title: "Review", value: "passed after 2 rounds" }, { title: "Tests", value: "40 passed, 0 failed" }]);

  const done = runEndedMessage({ storyKeys: ["AB-3"], status: "completed", summary: "Notes autosave", pullRequests: ["https://x/pr/3"], deployment: { environment: "uat", result: "SUCCESS" } })!;
  assert.match(done.text, /^Notes autosave/);
  assert.deepEqual(done.facts!.map((f) => f.value), ["https://x/pr/3", "uat: success"]);

  const waiting = runEndedMessage({ runId: "AB-4", storyKeys: ["AB-4"], status: "waiting", pendingGate: "gate_pr", summary: "Trim helper", review: { passed: false, rounds: 1 }, tests: { passed: 3, failed: 1 } })!;
  assert.match(waiting.text, /Trim helper\nThe agent stopped before the pull request/);
  assert.equal(waiting.facts!.find((f) => f.title === "Review")!.value, "has open findings");

  const failed = runEndedMessage({ storyKeys: ["AB-5"], status: "failed", summary: "Thing", failedPhase: "integration_testing", message: "Suite local-api failed" })!;
  assert.match(failed.text, /Stopped at integration testing\. Suite local-api failed/);
});

test("a finished PR review says the rating against the bar, what was found, and how big the change is", () => {
  const good = reviewDoneMessage({ id: "r", status: "done", repository: "service", pullRequestId: "142", title: "Order Summary tab", author: "Ana", files: 12, additions: 340, deletions: 20, rating: { score: 91, label: "Strong", verdict: "approve", bar: 80, meetsBar: true }, issues: [{ severity: "minor", title: "naming" }] });
  assert.equal(good.event, "review_done");
  assert.equal(good.title, "PR review 91/100: approve");
  assert.equal(good.tone, "good");
  assert.match(good.text, /service #142: Order Summary tab, by Ana/);
  assert.deepEqual(good.facts!.map((f) => f.value), ["91/100, Strong (bar 80, met)", "0 blocker, 0 major, 1 minor", "12 files, +340 -20"]);
  const bad = reviewDoneMessage({ id: "r", status: "done", repository: "s", pullRequestId: "1", rating: { score: 52, label: "Weak", verdict: "request_changes", bar: 70, meetsBar: false }, issues: [{ severity: "blocker", title: "SQL injection in search" }, { severity: "major", title: "No tests" }, { severity: "major", title: "N+1 query" }, { severity: "major", title: "Magic numbers" }] });
  assert.equal(bad.title, "PR review 52/100: request changes");
  assert.equal(bad.tone, "warning");
  assert.equal(bad.facts!.find((f) => f.title === "Main ones")!.value, "SQL injection in search; No tests; N+1 query", "only the three that matter");
  const failed = reviewDoneMessage({ id: "r", status: "failed", repository: "s", pullRequestId: "1", error: "Bitbucket returned no changes" });
  assert.equal(failed.title, "Review of s #1 did not finish");
  assert.match(failed.text, /no changes/);
});

test("the review card carries the score as a ring image, in the console's colours, with the number beside it", async () => {
  const { ringColor, ringPng } = await import("../src/platform/notify/ring.js");
  assert.deepEqual([92, 75, 61, 20].map((score) => ringColor(score).name), ["Good", "Accent", "Warning", "Attention"]);
  const png = ringPng(61);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.equal(png.readUInt32BE(16), 128);
  assert.ok(png.length < 8000, "small enough for a webhook");
  // Decode and look at three pixels: the arc at the top right (filled), the track at the left (faint), the middle (empty).
  const zlib = await import("node:zlib");
  const data = zlib.inflateSync(Buffer.concat((() => { const out: Buffer[] = []; let at = 8; while (at < png.length) { const length = png.readUInt32BE(at); if (png.subarray(at + 4, at + 8).toString() === "IDAT") out.push(png.subarray(at + 8, at + 8 + length)); at += 12 + length; } return out; })()));
  const pixel = (x: number, y: number) => { const o = y * (1 + 128 * 4) + 1 + x * 4; return [data[o], data[o + 1], data[o + 2], data[o + 3]]; };
  const ring = 128 * 0.4;
  const arc = pixel(Math.round(64 + ring * Math.sin(0.5)), Math.round(64 - ring * Math.cos(0.5)));
  assert.deepEqual([arc[0], arc[1], arc[2]], [245, 158, 11]);
  assert.equal(arc[3], 255, "the arc is solid");
  const track = pixel(Math.round(64 - ring), 64);
  assert.ok(track[3] > 50 && track[3] < 120, "the unscored part is a faint track");
  assert.equal(pixel(64, 64)[3], 0, "the middle is transparent");
  const message = reviewDoneMessage({ id: "r", status: "done", repository: "s", pullRequestId: "1", rating: { score: 61, label: "Fair", verdict: "request_changes" } });
  assert.deepEqual(message.gauge, { score: 61, label: "Fair" });
  const card = teamsCard(message, "Agent", "") as { attachments: Array<{ content: { body: Array<{ type: string; columns?: Array<{ items: Array<{ url?: string; text?: string }> }> }> } }> };
  const set = card.attachments[0].content.body.find((item) => item.type === "ColumnSet")!;
  assert.match(set.columns![0].items[0].url!, /^data:image\/png;base64,iVBOR/);
  assert.equal(set.columns![1].items[0].text, "61");
  const plain = teamsCard({ ...message, gauge: undefined }, "Agent", "") as typeof card;
  assert.equal(plain.attachments[0].content.body.some((item) => item.type === "ColumnSet"), false, "no ring without a score");
});

import { inQuietHours, summaryMessage, HeldMessages } from "../src/platform/notify/quiet.js";
import type { QuietHours } from "../src/platform/notify/settings.js";

test("quiet hours are read strictly, default to the usage time zone, and can cross midnight", () => {
  const on = normalizeNotifications({ quiet_hours: { from: "22:00", to: "07:00", urgent: ["quota"] } }, {}, "Asia/Kolkata");
  assert.deepEqual(on.quietHours, { from: "22:00", to: "07:00", timeZone: "Asia/Kolkata", urgent: ["quota"] });
  assert.equal(normalizeNotifications({}, {}).quietHours, null);
  assert.equal(normalizeNotifications({ quiet_hours: { enabled: false, from: "22:00", to: "07:00" } }, {}).quietHours, null);
  assert.throws(() => normalizeNotifications({ quiet_hours: { from: "10pm", to: "07:00" } }), /24-hour times/);
  assert.throws(() => normalizeNotifications({ quiet_hours: { from: "22:00", to: "22:00" } }), /no quiet period/);
  assert.throws(() => normalizeNotifications({ quiet_hours: { from: "22:00", to: "07:00", timezone: "Mars/Base" } }), /not a time zone/);
  assert.throws(() => normalizeNotifications({ quiet_hours: { from: "22:00", to: "07:00", urgent: ["bored"] } }), /Use needs_approval/);
  const night: QuietHours = { from: "22:00", to: "07:00", timeZone: "Asia/Kolkata", urgent: [] };
  const at = (utc: string) => inQuietHours(new Date(utc), night);
  assert.deepEqual([at("2026-10-30T16:29:00Z"), at("2026-10-30T16:30:00Z"), at("2026-10-30T22:00:00Z"), at("2026-10-31T01:29:00Z"), at("2026-10-31T01:30:00Z")], [false, true, true, true, false], "22:00 to 07:00 in India is 16:30 to 01:30 UTC");
  assert.equal(inQuietHours(new Date("2026-10-30T13:00:00Z"), { from: "12:00", to: "14:00", timeZone: "UTC", urgent: [] }), true, "a same-day period");
});

test("in quiet hours messages are held and sent as one summary when the hours end, and urgent ones go at once", async () => {
  const sent: Array<{ title: string; text: string; facts?: Array<{ title: string; value: string }> }> = [];
  const notifier = new Notifier();
  notifier.post = async (_url, body) => { const content = (body as { attachments: Array<{ content: { body: Array<{ text?: string; facts?: Array<{ title: string; value: string }> }> } }> }).attachments[0].content.body; sent.push({ title: content[1].text!, text: content[2].text!, facts: content.find((item) => item.facts)?.facts }); return { ok: true, status: 200 }; };
  const dir = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "held-"));
  const heldFile = (await import("node:path")).join(dir, "held.json");
  const settings = { webhookHosts: [] as string[], teamsWebhookUrl: "https://x.example/h", consoleUrl: "", events: ["needs_approval", "completed", "failed", "quota", "review_done"] as const, quotaLevel: "critical" as const, quietHours: { from: "22:00", to: "07:00", timeZone: "UTC", urgent: ["quota" as const] } };
  notifier.configure({ ...settings, events: [...settings.events] }, "Agent", heldFile);
  const night = new Date("2026-10-30T23:00:00Z").getTime();
  const done = runEndedMessage({ storyKeys: ["AB-1"], status: "completed", summary: "Trim helper" })!;
  const waiting = runEndedMessage({ runId: "AB-2", storyKeys: ["AB-2"], status: "waiting", pendingGate: "gate_pr" })!;
  const failed = runEndedMessage({ storyKeys: ["AB-3"], status: "failed", message: "boom" })!;
  assert.equal(await notifier.send(done, "a", night), true);
  assert.equal(await notifier.send(waiting, "b", night + 60_000), true);
  assert.equal(await notifier.send(failed, "c", night + 120_000), true);
  assert.equal(await notifier.send(quotaMessage({ level: "critical", title: "claude: daily tokens 96% used", detail: "d" }), "q", night + 180_000), true);
  assert.deepEqual(sent.map((item) => item.title), ["claude: daily tokens 96% used"], "only the urgent one went at once");
  assert.equal(await notifier.flushHeld(new Date("2026-10-31T03:00:00Z")), 0, "still night");
  assert.equal(await notifier.flushHeld(new Date("2026-10-31T07:00:00Z")), 3, "the morning");
  assert.equal(sent.length, 2);
  assert.equal(sent[1].title, "While you were away: 3 updates");
  assert.match(sent[1].text, /AB-2 needs your approval\n\n• AB-3 failed\n\n• AB-1 is done/, "what needs you first");
  assert.deepEqual(sent[1].facts, [{ title: "Need you", value: "1" }, { title: "Failed", value: "1" }, { title: "Finished", value: "1" }]);
  assert.equal(await notifier.flushHeld(new Date("2026-10-31T07:05:00Z")), 0, "not sent twice");
  // Held across a restart: a new notifier reads the same file.
  await notifier.send(done, "d", new Date("2026-11-01T23:00:00Z").getTime());
  const again = new Notifier();
  again.post = notifier.post;
  again.configure({ ...settings, events: [...settings.events] }, "Agent", heldFile);
  assert.equal(await again.flushHeld(new Date("2026-11-02T08:00:00Z")), 1);
});

test("the summary lists a repeated thing once and says how many more there are", () => {
  const many = Array.from({ length: 15 }, (_, i) => runEndedMessage({ storyKeys: [`AB-${i}`], status: "completed" })!);
  const summary = summaryMessage([...many, many[0]]);
  assert.equal(summary.title, "While you were away: 15 updates");
  assert.match(summary.text, /…and 3 more$/);
  assert.equal(new HeldMessages(undefined).all().length, 0);
});
