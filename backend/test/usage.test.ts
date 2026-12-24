import assert from "node:assert/strict";
import test from "node:test";
import { PlanSnapshot, UsageEvent, defaultThresholds } from "../src/platform/usage/types.js";
import { breakdownBy, buildAccountStatus, dailySeries, dayWindow, evaluateLimit, formatMetric, levelFor, monthWindow, pacePerHour, planWindowStatuses, tally, validTimeZone, zonedToUtc } from "../src/platform/usage/windows.js";

const event = (at: string, over: Partial<UsageEvent> = {}): UsageEvent => ({ id: `${at}-${Math.random()}`, at, accountId: "claude", engine: "claude", models: {}, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1, ...over });
const T = defaultThresholds;

test("a day is the zone's own day, including the half-hour zones and the day the clocks change", () => {
  const india = dayWindow(new Date("2026-10-30T20:00:00Z"), "Asia/Kolkata");
  assert.equal(india.start.toISOString(), "2026-10-30T18:30:00.000Z", "01:30 on the 31st in India: the day began at midnight there");
  assert.equal(india.end.toISOString(), "2026-10-31T18:30:00.000Z");
  assert.equal(dayWindow(new Date("2026-10-30T18:29:59Z"), "Asia/Kolkata").start.toISOString(), "2026-10-29T18:30:00.000Z", "one second before midnight is still the earlier day");
  // Daylight saving ends in New York on 1 November 2026: that day has 25 hours.
  const ny = dayWindow(new Date("2026-11-01T12:00:00Z"), "America/New_York");
  assert.equal(ny.start.toISOString(), "2026-11-01T04:00:00.000Z");
  assert.equal(ny.end.toISOString(), "2026-11-02T05:00:00.000Z");
  assert.equal((ny.end.getTime() - ny.start.getTime()) / 3_600_000, 25);
  assert.equal(dayWindow(new Date("2026-10-30T12:00:00Z"), "UTC").start.toISOString(), "2026-10-30T00:00:00.000Z");
  assert.equal(zonedToUtc(2026, 10, 32, 0, 0, "UTC").toISOString(), "2026-11-01T00:00:00.000Z", "day 32 rolls into the next month");
  assert.equal(validTimeZone("Asia/Kolkata"), true);
  assert.equal(validTimeZone("Mars/Olympus"), false);
});

test("a plan's month can start on any day, and the calendar month is the day-1 case", () => {
  const at = (iso: string, startsOn?: number) => { const w = monthWindow(new Date(iso), "UTC", startsOn); return [w.start.toISOString().slice(0, 10), w.end.toISOString().slice(0, 10)]; };
  assert.deepEqual(at("2026-10-30T12:00:00Z"), ["2026-10-01", "2026-11-01"]);
  assert.deepEqual(at("2026-10-10T12:00:00Z", 15), ["2026-09-15", "2026-10-15"], "before the 15th: the month that began last month");
  assert.deepEqual(at("2026-10-15T00:00:00Z", 15), ["2026-10-15", "2026-11-15"], "on the 15th: a new month");
  assert.deepEqual(at("2026-01-05T12:00:00Z", 15), ["2025-12-15", "2026-01-15"], "across the new year");
  assert.deepEqual(at("2026-10-30T12:00:00Z", 31), ["2026-10-28", "2026-11-28"], "31 is held to 28 so every month has the day");
});

test("tokens are input, output and cache writes; cache reads are kept apart", () => {
  const events = [event("2026-10-30T01:00:00Z", { cacheReadTokens: 900_000, cacheWriteTokens: 200 }), event("2026-10-29T23:00:00Z"), event("2026-10-30T05:00:00Z", { unmetered: true, inputTokens: 0, outputTokens: 0, costUsd: 0 })];
  const day = tally(events, new Date("2026-10-30T00:00:00Z"), new Date("2026-10-31T00:00:00Z"));
  assert.equal(day.tokens, 1000 + 500 + 200);
  assert.equal(day.cacheReadTokens, 900_000);
  assert.equal(day.runs, 2, "the call from the day before is not in it");
  assert.equal(day.unmetered, 1);
  assert.equal(day.costUsd, 1);
});

