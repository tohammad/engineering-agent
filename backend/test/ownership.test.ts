import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { visibleTo } from "../src/platform/auth/access.js";
import type { Principal } from "../src/platform/auth/index.js";
import { fileReviewStore } from "../src/features/pr-report/store.js";
import { RefineHistory } from "../src/pipeline/grooming/refine-history.js";
import { MemoryHistoryStore } from "../src/platform/history/index.js";
import type { RunHistoryRecord } from "../src/platform/history/types.js";
import { addSchedule, loadSchedules } from "../src/platform/scheduler/schedules.js";
import { TraceStore } from "../src/platform/traces/store.js";
import { buildUsageReport, usageStoreFor } from "../src/platform/usage/service.js";
import type { UsageEvent } from "../src/platform/usage/types.js";
import { personFromWebhook } from "../src/pipeline/intake/webhook.js";
import { traceRoutes } from "../src/interfaces/server/routes/traces.js";
import { normalizeTraces } from "../src/platform/traces/settings.js";
import { testConfig } from "./helpers.js";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "own-"));
const person = (id: string, admin = false): Principal => ({ id, name: id, via: "sso", admin });
const ana = person("ana@example.com");
const ben = person("ben@example.com");
const chief = person("chief@example.com", true);

const historyRecord = (runKey: string, owner: string | undefined, updatedAt: string): RunHistoryRecord => ({ runKey, attempt: 1, status: "completed", startedAt: updatedAt, updatedAt, account: { id: "a", email: "a", engine: "claude", profile: "" }, execution: "local", applicationId: "app", applicationName: "App", mode: "full", branch: "b", base: "main", stories: [], context: [], filesChanged: [], implementationSummary: "", testsAdded: [], testsExecuted: [], testResults: "", remainingRisks: [], completedPhases: [], subtasks: {}, pullRequests: [], ...(owner ? { owner } : {}) });

test("run history is cut to one person's runs before the limit, so other people's newer runs cannot crowd theirs out", async () => {
  const store = new MemoryHistoryStore();
  await store.upsert(historyRecord("A-1", "ana@example.com", "2026-11-01T00:00:00Z"));
  for (let index = 0; index < 5; index += 1) await store.upsert(historyRecord(`B-${index}`, "ben@example.com", `2026-11-02T0${index}:00:00Z`));
  await store.upsert(historyRecord("OLD-1", undefined, "2026-11-03T00:00:00Z"));
  assert.deepEqual((await store.list({ owner: "ana@example.com", limit: 2 })).map((item) => item.runKey), ["A-1"], "Ana's one run is found though Ben's are newer and the limit is 2");
  assert.deepEqual((await store.list({ owner: "ANA@Example.com" })).map((item) => item.runKey), ["A-1"], "compared without case");
  assert.equal((await store.list({ limit: 100 })).length, 7, "no owner means everything (an administrator)");
  assert.ok(!(await store.list({ owner: "ben@example.com" })).some((item) => item.runKey === "OLD-1"), "a record with no owner belongs to nobody");
});

test("usage is reported to each person from their own events only, and without the account-level plan windows", async () => {
  const at = new Date().toISOString();
  const event = (id: string, owner: string | undefined, cost: number): UsageEvent => ({ id, at, accountId: "claude", engine: "claude", models: {}, inputTokens: 100, outputTokens: 50, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: cost, ...(owner ? { owner } : {}) });
  const events = [event("1", "ana@example.com", 1), event("2", "ben@example.com", 10), event("3", undefined, 100)];
  const store = { since: async () => events, plans: async () => [{ accountId: "claude", at, windows: [{ label: "Someone else's window" }] }] } as never;
  const mine = usageStoreFor(store, "Ana@Example.com");
  assert.deepEqual((await mine.since(new Date(0))).map((item) => item.id), ["1"]);
  assert.deepEqual(await mine.plans(), []);
  const report = await buildUsageReport(mine, testConfig());
  const total = JSON.stringify(report);
  assert.ok(!total.includes("Someone else's window"));
});

