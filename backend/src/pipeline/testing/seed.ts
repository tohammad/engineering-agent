import type { TestDatabaseTarget } from "./test-database.js";

/**
 * Fills the test database from a local copy of the application's data, once, so test accounts exist in it. The source is only read.
 * Everything is checked first: the target must already be a valid test database, the source must be on this machine, must not be
 * a test database, and must be a different database from the target.
 */
export interface SeedSource {
  collectionNames(): Promise<string[]>;
  /** Documents of one collection, in batches. Read only. */
  batches(collection: string): AsyncIterable<object[]>;
}

export interface SeedTarget {
  count(collection: string): Promise<number>;
  clear(collection: string): Promise<void>;
  insert(collection: string, documents: object[]): Promise<void>;
}

export interface SeedReport {
  copied: Array<{ collection: string; documents: number }>;
  skipped: string[];
  total: number;
}

export function checkSeedSource(url: string | undefined, target: TestDatabaseTarget): { name: string } {
  if (!url?.trim()) throw new Error("The source database is not set. Put its connection string in the variable the application's policy names (testing.database.seed.source_env) in backend/.env.");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("The source database is not a valid MongoDB connection string.");
  }
  if (parsed.protocol !== "mongodb:") throw new Error("The source database must start with mongodb://.");
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(parsed.hostname)) throw new Error(`The source database is on ${parsed.hostname}, not this machine. Only a local copy can be used, never a shared server.`);
  const name = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  if (!name) throw new Error("The source connection string names no database.");
  if (/_test$/.test(name)) throw new Error(`The source database "${name}" is a test database. The source must be the local application database.`);
  if (name === target.name && parsed.port === new URL(target.url).port) throw new Error("The source and the test database are the same.");
  return { name };
}

export async function seedTestDatabase(source: SeedSource, target: SeedTarget, options: { skip: string[]; replace: boolean; log?: (line: string) => void }): Promise<SeedReport> {
  const skip = new Set(options.skip);
  const names = (await source.collectionNames()).filter((name) => !name.startsWith("system."));
  const wanted = names.filter((name) => !skip.has(name));
  if (!options.replace) {
    for (const name of wanted) {
      if ((await target.count(name)) > 0) throw new Error(`The test database already holds data (${name}). Seeding adds to nothing that is there. Pass --replace to clear the copied collections first.`);
    }
  }
  const copied: SeedReport["copied"] = [];
  for (const collection of wanted) {
    let documents = 0;
    let cleared = false;
    for await (const batch of source.batches(collection)) {
      if (batch.length === 0) continue;
      if (!cleared) {
        if (options.replace) await target.clear(collection);
        cleared = true;
      }
      await target.insert(collection, batch);
      documents += batch.length;
    }
    if (documents > 0) {
      copied.push({ collection, documents });
      options.log?.(`${collection}: ${documents}`);
    }
  }
  return { copied, skipped: names.filter((name) => skip.has(name)), total: copied.reduce((sum, item) => sum + item.documents, 0) };
}
