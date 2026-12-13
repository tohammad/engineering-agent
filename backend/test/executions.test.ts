import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { normalizeTesting } from "../src/platform/policy/testing.js";
import { dataContractRules } from "../src/pipeline/core/prompt.js";
import { beginExecution, finishExecution } from "../src/pipeline/stages/qa-data.js";
import { census, cleanup, dataLine, executionEnvironment, executionTime, isExecutionId, listExecutions, newExecutionId, purgeOlderThan, stampFields, type TestDb } from "../src/pipeline/testing/executions.js";
import { buildTestRun, testRunComment } from "../src/pipeline/testing/store.js";

/** An in-memory stand-in for the test database: collections of documents. */
function fakeDb(collections: Record<string, Array<Record<string, unknown>>>): TestDb & { collections: typeof collections } {
  const match = (doc: Record<string, unknown>, filter: Record<string, unknown>) => Object.entries(filter).every(([key, value]) => doc[key] === value);
  return {
    collections,
    collectionNames: async () => Object.keys(collections),
    count: async (name, filter) => collections[name].filter((doc) => match(doc, filter)).length,
    remove: async (name, filter) => { const before = collections[name].length; collections[name] = collections[name].filter((doc) => !match(doc, filter)); return before - collections[name].length; },
    distinct: async (name, field) => [...new Set(collections[name].map((doc) => doc[field]).filter((value): value is string => typeof value === "string"))],
  };
}

test("an execution id names the story and the moment, and is checked before anything uses it", () => {
  const at = new Date("2026-10-31T10:00:00Z");
  const id = newExecutionId("proj-43048", at);
  assert.match(id, /^QA-PROJ-43048-[0-9a-z]+$/);
  assert.equal(isExecutionId(id), true);
  assert.equal(executionTime(id)!.getTime(), at.getTime() - (at.getTime() % 1) , "the time can be read back from the id");
  assert.notEqual(newExecutionId("PROJ-1", at), newExecutionId("PROJ-1", at), "two runs in the same millisecond differ");
  for (const bad of ["", "QA-", "qa-proj-1-abc123", "QA-PROJ-1", "{}", "QA-PROJ-1-abc123; drop", "QA-PROJ-1-x"]) assert.equal(isExecutionId(bad), false, bad);
  assert.deepEqual(stampFields(id), { qaExecutionId: id, isTestData: true, createdBy: "autonomous-qa-agent" });
  assert.deepEqual(executionEnvironment(id), { QA_EXECUTION_ID: id, QA_CREATED_BY: "autonomous-qa-agent", QA_IS_TEST_DATA: "true" });
});

test("counting and removing touch only the records that carry the execution's id", async () => {
  const mine = newExecutionId("PROJ-1");
  const theirs = newExecutionId("PROJ-2");
  const db = fakeDb({
    suppliers: [{ _id: 1, ...stampFields(mine) }, { _id: 2, ...stampFields(mine) }, { _id: 3, ...stampFields(theirs) }, { _id: 4, name: "a real supplier" }],
    users: [{ _id: 5, ...stampFields(mine) }, { _id: 6, email: "real@x.co" }],
    audits: [{ _id: 7 }],
  });
  assert.deepEqual(await census(db, mine), { id: mine, total: 3, byCollection: { suppliers: 2, users: 1 } });
  const removed = await cleanup(db, mine);
  assert.equal(removed.total, 3);
  assert.deepEqual(db.collections.suppliers.map((doc) => doc._id), [3, 4], "someone else's test data and the real record stay");
  assert.deepEqual(db.collections.users.map((doc) => doc._id), [6]);
  assert.equal((await census(db, mine)).total, 0);
  await assert.rejects(() => cleanup(db, ""), /not an execution id/);
  await assert.rejects(() => cleanup(db, "{}"), /not an execution id/);
  assert.equal(db.collections.suppliers.length, 2, "a refused id removes nothing");
});

test("old executions are listed and purged by age, and a record without a readable time is left alone", async () => {
  const old = newExecutionId("PROJ-1", new Date("2026-10-01T00:00:00Z"));
  const recent = newExecutionId("PROJ-2", new Date("2026-10-30T00:00:00Z"));
  const db = fakeDb({ suppliers: [{ _id: 1, ...stampFields(old) }, { _id: 2, ...stampFields(recent) }, { _id: 3, qaExecutionId: "not-an-id" }] });
  const listed = await listExecutions(db);
  assert.deepEqual(listed.map((item) => [item.id, item.total]), [[old, 1], [recent, 1]], "only real execution ids");
  const removed = await purgeOlderThan(db, new Date("2026-10-15T00:00:00Z"));
  assert.deepEqual(removed.map((item) => item.id), [old]);
  assert.deepEqual(db.collections.suppliers.map((doc) => doc._id), [2, 3]);
});

test("the line for the people reading says what was made and what became of it", () => {
  const id = "QA-PROJ-1-abc123";
  assert.match(dataLine({ id, total: 12, byCollection: { a: 8, b: 4 } }, "cleaned"), /12 synthetic records in 2 collections .* removed after the run/);
  assert.match(dataLine({ id, total: 1, byCollection: { a: 1 } }, "kept"), /1 synthetic record in 1 collection .* kept for investigation\. Remove with: npm run test-db -- cleanup QA-PROJ-1-abc123/);
  assert.match(dataLine({ id, total: 0, byCollection: {} }, "cleaned"), /none was created/);
});