test("refine history is a person's own, cut before the limit and before one entry per story", () => {
  const dir = temp();
  try {
    const history = new RefineHistory(dir);
    const base = { applicationId: "app", summary: "s", source: "console" as const, standing: "passed" as const, toConfirm: [], changes: [] };
    history.add({ ...base, key: "A-1", by: "ana@example.com" });
    history.add({ ...base, key: "B-1", by: "ben@example.com" });
    history.add({ ...base, key: "B-2", by: "ben@example.com" });
    history.add({ ...base, key: "L-1" });
    assert.deepEqual(history.latest(30, "ana@example.com").map((item) => item.key), ["A-1"]);
    assert.deepEqual(history.latest(1, "ana@example.com").map((item) => item.key), ["A-1"], "a limit of 1 still finds hers");
    assert.equal(history.latest(30).length, 4);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a schedule is owned by whoever made it, and is visible to them and to administrators only", () => {
  const dir = temp();
  try {
    const mine = addSchedule(dir, { runAt: "2026-12-01T00:00:00Z", body: {}, keys: ["A-1"], owner: "Ana@Example.com" });
    const orphan = addSchedule(dir, { runAt: "2026-12-01T00:00:00Z", body: {}, keys: ["B-1"] });
    assert.equal(mine.owner, "ana@example.com");
    const all = loadSchedules(dir);
    assert.deepEqual(all.filter((item) => visibleTo(ana, item.owner)).map((item) => item.id), [mine.id]);
    assert.deepEqual(all.filter((item) => visibleTo(ben, item.owner)).map((item) => item.id), []);
    assert.deepEqual(all.filter((item) => visibleTo(chief, item.owner)).map((item) => item.id).sort(), [mine.id, orphan.id].sort());
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a PR review is listed to its requester alone, before the limit", () => {
  const dir = temp();
  try {
    const store = fileReviewStore(dir);
    const review = (id: string, by: string | undefined, at: string) => ({ id, createdAt: at, status: "done", requestedBy: by }) as never;
    store.save(review("a-1", "ana@example.com", "2026-11-01T00:00:00Z"));
    for (let index = 0; index < 4; index += 1) store.save(review(`b-${index}`, "ben@example.com", `2026-11-02T0${index}:00:00Z`));
    assert.deepEqual(store.list(2, "ana@example.com").map((item) => item.id), ["a-1"]);
    assert.equal(store.list(50).length, 5);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a Jira event names the person it is about: the assignee, else the reporter, else who made the change", () => {
  const event = (fields: Record<string, unknown>, user?: unknown) => ({ issue: { key: "A-1", fields }, ...(user ? { user } : {}) });
  assert.equal(personFromWebhook(event({ assignee: { emailAddress: "Ana@Example.com" }, reporter: { emailAddress: "ben@example.com" } })), "ana@example.com");
  assert.equal(personFromWebhook(event({ assignee: null, reporter: { emailAddress: "ben@example.com" } })), "ben@example.com");
  assert.equal(personFromWebhook(event({}, { emailAddress: "cy@example.com" })), "cy@example.com");
  assert.equal(personFromWebhook(event({ assignee: { displayName: "No email shown" } })), undefined);
  assert.equal(personFromWebhook(event({ assignee: { emailAddress: "not an email" } })), undefined);
  assert.equal(personFromWebhook(null), undefined);
});

function traceHarness(stateDir: string, principal: Principal) {
  const base = testConfig();
  const profiles = normalizeTraces({ profiles: [{ id: "flow-a", label: "Flow A", checkpoints: [{ id: "one", service: "svc", explanation: "x" }] }] }).profiles;
  const config = { ...base, paths: { ...base.paths, stateDir }, applications: base.applications.map((app, index) => (index === 0 ? { ...app, enabled: true, traces: { profiles } } : app)) };
  const call = async (method: string, route: string, body: Record<string, unknown> = {}) => {
    const sent: Array<{ status: number; payload: any }> = [];
    const url = new URL(route, "http://localhost");
    const ctx = { config, send: (_response: unknown, status: number, payload: unknown) => void sent.push({ status, payload }), readBody: async () => body, principalOf: () => principal } as never;
    await traceRoutes(ctx, { method } as never, {} as never, url);
    return sent[0];
  };
  return { call, config };
}

test("a trace belongs to whoever was recording; another person cannot list, open or delete it, and only one person records a flow at a time", async () => {
  const dir = temp();
  try {
    const anaApi = traceHarness(dir, ana);
    const benApi = traceHarness(dir, ben);
    const chiefApi = traceHarness(dir, chief);
    const on = await anaApi.call("POST", "/api/traces/recording", { flow: "flow-a", minutes: 15 });
    assert.equal(on.status, 200);
    assert.equal(on.payload.recording.by, "ana@example.com");

    const blocked = await benApi.call("POST", "/api/traces/recording", { flow: "flow-a", minutes: 15 }).catch((error) => ({ status: error.status, payload: { error: error.message } }));
    assert.equal(blocked.status, 409);
    assert.match(blocked.payload.error, /ana@example.com is recording/);
    const cannotStop = await benApi.call("POST", "/api/traces/recording", { flow: "flow-a", minutes: 0 }).catch((error) => ({ status: error.status, payload: { error: error.message } }));
    assert.equal(cannotStop.status, 409);

    // What the probes report while Ana records is Ana's.
    const { traceStore } = await import("../src/platform/traces/index.js");
    traceStore(anaApi.config).record("flow-a", "run-1", "one", { data: { a: 1 } });
    assert.equal(traceStore(anaApi.config).get("flow-a", "run-1")?.owner, "ana@example.com");

    assert.equal((await anaApi.call("GET", "/api/traces?flow=flow-a")).payload.traces.length, 1);
    assert.equal((await benApi.call("GET", "/api/traces?flow=flow-a")).payload.traces.length, 0, "Ben sees none of Ana's");
    assert.equal((await chiefApi.call("GET", "/api/traces?flow=flow-a")).payload.traces.length, 1, "an administrator sees all");
    assert.equal((await anaApi.call("GET", "/api/traces/item?flow=flow-a&id=run-1")).status, 200);
    assert.equal((await benApi.call("GET", "/api/traces/item?flow=flow-a&id=run-1")).status, 404);
    assert.equal((await benApi.call("DELETE", "/api/traces?flow=flow-a&id=run-1")).status, 404);
    assert.equal((await anaApi.call("GET", "/api/traces/item?flow=flow-a&id=run-1")).status, 200, "still there after Ben tried to delete it");

    const taken = await chiefApi.call("POST", "/api/traces/recording", { flow: "flow-a", minutes: 0 });
    assert.equal(taken.status, 200, "an administrator can stop someone else's recording");
    assert.equal((await benApi.call("POST", "/api/traces/recording", { flow: "flow-a", minutes: 15 })).payload.recording.by, "ben@example.com");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("each person keeps their own newest traces of a flow, so one person recording a lot cannot wipe out another's", () => {
  const dir = temp();
  try {
    let now = Date.parse("2026-11-24T10:00:00Z");
    const store = new TraceStore({ stateDir: dir, now: () => new Date(now) });
    store.setRecording("flow-a", 400, "ana@example.com");
    store.record("flow-a", "ana-1", "one", { data: {} });
    store.setRecording("flow-a", 0, "ana@example.com");
    store.setRecording("flow-a", 400, "ben@example.com");
    for (let index = 0; index < 55; index += 1) { now += 1000; store.record("flow-a", `ben-${index}`, "one", { data: {} }); }
    assert.ok(store.get("flow-a", "ana-1"), "Ana's trace survives Ben's 55");
    assert.equal(store.list("flow-a", 1000, "ben@example.com").length, 50);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