test("levels change at the warning and critical thresholds and at the limit", () => {
  assert.deepEqual([0, 79.9, 80, 94.9, 95, 99.9, 100, 140].map((p) => levelFor(p, T)), ["ok", "ok", "warn", "warn", "critical", "critical", "exhausted", "exhausted"]);
  assert.equal(levelFor(70, { ...T, warnAt: 60 }), "warn", "the thresholds are settings");
});

test("the pace is what was used in the last few hours, and one burst is not a rate", () => {
  const now = new Date("2026-10-30T12:00:00Z");
  const steady = [event("2026-10-30T09:30:00Z"), event("2026-10-30T10:30:00Z"), event("2026-10-30T11:30:00Z")];
  assert.equal(Math.round(pacePerHour(steady, "tokens", now)), Math.round((1500 * 3) / 2.5), "since the first call in the window, 2.5 hours");
  assert.equal(pacePerHour([], "tokens", now), 0);
  assert.equal(pacePerHour([event("2026-10-30T11:59:00Z")], "tokens", now), 1500 / 0.5, "a call a minute ago is spread over at least half an hour");
  assert.equal(pacePerHour([event("2026-10-30T05:00:00Z")], "tokens", now), 0, "nothing in the last three hours");
  assert.equal(pacePerHour(steady, "runs", now), 3 / 2.5);
});

const limit = (over: Partial<Parameters<typeof evaluateLimit>[0]>) => evaluateLimit({ metric: "tokens", window: "day", used: 0, limit: 10_000, events: [], start: new Date("2026-10-30T00:00:00Z"), end: new Date("2026-10-31T00:00:00Z"), now: new Date("2026-10-30T12:00:00Z"), timeZone: "UTC", thresholds: T, ...over });