const policyWith = (data: object | undefined) => ({ testing: { scenarios: [], database: { env: { DB: "url" } }, ...(data ? { data } : {}) } });
function runFor(over: { policy?: object }) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "exec-"));
  const logs: string[] = [];
  const run = { stories: [{ key: "PROJ-43048" }], state: { storyKey: "PROJ-43048", completedPhases: [] }, app: { policy: over.policy }, config: { paths: { stateDir } }, log: (line: string) => logs.push(line) } as never;
  return { run, logs, stateDir };
}

test("after a run, data is counted, removed when the tests pass, and kept when they fail", async () => {
  process.env.TEST_MONGODB_URL = "mongodb://u:p@localhost:27018/sdm_test";
  const { run, logs } = runFor({ policy: policyWith({ cleanup: "on_pass", contract: "x" }) });
  const execution = beginExecution(run);
  assert.equal(execution.env.QA_EXECUTION_ID, execution.id);
  assert.equal(execution.env.MONGODB_URL, undefined, "the tokens the agent holds are not passed on");
  const db = fakeDb({ suppliers: [{ _id: 1, ...stampFields(execution.id) }, { _id: 2, name: "real" }] });
  const open = (async () => ({ db, close: async () => undefined })) as never;
  const kept = await finishExecution(run, execution, false, open);
  assert.deepEqual([kept.outcome, kept.total, db.collections.suppliers.length], ["kept", 1, 2], "a failed run's data stays to be looked at");
  assert.match(logs.join("\n"), /kept for investigation/);
  const cleaned = await finishExecution(run, execution, true, open);
  assert.deepEqual([cleaned.outcome, cleaned.total, db.collections.suppliers.map((doc) => doc._id)], ["cleaned", 1, [2]], "a passing run's data is removed, the real record stays");
  const always = fakeDb({ users: [{ _id: 1, ...stampFields(execution.id) }] });
  const everything = runFor({ policy: policyWith({ cleanup: "always" }) });
  assert.equal((await finishExecution(everything.run, execution, false, (async () => ({ db: always, close: async () => undefined })) as never)).outcome, "cleaned");
  const never = fakeDb({ users: [{ _id: 1, ...stampFields(execution.id) }] });
  const nothing = runFor({ policy: policyWith({ cleanup: "never" }) });
  assert.equal((await finishExecution(nothing.run, execution, true, (async () => ({ db: never, close: async () => undefined })) as never)).outcome, "kept");
});

test("when the test database cannot be used, nothing is touched and the run says so", async () => {
  process.env.TEST_MONGODB_URL = "mongodb://u:p@localhost:27018/sdm";
  const wrong = runFor({ policy: policyWith(undefined) });
  const execution = beginExecution(wrong.run);
  let opened = false;
  const result = await finishExecution(wrong.run, execution, true, (async () => { opened = true; return { db: fakeDb({}), close: async () => undefined }; }) as never);
  assert.deepEqual([result.outcome, opened], ["not_counted", false], "a database that does not end in _test is never opened");
  assert.match(result.note!, /must end in _test/);
  process.env.TEST_MONGODB_URL = "mongodb://u:p@localhost:27018/sdm_test";
  const none = runFor({ policy: undefined });
  assert.match((await finishExecution(none.run, beginExecution(none.run), true, (async () => { throw new Error("must not open"); }) as never)).note!, /no testing.database/);
  const broken = runFor({ policy: policyWith(undefined) });
  assert.match((await finishExecution(broken.run, beginExecution(broken.run), true, (async () => { throw new Error("connection refused"); }) as never)).note!, /connection refused/);
  delete process.env.TEST_MONGODB_URL;
});

test("the application's data policy is read strictly, and reaches the agent as rules about stamping", () => {
  assert.deepEqual(normalizeTesting({ data: { contract: "Use the service factories." } }).data, { cleanup: "on_pass", contract: "Use the service factories." });
  assert.equal(normalizeTesting({ data: { cleanup: "always" } }).data!.cleanup, "always");
  assert.throws(() => normalizeTesting({ data: { cleanup: "sometimes" } }), /on_pass, always or never/);
  assert.equal(normalizeTesting({}).data, undefined);
  const rules = dataContractRules("Factories live in test/integration/harness.");
  assert.match(rules, /QA_EXECUTION_ID/);
  assert.match(rules, /qaExecutionId.*isTestData: true.*autonomous-qa-agent/s);
  assert.match(rules, /Factories live in test\/integration\/harness\./);
  assert.match(rules, /Never modify or delete a record you did not create/);
});

test("the saved test run and its comment tell the story's readers what data the run made", () => {
  const record = buildTestRun({ storyKeys: ["PROJ-1"], summary: "x", applicationId: "acme", branch: "b", base: "master", commits: {}, stage: "integration", data: { executionId: "QA-PROJ-1-abc123", total: 7, collections: 3, outcome: "cleaned" }, attempt: 1, startedAt: new Date().toISOString(), suites: [], source: "console", runKey: "PROJ-1", product: "Agent" });
  assert.deepEqual(record.data, { executionId: "QA-PROJ-1-abc123", total: 7, collections: 3, outcome: "cleaned" });
  assert.match(testRunComment(record), /Test data: 7 synthetic records in 3 collections \(execution QA-PROJ-1-abc123\), removed after the run\./);
  const kept = { ...record, data: { ...record.data!, outcome: "kept" as const } };
  assert.match(testRunComment(kept), /kept for investigation\. Remove with: npm run test-db -- cleanup QA-PROJ-1-abc123/);
  assert.doesNotMatch(testRunComment({ ...record, data: { ...record.data!, outcome: "not_counted" as const } }), /Test data:/, "nothing is claimed when nothing was counted");
});
