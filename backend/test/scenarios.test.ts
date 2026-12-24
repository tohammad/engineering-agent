import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { chooseScenarios, MemoryScenarioStore, ScenarioConflict, scenarioPrompt, seedScenarios, StoredScenario } from "../src/pipeline/scenarios/index.js";
import { MongoScenarioStore } from "../src/pipeline/scenarios/mongodb.js";
import { PostgresScenarioStore } from "../src/pipeline/scenarios/postgres.js";
import { shareScenarios } from "../src/pipeline/stages/stage.js";

const base = { applicationId: "shop", files: [], createdBy: "seed", tags: [], contains: [], how: "x", description: "" };
const add = (id: string, extra: object = {}) => ({ ...base, id, title: id, status: "available" as const, ...extra });

test("adding the same scenario from many runs at once creates it once, and nothing is overwritten", async () => {
  const store = new MemoryScenarioStore();
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => store.add(add("customer-gift-wrap-off", { title: `from run ${index}`, status: "proposed" }))));
  assert.equal(results.filter((item) => item.created).length, 1);
  const kept = await store.get("shop", "customer-gift-wrap-off");
  assert.equal(kept?.version, 1);
  assert.equal(results.filter((item) => !item.created).every((item) => item.scenario.id === "customer-gift-wrap-off"), true);
});

test("use is counted for every run, and a change made from an old version is refused", async () => {
  const store = new MemoryScenarioStore();
  await store.add(add("a-one"));
  await Promise.all(Array.from({ length: 10 }, () => store.touch("shop", ["a-one", "a-one", "missing"])));
  const used = await store.get("shop", "a-one");
  assert.equal(used?.usageCount, 10, "counted once per run, even if a run names it twice");
  assert.ok(used?.lastUsedAt);
  const first = await store.update("shop", "a-one", { status: "retired" }, 1);
  assert.equal(first.version, 2);
  await assert.rejects(store.update("shop", "a-one", { title: "mine" }, 1), ScenarioConflict, "someone else changed it first");
  const accepted = await store.add(add("p-one", { status: "proposed" }));
  const approved = await store.update("shop", "p-one", { status: "available", approvedBy: "qa" }, accepted.scenario.version);
  assert.equal(approved.status, "available");
  assert.equal(approved.approvedBy, "qa");
  assert.ok(approved.approvedAt);
});

test("the file store survives a restart, and a seed adds only what is missing", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scen-"));
  const file = path.join(dir, "test-scenarios.json");
  const first = new MemoryScenarioStore(file);
  const apps = [{ id: "shop", enabled: true, policy: { testing: { scenarios: [{ id: "empty-db", title: "Empty", status: "available", description: "", tags: [], contains: [], how: "npm run reset" }, { id: "needs-x", title: "X", status: "needed", description: "", tags: [], contains: [], how: "" }] } } }];
  assert.equal(await seedScenarios(first, apps as never), 2);
  await first.update("shop", "empty-db", { how: "edited in the console" }, 1);
  const again = new MemoryScenarioStore(file);
  assert.equal((await again.get("shop", "empty-db"))?.how, "edited in the console");
  assert.equal(await seedScenarios(again, apps as never), 0, "nothing is added twice");
  assert.equal((await again.get("shop", "empty-db"))?.how, "edited in the console", "and an edit is never overwritten by the seed");
});

test("a story sees the scenarios that match it, the rest by id, and a retired one never", () => {
  const all = [
    { ...base, id: "customer-gift-wrap-off", title: "Customer with Gift Wrap off", status: "needed", tags: ["customer", "gift-wrap"], usageCount: 0 },
    { ...base, id: "seller-with-cards", title: "Seller with card data", status: "available", tags: ["seller", "cards"], usageCount: 2 },
    { ...base, id: "old-thing", title: "Old", status: "retired", tags: ["customer"], usageCount: 9 },
    ...Array.from({ length: 30 }, (_, index) => ({ ...base, id: `filler-${index}`, title: `Filler ${index}`, status: "available", tags: [], usageCount: 0 })),
  ] as unknown as StoredScenario[];
  const picked = chooseScenarios(all, "The customer without gift wrap sees a wrong message on the tab", 5);
  assert.equal(picked.chosen.length, 5);
  assert.equal(picked.chosen[0].id, "customer-gift-wrap-off");
  assert.ok(!picked.chosen.some((item) => item.id === "old-thing") && !picked.others.includes("old-thing"));
  assert.equal(picked.chosen.length + picked.others.length, 32, "nothing live is lost: it is shown or listed");
  const designer = scenarioPrompt(picked, "designer");
  assert.match(designer, /customer-gift-wrap-off \[needed\] Customer with Gift Wrap off/);
  assert.match(designer, /Other scenarios exist/);
  assert.match(designer, /set "scenario" to the id/);
  assert.match(scenarioPrompt(picked, "coder"), /"newScenarios":/);
  assert.equal(scenarioPrompt({ chosen: [], others: [] }, "coder"), "");
});

