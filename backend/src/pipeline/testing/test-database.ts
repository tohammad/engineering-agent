import type { TestDatabaseSpec } from "../../platform/policy/testing.js";

/**
 * The separate test database. These checks are why `reset` can never touch real data: the name must say test, the
 * host must be this machine, and the account is one that can only reach that database.
 */
export interface TestDatabaseTarget {
  url: string;
  name: string;
  host: string;
}

export function parseTestDatabase(url: string | undefined, options: { allowRemote?: boolean } = {}): TestDatabaseTarget {
  if (!url?.trim()) throw new Error("TEST_MONGODB_URL is not set in backend/.env.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("TEST_MONGODB_URL is not a valid MongoDB connection string.");
  }
  if (parsed.protocol !== "mongodb:") throw new Error("TEST_MONGODB_URL must start with mongodb://.");
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!/^[A-Za-z0-9_-]*_test$/.test(name)) throw new Error(`The test database name is "${name || "(none)"}". It must end in _test, such as myapp_test, so it can never be a real database.`);
  const host = parsed.hostname;
  if (!options.allowRemote && !["localhost", "127.0.0.1", "::1", "[::1]"].includes(host)) {
    throw new Error(`The test database is on ${host}, not this machine. Pass --allow-remote if that is really a test server.`);
  }
  if (decodeURIComponent(parsed.username) === "root" || decodeURIComponent(parsed.username) === "admin") {
    throw new Error("TEST_MONGODB_URL uses an admin account. Use an account that can only read and write the test database.");
  }
  return { url, name, host };
}

/** The variables that start the application against the test database, as the application's policy names them. */
export function applicationEnvironment(target: TestDatabaseTarget, spec: TestDatabaseSpec) {
  return Object.fromEntries(Object.entries(spec.env).map(([name, kind]) => [name, kind === "url" ? target.url : target.name]));
}

/** Connects to the test database and gives back what the execution helpers need. The driver is optional, so it is loaded here. */
export async function openTestDb(target: TestDatabaseTarget): Promise<{ db: import("./executions.js").TestDb; close: () => Promise<void> }> {
  const { createRequire } = await import("node:module");
  interface Collection {
    countDocuments(filter: object): Promise<number>;
    deleteMany(filter: object): Promise<{ deletedCount?: number }>;
    distinct(field: string): Promise<unknown[]>;
  }
  interface Client {
    connect(): Promise<unknown>;
    close(): Promise<unknown>;
    db(name: string): { listCollections(filter: object, options: object): { toArray(): Promise<Array<{ name: string }>> }; collection(name: string): Collection };
  }
  let MongoClient: new (url: string, options: object) => Client;
  try {
    MongoClient = (createRequire(import.meta.url)("mongodb") as { MongoClient: typeof MongoClient }).MongoClient;
  } catch {
    throw new Error("The mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(target.url, { serverSelectionTimeoutMS: 8000 });
  await client.connect();
  const database = client.db(target.name);
  return {
    close: async () => void (await client.close()),
    db: {
      collectionNames: async () => (await database.listCollections({}, { nameOnly: true }).toArray()).map((item) => item.name).filter((name) => !name.startsWith("system.")),
      count: (collection, filter) => database.collection(collection).countDocuments(filter),
      remove: async (collection, filter) => (await database.collection(collection).deleteMany(filter)).deletedCount ?? 0,
      distinct: async (collection, field) => (await database.collection(collection).distinct(field)).filter((value): value is string => typeof value === "string"),
    },
  };
}