test("a daily limit warns when it will run out soon at the current pace, before the percentage is high", () => {
  // 4,500 used of 6,000, at 1,800 an hour (4,500 over the 2.5 hours since the first call): the last 1,500 is 50 minutes away.
  const now = new Date("2026-10-30T12:00:00Z");
  const events = [event("2026-10-30T09:30:00Z"), event("2026-10-30T10:30:00Z"), event("2026-10-30T11:30:00Z")];
  const soon = limit({ used: 4500, events, limit: 6000, now });
  assert.equal(soon.level, "warn", "75% is below the threshold, but it runs out in under an hour");
  assert.equal(soon.message, "Today, 4.5K of 6.0K tokens used (75%). At the pace of the last few hours you will reach it around 12:50 PM.");
  assert.ok(soon.exhaustsAt);
  // The same use with a limit far away does not warn.
  const far = limit({ used: 4500, events, limit: 100_000, now });
  assert.equal(far.level, "ok");
  assert.equal(far.exhaustsAt, undefined, "it would not run out before the day ends");
  assert.doesNotMatch(far.message, /At the pace/);
  // Used up.
  const done = limit({ used: 10_000, limit: 10_000 });
  assert.equal(done.level, "exhausted");
  assert.match(done.message, /Today's tokens limit is used up/);
  // By percentage alone.
  assert.equal(limit({ used: 8200 }).level, "warn");
  assert.equal(limit({ used: 9600 }).level, "critical");
  assert.equal(limit({ used: 100, limit: 0 }).percent, 0, "no limit, no percentage");
});

test("a monthly limit warns when, at the pace so far, it is used up days before the month ends", () => {
  const start = new Date("2026-10-01T00:00:00Z");
  const end = new Date("2026-11-01T00:00:00Z");
  const now = new Date("2026-10-11T00:00:00Z");
  const base = { window: "month" as const, metric: "costUsd" as const, start, end, now, events: [], limit: 300 };
  // $100 in 10 days is $10 a day: $300 is gone on day 30, one day before the end: not early enough to warn.
  const justOn = evaluateLimit({ ...base, used: 100, timeZone: "UTC", thresholds: T });
  assert.equal(justOn.level, "ok");
  // $150 in 10 days: gone on day 20, ten days early.
  const early = evaluateLimit({ ...base, used: 150, timeZone: "UTC", thresholds: T });
  assert.equal(early.level, "warn");
  assert.match(early.message, /This month, \$150 of \$300 spend used \(50%\)\. On the pace so far you will use all of it around Oct 21, 11 days before it resets\./);
  assert.equal(early.exhaustsAt, "2026-10-21T00:00:00.000Z");
  assert.equal(evaluateLimit({ ...base, used: 0, timeZone: "UTC", thresholds: T }).exhaustsAt, undefined, "nothing used, nothing projected");
  assert.equal(evaluateLimit({ ...base, used: 150, timeZone: "UTC", thresholds: { ...T, monthLeadDays: 12 } }).level, "ok", "the lead time is a setting");
});

test("a plan's own windows are shown with the same levels, and a window that has ended is not shown as full", () => {
  const now = new Date("2026-10-30T12:00:00Z");
  const snapshot: PlanSnapshot = { accountId: "claude", at: "2026-10-30T11:50:00Z", subscription: "max", windows: [
    { type: "five_hour", utilization: 91, resetsAt: "2026-10-30T15:00:00Z" },
    { type: "seven_day", utilization: 40, resetsAt: "2026-11-03T00:00:00Z" },
    { type: "seven_day_opus", utilization: 100, status: "rejected", resetsAt: "2026-11-03T00:00:00Z" },
    { type: "five_hour", utilization: 99, resetsAt: "2026-10-30T11:00:00Z" },
    { type: "overage", utilization: 10, status: "allowed_warning", resetsAt: "2026-11-30T00:00:00Z" },
  ] };
  const windows = planWindowStatuses(snapshot, now, T);
  assert.deepEqual(windows.map((w) => [w.label, w.level, w.stale]), [["5-hour window", "warn", false], ["7-day window", "ok", false], ["7-day window (Opus)", "exhausted", false], ["5-hour window", "ok", true], ["Extra usage", "warn", false]]);
  assert.deepEqual(planWindowStatuses(undefined, now, T), []);
});

const plan = { plan: "Claude Max 5x", monthStartsOn: 1, limits: { dailyTokens: 100_000, monthlyTokens: 2_000_000, monthlyCostUsd: 400 } };

test("an account's status: today and the month against its limits, what to warn about, worst first", () => {
  const now = new Date("2026-10-30T12:00:00Z");
  const events = [
    event("2026-10-30T10:00:00Z", { inputTokens: 80_000, outputTokens: 10_000, costUsd: 20 }),
    event("2026-10-29T10:00:00Z", { inputTokens: 500_000, outputTokens: 100_000, costUsd: 120 }),
    event("2026-10-02T10:00:00Z", { inputTokens: 1_200_000, outputTokens: 100_000, costUsd: 240 }),
    event("2026-10-30T10:00:00Z", { accountId: "other", inputTokens: 9_999_999 }),
  ];
  const snapshot: PlanSnapshot = { accountId: "claude", at: "2026-10-30T11:55:00Z", subscription: "max", windows: [{ type: "five_hour", utilization: 96, resetsAt: "2026-10-30T14:00:00Z" }] };
  const status = buildAccountStatus({ accountId: "claude", engine: "claude", plan, events, snapshot, now, timeZone: "UTC", thresholds: T });
  assert.equal(status.plan, "Claude Max 5x");
  assert.equal(status.subscription, "max");
  assert.equal(status.metered, true);
  assert.equal(status.day.tally.tokens, 90_000, "another account's use is not in it");
  assert.equal(status.month.tally.tokens, 90_000 + 600_000 + 1_300_000);
  const byKey = Object.fromEntries(status.limits.map((item) => [`${item.window}-${item.metric}`, item]));
  assert.equal(Math.round(byKey["day-tokens"].percent), 90);
  assert.equal(byKey["day-tokens"].level, "warn");
  assert.equal(Math.floor(byKey["month-tokens"].percent), 99, "1.99M of 2M");
  assert.equal(byKey["month-tokens"].level, "critical");
  assert.equal(byKey["month-costUsd"].used, 380);
  assert.equal(byKey["month-costUsd"].level, "critical", "$380 of $400 is 95%");
  assert.equal(status.level, "critical");
  // Alerts: worst first, the plan's own window included, each with a title and a sentence.
  assert.deepEqual(status.alerts.map((a) => a.level), ["critical", "critical", "critical", "warn"]);
  assert.ok(status.alerts.some((a) => /5-hour window 96% used/.test(a.title)));
  assert.ok(status.alerts.some((a) => /daily tokens 90% used/.test(a.title)));
  assert.match(status.alerts.find((a) => /5-hour window/.test(a.title))!.detail, /max plan's 5-hour window is 96% used; it resets around 2:00 PM on Oct 30\./);
  assert.equal(status.planCheckedAt, "2026-10-30T11:55:00Z");
  assert.equal(status.limits.length, 3);
});

test("an account with no limits and no plan is simply measured, and Cursor is counted in runs because it reports no tokens", () => {
  const now = new Date("2026-10-30T12:00:00Z");
  const events = [event("2026-10-30T10:00:00Z", { accountId: "official", engine: "cursor", unmetered: true, inputTokens: 0, outputTokens: 0, costUsd: 0 }), event("2026-10-30T11:00:00Z", { accountId: "official", engine: "cursor", unmetered: true, inputTokens: 0, outputTokens: 0, costUsd: 0 })];
  const status = buildAccountStatus({ accountId: "official", engine: "cursor", events, now, timeZone: "UTC", thresholds: T });
  assert.equal(status.metered, false);
  assert.equal(status.level, "ok");
  assert.deepEqual(status.alerts, []);
  assert.equal(status.day.tally.runs, 2);
  assert.equal(status.day.tally.unmetered, 2);
  const capped = buildAccountStatus({ accountId: "official", engine: "cursor", plan: { plan: "Cursor Pro", monthStartsOn: 1, limits: { dailyRuns: 2 } }, events, now, timeZone: "UTC", thresholds: T });
  assert.equal(capped.level, "exhausted", "a run limit can be set for an account that reports no tokens");
  assert.match(capped.alerts[0].title, /official: daily runs limit reached/);
});

test("what was used is grouped by phase, story or model, biggest first, and charted by day", () => {
  const events = [event("2026-10-30T10:00:00Z", { phase: "development", runKey: "PROJ-1", costUsd: 5 }), event("2026-10-30T11:00:00Z", { phase: "development", runKey: "PROJ-2", costUsd: 2 }), event("2026-10-29T11:00:00Z", { phase: "pr_review", runKey: "PROJ-1", costUsd: 9 }), event("2026-10-29T12:00:00Z", { costUsd: 1 })];
  assert.deepEqual(breakdownBy(events, (e) => e.phase).map((row) => [row.key, row.costUsd, row.runs]), [["pr_review", 9, 1], ["development", 7, 2], ["other", 1, 1]]);
  assert.deepEqual(breakdownBy(events, (e) => e.runKey, 1).map((row) => row.key), ["PROJ-1"], "limited to the top few");
  const series = dailySeries(events, new Date("2026-10-30T12:00:00Z"), "UTC", 3);
  assert.deepEqual(series.map((row) => [row.day.slice(0, 10), row.runs, row.costUsd]), [["2026-10-28", 0, 0], ["2026-10-29", 2, 10], ["2026-10-30", 2, 7]]);
});

test("numbers are said the way a person says them", () => {
  assert.deepEqual([0, 999, 1000, 4500, 9999, 10_000, 90_000, 999_999, 1_000_000, 1_990_000, 12_400_000].map((n) => formatMetric("tokens", n)), ["0", "999", "1.0K", "4.5K", "10.0K", "10K", "90K", "1,000K", "1.0M", "2.0M", "12M"]);
  assert.deepEqual([0.5, 12.345, 380, 1234.5].map((n) => formatMetric("costUsd", n)), ["$0.50", "$12.35", "$380", "$1,235"]);
  assert.equal(formatMetric("runs", 1234), "1,234");
});
