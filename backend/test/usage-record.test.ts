import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { snapshotFromResult, usageFromResult, windowFromRateLimit } from "../src/connectors/engines/claude.js";
import { normalizeAccountPlan, normalizeUsageSettings } from "../src/platform/usage/settings.js";
import { UsageRecorder, eventFrom, shareOf } from "../src/platform/usage/recorder.js";
import { buildUsageReport, startCheck, usageSummary } from "../src/platform/usage/service.js";
import { FileUsageStore } from "../src/platform/usage/store.js";
import { defaultThresholds } from "../src/platform/usage/types.js";
import type { AgentUsage } from "../src/types.js";

const model = (input: number, output: number, cost: number) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: 100, cacheWriteTokens: 10, costUsd: cost, webSearches: 0 });
const usage = (input: number, output: number, cost: number, over: Partial<AgentUsage> = {}): AgentUsage => ({ sessionId: "s1", cumulative: true, models: { "claude-sonnet": model(input, output, cost) }, costUsd: cost, ...over });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "usage-"));

test("a resumed session's running totals become this call's own share", () => {
  const first = eventFrom(usage(1000, 200, 0.5), undefined, { runId: "r1", accountId: "claude", engine: "claude", context: { runKey: "PROJ-1" } });
  assert.equal(first.inputTokens, 1000);
  assert.equal(first.cacheWriteTokens, 10);
  assert.equal(first.runKey, "PROJ-1");
  const previous = { costUsd: 0.5, models: { "claude-sonnet": model(1000, 200, 0.5) } };
  const second = shareOf(usage(1600, 500, 0.9), previous);
  assert.equal(second.models["claude-sonnet"].inputTokens, 600);
  assert.equal(second.models["claude-sonnet"].outputTokens, 300);
  assert.ok(Math.abs(second.costUsd - 0.4) < 1e-9);
  assert.equal(shareOf(usage(100, 10, 0.1), previous).models["claude-sonnet"].inputTokens, 0, "totals that went down never count as negative use");
  assert.equal(shareOf(usage(1600, 500, 0.9, { cumulative: false }), previous).models["claude-sonnet"].inputTokens, 1600, "a call that reports its own use is taken whole");
});

test("the recorder records a run once, by its share, keeps the plan reading, and never throws", async () => {
  const store = new FileUsageStore(tmp());
  const recorder = new UsageRecorder();
  const logged: string[] = [];
  recorder.log = (message) => logged.push(message);
  recorder.useStore(store);
  const snapshot = (u: AgentUsage) => ({ id: "x", status: "FINISHED" as const, usage: u });
  const one = await recorder.record({ runId: "r1", accountId: "claude", engine: "claude", context: {}, snapshot: snapshot(usage(1000, 200, 0.5, { plan: { subscription: "max", windows: [{ type: "five_hour", utilization: 40 }] } })) });
  assert.equal(one?.inputTokens, 1000);
  assert.equal(await recorder.record({ runId: "r1", accountId: "claude", engine: "claude", context: {}, snapshot: snapshot(usage(1000, 200, 0.5)) }), undefined, "the same run is not counted twice");
  const two = await recorder.record({ runId: "r2", accountId: "claude", engine: "claude", context: {}, snapshot: snapshot(usage(1500, 300, 0.8)) });
  assert.equal(two?.inputTokens, 500, "the second call on the session counts only what it added");
  assert.equal((await store.plans())[0].subscription, "max");
  assert.equal(await recorder.record({ runId: "r3", accountId: "claude", engine: "claude", context: {}, snapshot: { id: "x", status: "FINISHED" } }), undefined, "a run with no usage records nothing");
  const broken = new UsageRecorder();
  broken.log = (message) => logged.push(message);
  broken.useStore({ ...store, has: async () => { throw new Error("down"); } } as never);
  assert.equal(await broken.record({ runId: "r9", accountId: "claude", engine: "claude", context: {}, snapshot: snapshot(usage(1, 1, 0)) }), undefined);
  assert.ok(logged.some((line) => line.includes("down")));
});

test("the file store keeps events by month, reads them back by time, and prunes old ones", async () => {
  const store = new FileUsageStore(tmp());
  const base = { accountId: "claude", engine: "claude", models: {}, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1 };
  await store.add({ ...base, id: "a", at: "2026-08-15T10:00:00.000Z", sessionId: "s" });
  await store.add({ ...base, id: "b", at: "2026-10-29T10:00:00.000Z", sessionId: "s", models: { m: model(1, 1, 1) } });
  assert.equal(await store.has("a"), true);
  assert.equal(await store.has("zzz"), false);
  assert.deepEqual((await store.since(new Date("2026-10-01T00:00:00Z"))).map((item) => item.id), ["b"]);
  assert.equal((await store.sessionTotals("s"))?.models.m.inputTokens, 1);
  await store.prune(new Date("2026-09-01T00:00:00Z"));
  assert.equal(await store.has("a"), false);
  assert.equal(await store.has("b"), true);
});

