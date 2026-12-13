import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addSchedule, cancelSchedule, loadSchedules, parseRunAt, publicSchedule, Scheduler, sortSchedules } from "../src/platform/scheduler/schedules.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "schedules-"));
const now = new Date("2026-10-28T10:00:00.000Z");

test("a start time must be a real time, not in the past, and at most 90 days ahead", () => {
  assert.equal(parseRunAt("2026-10-28T12:30:00+02:00", now), "2026-10-28T10:30:00.000Z");
  assert.equal(parseRunAt("2026-10-28T09:59:30.000Z", now), "2026-10-28T09:59:30.000Z", "a minute of grace for a form that was open a while");
  assert.throws(() => parseRunAt("", now), /Pick a date and time/);
  assert.throws(() => parseRunAt("tomorrow-ish", now), /Pick a date and time/);
  assert.throws(() => parseRunAt("2026-10-28T09:00:00Z", now), /already passed/);
  assert.throws(() => parseRunAt("2027-03-01T00:00:00Z", now), /up to 90 days ahead/);
});

test("schedules are saved, listed upcoming first, cancelled only while waiting, and a list shows no request body", () => {
  const stateDir = dir();
  try {
    const later = addSchedule(stateDir, { runAt: "2026-10-29T09:00:00.000Z", body: { stories: "ACME-2", notes: "n".repeat(500), delivery: { deployEnv: "sandbox" } }, keys: ["ACME-2"] }, now);
    const sooner = addSchedule(stateDir, { runAt: "2026-10-28T11:00:00.000Z", body: { stories: "ACME-1" }, keys: ["ACME-1"] }, now);
    assert.deepEqual(sortSchedules(loadSchedules(stateDir)).map((item) => item.keys[0]), ["ACME-1", "ACME-2"]);
    const shown = publicSchedule(later) as unknown as Record<string, unknown>;
    assert.equal("body" in shown, false);
    assert.equal(shown.deploy, "sandbox");
    assert.equal((shown.notes as string).length, 200);

    assert.equal(cancelSchedule(stateDir, sooner.id)?.status, "cancelled");
    assert.throws(() => cancelSchedule(stateDir, sooner.id), /cancelled and can no longer be cancelled/);
    assert.equal(cancelSchedule(stateDir, "nope"), undefined);
    assert.deepEqual(sortSchedules(loadSchedules(stateDir)).map((item) => [item.keys[0], item.status]), [["ACME-2", "scheduled"], ["ACME-1", "cancelled"]]);
    assert.equal(fs.readdirSync(stateDir).filter((name) => name.endsWith(".tmp")).length, 0, "no temp file is left behind");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a due run starts once, a run that is not due waits, a missed one starts when the server is back, and a failure is kept", async () => {
  const stateDir = dir();
  const started: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const seenWhileStarting: string[] = [];
  const scheduler = new Scheduler(stateDir, async (body) => {
    // By the time a run is asked for it is already marked started, so nothing can start it twice.
    seenWhileStarting.push(loadSchedules(stateDir).find((item) => item.body === undefined || JSON.stringify(item.body) === JSON.stringify(body))?.status ?? "?");
    if (body.stories === "BAD-1") throw new Error("BAD-1 is not a story key.");
    started.push(body);
    return [String(body.stories)];
  }, (line) => logs.push(line));
  try {
    addSchedule(stateDir, { runAt: "2026-10-28T09:00:00.000Z", body: { stories: "ACME-1" }, keys: ["ACME-1"] }, now);
    addSchedule(stateDir, { runAt: "2026-10-28T10:00:00.000Z", body: { stories: "BAD-1" }, keys: ["BAD-1"] }, now);
    addSchedule(stateDir, { runAt: "2026-10-28T11:00:00.000Z", body: { stories: "ACME-3" }, keys: ["ACME-3"] }, now);
    const cancelled = addSchedule(stateDir, { runAt: "2026-10-28T09:30:00.000Z", body: { stories: "ACME-4" }, keys: ["ACME-4"] }, now);
    cancelSchedule(stateDir, cancelled.id);

    await Promise.all([scheduler.tick(now), scheduler.tick(now)]);
    await scheduler.tick(now);
    assert.deepEqual(started.map((body) => body.stories), ["ACME-1"], "once, though three ticks ran, one at the same time");
    assert.deepEqual(seenWhileStarting, ["started", "started"]);
    const byKey = Object.fromEntries(loadSchedules(stateDir).map((item) => [item.keys[0], item]));
    assert.equal(byKey["ACME-1"].status, "started");
    assert.deepEqual(byKey["ACME-1"].runIds, ["ACME-1"]);
    assert.equal(byKey["ACME-1"].startedAt, now.toISOString());
    assert.equal(byKey["BAD-1"].status, "failed");
    assert.equal(byKey["BAD-1"].error, "BAD-1 is not a story key.");
    assert.equal(byKey["ACME-3"].status, "scheduled", "not due yet");
    assert.equal(byKey["ACME-4"].status, "cancelled", "never started");
    assert.match(logs.join("\n"), /Scheduled run ACME-1 started as ACME-1\./);
    assert.match(logs.join("\n"), /Scheduled run BAD-1 did not start: BAD-1 is not a story key\./);

    await scheduler.tick(new Date("2026-10-28T11:00:01.000Z"));
    assert.deepEqual(started.map((body) => body.stories), ["ACME-1", "ACME-3"]);
    // A new scheduler, as after a restart, finds nothing left to start.
    const again = new Scheduler(stateDir, async () => { throw new Error("must not start"); });
    await again.tick(new Date("2026-10-30T00:00:00.000Z"));
    assert.equal(loadSchedules(stateDir).find((item) => item.keys[0] === "ACME-3")?.status, "started");
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("a schedule remembers what it is for, and older ones are stories", async () => {
  const { publicSchedule } = await import("../src/platform/scheduler/schedules.js");
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "sched-kind-"));
  const now = new Date("2026-10-28T08:00:00.000Z");
  const story = addSchedule(stateDir, { runAt: "2026-10-28T09:00:00.000Z", body: { stories: "AB-1" }, keys: ["AB-1"] }, now);
  const bug = addSchedule(stateDir, { runAt: "2026-10-28T09:00:00.000Z", kind: "investigate", body: { stories: "AB-2", only: "investigate-bug" }, keys: ["AB-2"] }, now);
  const review = addSchedule(stateDir, { runAt: "2026-10-28T09:00:00.000Z", kind: "review", body: { ref: "service#18280" }, keys: ["service#18280"] }, now);
  assert.equal(story.kind, undefined, "a story is stored the old way");
  assert.deepEqual([story, bug, review].map((item) => publicSchedule(item).kind), ["story", "investigate", "review"]);
  const started: string[] = [];
  const scheduler = new Scheduler(stateDir, async (body, schedule) => { started.push(`${schedule.kind ?? "story"}:${JSON.stringify(body)}`); return [schedule.keys[0]]; });
  await scheduler.tick(new Date("2026-10-28T09:00:30.000Z"));
  assert.deepEqual(started, ['story:{"stories":"AB-1"}', 'investigate:{"stories":"AB-2","only":"investigate-bug"}', 'review:{"ref":"service#18280"}']);
});
