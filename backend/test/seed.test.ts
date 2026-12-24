import assert from "node:assert/strict";
import test from "node:test";
import { checkSeedSource, seedTestDatabase, type SeedSource, type SeedTarget } from "../src/pipeline/testing/seed.js";
import { parseTestDatabase } from "../src/pipeline/testing/test-database.js";

const target = parseTestDatabase("mongodb://tester:pw@localhost:27017/shop_test");

test("the source must be a local, real database that is not the test one", () => {
  assert.equal(checkSeedSource("mongodb://u:p@localhost:27017/shop", target).name, "shop");
  assert.throws(() => checkSeedSource("mongodb://u:p@sandbox.example.com:27017/shop", target), /not this machine/);
  assert.throws(() => checkSeedSource("mongodb://u:p@localhost:27017/shop_test", target), /test database/);
  assert.throws(() => checkSeedSource("mongodb://u:p@localhost:27017/", target), /names no database/);
  assert.throws(() => checkSeedSource(undefined, target), /not set/);
  assert.throws(() => checkSeedSource("https://example.com/shop", target), /mongodb:\/\//);
});

function fakes(sourceData: Record<string, object[]>, targetData: Record<string, object[]> = {}) {
  const source: SeedSource = {
    collectionNames: async () => Object.keys(sourceData),
    async *batches(name) { yield sourceData[name]; }
  };
  const written: string[] = [];
  const sink: SeedTarget = {
    count: async (name) => (targetData[name] ?? []).length,
    clear: async (name) => { targetData[name] = []; written.push(`clear ${name}`); },
    insert: async (name, docs) => { targetData[name] = [...(targetData[name] ?? []), ...docs]; written.push(`insert ${name}`); }
  };
  return { source, sink, targetData, written };
}

test("it copies what the source holds, leaves out the skipped runtime collections, and writes only to the target", async () => {
  const { source, sink, targetData } = fakes({ users: [{ a: 1 }, { a: 2 }], Token: [{ t: 1 }], empty: [], "system.views": [{ x: 1 }] });
  const report = await seedTestDatabase(source, sink, { skip: ["Token"], replace: false });
  assert.deepEqual(targetData, { users: [{ a: 1 }, { a: 2 }] });
  assert.equal(report.total, 2);
  assert.deepEqual(report.skipped, ["Token"]);
});

test("it will not add to a database that already holds data unless told to replace it", async () => {
  const { source, sink, targetData } = fakes({ users: [{ a: 1 }] }, { users: [{ old: true }] });
  await assert.rejects(() => seedTestDatabase(source, sink, { skip: [], replace: false }), /already holds data \(users\)/);
  assert.deepEqual(targetData.users, [{ old: true }], "nothing was changed");
  await seedTestDatabase(source, sink, { skip: [], replace: true });
  assert.deepEqual(targetData.users, [{ a: 1 }]);
});
