import assert from "node:assert/strict";
import test from "node:test";
import { stampDate } from "../src/pipeline/grooming/dates.js";

const app: any = { policy: { fields: { names: { devStart: "Dev Start", endDate: "End Date" } } } };
const make = (fields: Record<string, string> = {}, missing: string[] = []) => {
  const written: Array<[string, Record<string, unknown>]> = [];
  return { written, tracker: { getStory: async () => ({ key: "S-1", fields, missingFields: missing }), setFields: async (key: string, values: Record<string, unknown>) => (written.push([key, values]), { skipped: [] }) } as any };
};
const now = () => new Date("2026-11-04T10:00:00Z");

test("the start date is put on a story when its work starts, whichever way it was started, and never over a date a person set", async () => {
  const a = make();
  assert.equal(await stampDate({ app, tracker: a.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "devStart"), true);
  assert.deepEqual(a.written, [["S-1", { "Dev Start": "2026-11-04T10:00:00.000Z" }]]);
  const b = make({ "dev start": "2026-11-01T09:00:00.000+0530" });
  assert.equal(await stampDate({ app, tracker: b.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "devStart"), false);
  assert.equal(b.written.length, 0, "a date that is there stays");
  const c = make();
  assert.equal(await stampDate({ app, tracker: c.tracker, fillFields: false, log: () => {}, now }, { key: "S-1" }, "devStart"), false, "filling is off");
  assert.equal(await stampDate({ app: { policy: {} } as any, tracker: c.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "devStart"), false, "the application names no field");
  assert.equal(await stampDate({ app, tracker: make({}, ["Dev Start"]).tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "devStart"), false, "the story has no such field");
  assert.equal(await stampDate({ app, tracker: c.tracker, fillFields: true, log: () => {}, now }, { key: "S-1", local: true }, "devStart"), false, "a story written locally has no tracker issue");
  const lines: string[] = [];
  const broken: any = { getStory: async () => { throw new Error("Jira is down"); }, setFields: async () => ({ skipped: [] }) };
  assert.equal(await stampDate({ app, tracker: broken, fillFields: true, log: (line) => lines.push(line), now }, { key: "S-1" }, "endDate"), false);
  assert.match(lines[0], /Jira is down/, "a failure is logged and never stops the run");
});

test("an end date left by an earlier attempt, before the start of this one, is replaced, and any other end date stays", async () => {
  const names = { policy: { fields: { names: { devStart: "Dev Start", endDate: "End Date" } } } } as any;
  const stale = make({ "dev start": "2026-11-03T22:59:00.000+0530", "end date": "2026-11-03T22:26:00.000+0530" });
  assert.equal(await stampDate({ app: names, tracker: stale.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "endDate"), true);
  assert.deepEqual(stale.written, [["S-1", { "End Date": "2026-11-04T10:00:00.000Z" }]]);
  const fine = make({ "dev start": "2026-11-03T22:59:00.000+0530", "end date": "2026-11-04T09:00:00.000+0530" });
  assert.equal(await stampDate({ app: names, tracker: fine.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "endDate"), false, "an end date after the start stays");
  const noStart = make({ "end date": "2026-11-03T22:26:00.000+0530" });
  assert.equal(await stampDate({ app: names, tracker: noStart.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "endDate"), false, "with no start to compare, a date that is there stays");
  const start = make({ "dev start": "2026-11-01T09:00:00.000+0530" });
  assert.equal(await stampDate({ app: names, tracker: start.tracker, fillFields: true, log: () => {}, now }, { key: "S-1" }, "devStart"), false, "the start date is never replaced");
});
