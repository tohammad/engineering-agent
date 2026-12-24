import type { RunHistoryQuery, RunHistoryRecord, RunHistoryStore } from "./types.js";

interface MongoCollection {
  createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<unknown>;
  findOne(filter: Record<string, unknown>): Promise<(RunHistoryRecord & { _id?: unknown }) | null>;
  find(filter: Record<string, unknown>): {
    sort(order: Record<string, number>): {
      limit(count: number): { toArray(): Promise<Array<RunHistoryRecord & { _id?: unknown }>> };
    };
  };
}

interface MongoDb {
  collection(name: string): MongoCollection;
}

interface MongoClientLike {
  connect(): Promise<unknown>;
  db(name?: string): MongoDb;
  close(): Promise<void>;
}

export function mongoDatabaseName(url: string, configured: string) {
  try {
    const name = new URL(url).pathname.replace(/^\//, "").split("/")[0];
    return name || configured || "engineering_agent";
  } catch {
    return configured || "engineering_agent";
  }
}

export async function openMongoHistory(url: string, database: string): Promise<RunHistoryStore> {
  let MongoClient: new (url: string) => MongoClientLike;
  try {
    const driver = (await import("mongodb")) as unknown as { MongoClient: new (url: string) => MongoClientLike };
    MongoClient = driver.MongoClient;
  } catch {
    throw new Error("Run history is set to mongodb, but the mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(url);
  try {
    await client.connect();
    const collection = client.db(mongoDatabaseName(url, database)).collection("run_history");
    await collection.createIndex({ runKey: 1, attempt: 1 }, { unique: true });
    await collection.createIndex({ updatedAt: -1 });
    await collection.createIndex({ "account.id": 1 });
    await collection.createIndex({ owner: 1, updatedAt: -1 });
    await collection.createIndex({ applicationId: 1 });
    return new MongoHistoryStore(client, collection);
  } catch (error) {
    await client.close().catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not prepare the mongodb run history collection. ${message}`);
  }
}

class MongoHistoryStore implements RunHistoryStore {
  readonly driver = "mongodb" as const;

  constructor(
    private readonly client: MongoClientLike,
    private readonly collection: MongoCollection
  ) {}

  async upsert(record: RunHistoryRecord) {
    await this.collection.updateOne({ runKey: record.runKey, attempt: record.attempt }, { $set: record }, { upsert: true });
  }

  async get(runKey: string, attempt: number) {
    const found = await this.collection.findOne({ runKey, attempt });
    return found ? stripId(found) : null;
  }

  async list(query?: RunHistoryQuery) {
    const limit = !query?.limit || query.limit < 1 ? 50 : Math.min(query.limit, 200);
    const filter = { ...(query?.runKey ? { runKey: query.runKey } : {}), ...(query?.owner ? { owner: query.owner.trim().toLowerCase() } : {}) };
    const rows = await this.collection.find(filter).sort({ updatedAt: -1, attempt: -1 }).limit(limit).toArray();
    return rows.map(stripId);
  }

  async close() {
    await this.client.close();
  }
}

function stripId(document: RunHistoryRecord & { _id?: unknown }): RunHistoryRecord {
  const { _id, ...record } = document;
  return record;
}
