import "../../polyfills.js";
import { createRequire } from "node:module";
import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { applicationEnvironment, openTestDb, parseTestDatabase } from "../../pipeline/testing/test-database.js";
import { checkSeedSource, seedTestDatabase } from "../../pipeline/testing/seed.js";
import { cleanup, dataLine, isExecutionId, listExecutions, purgeOlderThan } from "../../pipeline/testing/executions.js";

/**
 * npm run test-db -- status           collections and how many documents each holds
 * npm run test-db -- reset            removes every document from the test database (the collections and indexes stay)
 * npm run test-db -- env [--app=<id>] the export lines that start the application against the test database (its policy.yaml testing.database says which variables)
 * npm run test-db -- seed [--replace] copies the local application's data into the empty test database, once, so test accounts exist (reads the source, writes only the test database)
 * npm run test-db -- executions      the runs that left test data behind, and how much
 * npm run test-db -- cleanup <id>     removes the data of one run (the records carrying its execution id)
 * npm run test-db -- purge --older-than=7d   removes the data of every run older than that
 * Works only on the database in TEST_MONGODB_URL, whose name must end in _test, on this machine.
 */
async function main() {
  loadEnv();
  const args = process.argv.slice(2);
  const command = args.find((arg) => !arg.startsWith("--")) ?? "status";
  const target = parseTestDatabase(process.env.TEST_MONGODB_URL, { allowRemote: args.includes("--allow-remote") });

  if (command === "env") {
    const wanted = args.find((arg) => arg.startsWith("--app="))?.slice("--app=".length);
    const apps = loadConfig().applications.filter((item) => item.enabled && item.policy?.testing.database && (!wanted || item.id === wanted));
    if (apps.length !== 1) throw new Error(apps.length === 0 ? "No application says which variables point it at a database. Add testing.database.env to its policy.yaml." : `More than one application has a test database setup (${apps.map((item) => item.id).join(", ")}). Add --app=<id>.`);
    const spec = apps[0].policy!.testing.database!;
    for (const [name, value] of Object.entries(applicationEnvironment(target, spec))) console.log(`export ${name}='${value}'`);
    if (spec.note) console.error(spec.note);
    return;
  }
  if (command === "seed") {
    const app = loadConfig().applications.find((item) => item.enabled && item.policy?.testing.database?.seed);
    const seed = app?.policy?.testing.database?.seed;
    if (!app || !seed) throw new Error("No application says where to copy test data from. Add testing.database.seed.source_env to its policy.yaml.");
    const sourceUrl = process.env[seed.sourceEnv];
    const source = checkSeedSource(sourceUrl, target);
    const { MongoClient } = createRequire(import.meta.url)("mongodb") as { MongoClient: new (url: string, options: object) => any };
    const from = new MongoClient(sourceUrl!, { serverSelectionTimeoutMS: 8000 });
    const to = new MongoClient(target.url, { serverSelectionTimeoutMS: 8000 });
    await Promise.all([from.connect(), to.connect()]);
    try {
      const sourceDb = from.db(source.name);
      const targetDb = to.db(target.name);
      const report = await seedTestDatabase(
        {
          collectionNames: async () => (await sourceDb.listCollections({}, { nameOnly: true }).toArray()).map((item: { name: string }) => item.name),
          async *batches(collection: string) {
            const cursor = sourceDb.collection(collection).find({}, { batchSize: 1000 });
            let batch: object[] = [];
            for await (const document of cursor) {
              batch.push(document);
              if (batch.length >= 1000) { yield batch; batch = []; }
            }
            yield batch;
          }
        },
        {
          count: (collection) => targetDb.collection(collection).estimatedDocumentCount(),
          clear: async (collection) => void (await targetDb.collection(collection).deleteMany({})),
          insert: async (collection, documents) => void (await targetDb.collection(collection).insertMany(documents, { ordered: false }))
        },
        { skip: seed.skip, replace: args.includes("--replace"), log: (line) => console.log(line) }
      );
      console.log(`${target.name}: copied ${report.total} documents from ${report.copied.length} collections of ${source.name}${report.skipped.length ? `; left out ${report.skipped.join(", ")}` : ""}.`);
    } finally {
      await Promise.all([from.close(), to.close()]);
    }
    return;
  }
  if (command === "executions" || command === "cleanup" || command === "purge") {
    const { db, close } = await openTestDb(target);
    try {
      if (command === "executions") {
        const found = await listExecutions(db);
        if (found.length === 0) console.log("No run has left test data behind.");
        for (const item of found) console.log(`${item.id}  ${item.total} record${item.total === 1 ? "" : "s"}  ${item.at ?? ""}  ${Object.entries(item.byCollection).map(([name, count]) => `${name}:${count}`).join(" ")}`);
      } else if (command === "cleanup") {
        const id = args.filter((arg) => !arg.startsWith("--"))[1] ?? "";
        if (!isExecutionId(id)) throw new Error("Give the execution id, such as QA-PROJ-123-m1abc2de. List them with: npm run test-db -- executions");
        const removed = await cleanup(db, id);
        console.log(removed.total === 0 ? `Nothing carries ${id}.` : dataLine(removed, "cleaned").replace("removed after the run", "removed now"));
      } else {
        const days = /^--older-than=(\d+)d$/.exec(args.find((arg) => arg.startsWith("--older-than=")) ?? "")?.[1];
        if (!days) throw new Error("Say how old, such as: npm run test-db -- purge --older-than=7d");
        const removed = await purgeOlderThan(db, new Date(Date.now() - Number(days) * 86_400_000));
        console.log(removed.length === 0 ? `No run older than ${days} days left data behind.` : `Removed the data of ${removed.length} run${removed.length === 1 ? "" : "s"}: ${removed.map((item) => `${item.id} (${item.total})`).join(", ")}.`);
      }
    } finally {
      await close();
    }
    return;
  }
  if (command !== "status" && command !== "reset") throw new Error(`Unknown command "${command}". Use status, reset, env, seed, executions, cleanup, or purge.`);

  // The driver is an optional dependency, so it is loaded here and typed by what this command uses.
  interface Collection {
    estimatedDocumentCount(): Promise<number>;
    deleteMany(filter: object): Promise<unknown>;
  }
  interface Client {
    connect(): Promise<unknown>;
    close(): Promise<unknown>;
    db(name: string): { listCollections(filter: object, options: object): { toArray(): Promise<Array<{ name: string }>> }; collection(name: string): Collection };
  }
  const { MongoClient } = createRequire(import.meta.url)("mongodb") as { MongoClient: new (url: string, options: object) => Client };
  const client = new MongoClient(target.url, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  try {
    const db = client.db(target.name);
    const collections = (await db.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name).sort();
    let total = 0;
    let cleared = 0;
    for (const name of collections) {
      const count = await db.collection(name).estimatedDocumentCount();
      total += count;
      if (command === "reset" && count > 0) {
        await db.collection(name).deleteMany({});
        cleared += count;
      } else if (command === "status" && count > 0) {
        console.log(`${name}: ${count}`);
      }
    }
    console.log(command === "reset" ? `${target.name}: removed ${cleared} documents from ${collections.length} collections.` : `${target.name}: ${collections.length} collections, ${total} documents.`);
  } finally {
    await client.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