test("settings accept good values and say what is wrong with bad ones", () => {
  const settings = normalizeUsageSettings({ timezone: "Asia/Kolkata", warn_at: 70, critical_at: 90, enforce: "block", retain_days: 90 }, {});
  assert.equal(settings.timeZone, "Asia/Kolkata");
  assert.equal(settings.thresholds.warnAt, 70);
  assert.equal(settings.enforce, "block");
  assert.equal(normalizeUsageSettings(undefined, {}).enforce, "warn");
  assert.throws(() => normalizeUsageSettings({ timezone: "Mars/Olympus" }, {}), /not a time zone/);
  assert.throws(() => normalizeUsageSettings({ warn_at: 90, critical_at: 80 }, {}), /higher than warn_at/);
  assert.throws(() => normalizeUsageSettings({ enforce: "stop" }, {}), /warn or block/);
  assert.equal(normalizeAccountPlan(undefined, "claude"), undefined);
  const plan = normalizeAccountPlan({ plan: "Max 5x", limits: { daily_tokens: 5_000_000, monthly_cost_usd: 200 }, month_starts_on: 12 }, "claude");
  assert.equal(plan?.plan, "Max 5x");
  assert.equal(plan?.limits.dailyTokens, 5_000_000);
  assert.equal(plan?.monthStartsOn, 12);
  assert.throws(() => normalizeAccountPlan({ limits: { daily_token: 5 } }, "claude"), /daily_token/);
  assert.throws(() => normalizeAccountPlan({ limits: { daily_tokens: -1 } }, "claude"));
});

test("the report warns about a declared limit, and blocking applies only when asked", async () => {
  const store = new FileUsageStore(tmp());
  const now = new Date();
  await store.add({ id: "e", at: now.toISOString(), accountId: "claude", engine: "claude", models: { m: model(900, 100, 2) }, inputTokens: 900, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 2 });
  const accounts = [{ id: "claude", engine: "claude", usagePlan: { plan: "Test", limits: { dailyTokens: 1000 }, monthStartsOn: 1 } }, { id: "official", engine: "cursor" }] as never;
  const config = (enforce: "warn" | "block") => ({ accounts, usage: { timeZone: "UTC", thresholds: defaultThresholds, enforce, retainDays: 400 } }) as never;
  const warn = await buildUsageReport(store, config("warn"), now);
  assert.equal(warn.level, "exhausted");
  assert.equal(warn.accounts.length, 2);
  assert.equal(warn.series.length, 14);
  assert.ok(warn.notes.some((note) => note.includes("official")), "says Cursor is counted in runs only");
  assert.equal(usageSummary(warn).level, "exhausted");
  assert.equal(startCheck(warn, "claude").blocked, false);
  const block = await buildUsageReport(store, config("block"), now);
  assert.equal(startCheck(block, "claude").blocked, true);
  assert.equal(startCheck(block, "official").blocked, false, "an account with no declared limit is never blocked");
});

test("Claude's rate-limit events and results map to plan windows and usage", () => {
  assert.equal(windowFromRateLimit({ rateLimitType: "five_hour", utilization: 0.42, resetsAt: 1_900_000_000, status: "allowed_warning" }).utilization, 42);
  assert.equal(windowFromRateLimit({ rateLimitType: "seven_day", utilization: 85 }).utilization, 85);
  assert.equal(windowFromRateLimit({ utilization: 400 }).utilization, 100);
  assert.equal(windowFromRateLimit({ resetsAt: 1_900_000_000 }).resetsAt, "2030-03-17T17:46:40.000Z");
  const result = { type: "result", subtype: "success", is_error: false, result: "ok", total_cost_usd: 1.5, duration_ms: 900, modelUsage: { "claude-sonnet": { inputTokens: 10, outputTokens: 5, cacheReadInputTokens: 3, cacheCreationInputTokens: 2, webSearchRequests: 1, costUSD: 1.5 } } } as never;
  const mapped = usageFromResult(result, "sess");
  assert.equal(mapped.models["claude-sonnet"].cacheWriteTokens, 2);
  assert.equal(mapped.cumulative, true);
  assert.equal(mapped.failed, undefined);
  assert.equal(snapshotFromResult("r", result, [], mapped).usage?.costUsd, 1.5);
  assert.equal(usageFromResult({ ...(result as object), subtype: "error_max_turns", errors: [] } as never, "sess").failed, true);
});