test("what an agent creates is proposed in the shared catalogue once, and QA is told only about new ones", async () => {
  const store = new MemoryScenarioStore();
  await store.add(add("customer-gift-wrap-on"));
  const comments: string[] = [];
  const makeRun = () => ({
    app: { id: "shop" },
    state: { storyKey: "K-1" } as Record<string, unknown>,
    workflow: { tracker_updates: true },
    stories: [{ key: "K-1" }],
    config: { product: { name: "Agent" } },
    deps: { scenarios: store, tracker: { addComment: async (_key: string, text: string) => void comments.push(text) } },
    log: () => {},
  });
  const report = { newScenarios: [{ id: "Customer Gift Wrap OFF!", title: "Customer with Gift Wrap off", tags: ["Customer"], contains: ["one customer"], how: "node scripts/seed.js", files: ["test/fixtures/customer.js"] }, { id: "customer-gift-wrap-on", title: "dup" }, { title: "no id" }] };
  await Promise.all([shareScenarios(makeRun() as never, report as never), shareScenarios(makeRun() as never, report as never)]);
  const proposed = await store.get("shop", "customer-gift-wrap-off");
  assert.equal(proposed?.status, "proposed");
  assert.deepEqual(proposed?.tags, ["customer"]);
  assert.equal(proposed?.createdBy, "K-1");
  assert.equal((await store.get("shop", "customer-gift-wrap-on"))?.title, "customer-gift-wrap-on", "an existing scenario is not replaced");
  assert.equal(comments.length, 1, "two runs proposing the same thing tell QA once");
  assert.match(comments[0], /accept it in the console under Test data/);
});

test("the MongoDB driver adds with an upsert that never overwrites, counts with $inc, and changes only the version it read", async () => {
  const calls: Array<{ filter: Record<string, unknown>; update: Record<string, unknown>; upsert?: boolean }> = [];
  let docs: StoredScenario[] = [];
  const collection = {
    async createIndex() {},
    async updateOne(filter: Record<string, unknown>, update: Record<string, any>, options?: { upsert?: boolean }) {
      calls.push({ filter, update, upsert: options?.upsert });
      const found = docs.find((item) => Object.entries(filter).every(([key, value]) => (item as never)[key] === value));
      if (update.$setOnInsert && !found) {
        docs.push(update.$setOnInsert);
        return { upsertedCount: 1 };
      }
      if (update.$set && found) Object.assign(found, update.$set);
      return { matchedCount: found ? 1 : 0, upsertedCount: 0 };
    },
    async findOne(filter: Record<string, unknown>) {
      return docs.find((item) => Object.entries(filter).every(([key, value]) => (item as never)[key] === value)) ?? null;
    },
    find() {
      return { sort: () => ({ limit: () => ({ toArray: async () => docs }) }) };
    },
  };
  const store = await MongoScenarioStore.prepare(collection as never);
  assert.equal((await store.add(add("a-one"))).created, true);
  assert.equal((await store.add(add("a-one", { title: "again" }))).created, false);
  assert.equal(calls[0].upsert, true);
  assert.ok("$setOnInsert" in calls[0].update, "an existing document is never overwritten");
  await store.touch("shop", ["a-one"]);
  assert.deepEqual(calls.at(-1)?.update.$inc, { usageCount: 1 });
  await store.update("shop", "a-one", { status: "retired" }, 1);
  assert.equal(calls.at(-1)?.filter.version, 1, "the write names the version it read");
  await assert.rejects(store.update("shop", "a-one", { title: "x" }, 1), ScenarioConflict);
});

test("the Postgres driver inserts with ON CONFLICT DO NOTHING and changes only the version it read", async () => {
  const queries: string[] = [];
  const rows = new Map<string, Record<string, unknown>>();
  const pool = {
    async query(text: string, values: unknown[] = []) {
      queries.push(text);
      if (text.startsWith("INSERT")) {
        const key = `${values[0]}/${values[1]}`;
        if (rows.has(key)) return { rows: [], rowCount: 0 };
        rows.set(key, { status: values[2], version: 1, usage_count: 0, doc: values[3] });
        return { rows: [], rowCount: 1 };
      }
      if (text.startsWith("SELECT * FROM test_scenarios WHERE application_id = $1 AND id")) {
        const row = rows.get(`${values[0]}/${values[1]}`);
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (text.startsWith("UPDATE test_scenarios SET status")) {
        const row = rows.get(`${values[3]}/${values[4]}`);
        if (!row || row.version !== values[5]) return { rows: [], rowCount: 0 };
        Object.assign(row, { status: values[0], version: values[1], doc: values[2] });
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
    async end() {},
  };
  const store = await PostgresScenarioStore.prepare(pool);
  assert.equal((await store.add(add("a-one"))).created, true);
  assert.equal((await store.add(add("a-one"))).created, false);
  assert.ok(queries.some((query) => /ON CONFLICT DO NOTHING/.test(query)));
  const changed = await store.update("shop", "a-one", { status: "retired" }, 1);
  assert.equal(changed.status, "retired");
  await assert.rejects(store.update("shop", "a-one", { title: "x" }, 1), ScenarioConflict);
});

test("two runs that need the test stack take turns, in order, and say so in the log", async () => {
  const { withLock, queued } = await import("../src/pipeline/integration/stack-lock.js");
  const order: string[] = [];
  const logs: string[] = [];
  const job = (name: string, ms: number) => withLock("stack-a", (line) => logs.push(`${name}: ${line}`), async () => {
    order.push(`${name} start`);
    await new Promise((resolve) => setTimeout(resolve, ms));
    order.push(`${name} end`);
  });
  await Promise.all([job("one", 30), job("two", 5), job("three", 5)]);
  assert.deepEqual(order, ["one start", "one end", "two start", "two end", "three start", "three end"]);
  assert.ok(logs.some((line) => /^two: Waiting for the test stack: 1 other run is/.test(line)));
  assert.ok(logs.some((line) => /^three: Waiting for the test stack: 2 other runs are/.test(line)));
  assert.equal(queued("stack-a"), 0);
  await assert.rejects(withLock("stack-a", () => {}, async () => { throw new Error("boom"); }), /boom/);
  assert.equal(await withLock("stack-a", () => {}, async () => "still works after a failure"), "still works after a failure");
});
