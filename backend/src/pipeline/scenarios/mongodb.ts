import { applyChange, ScenarioChange, ScenarioConflict, ScenarioStore, StoredScenario, now } from "./types.js";

interface Collection {
  createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<{ upsertedCount?: number; matchedCount?: number; modifiedCount?: number }>;
  findOne(filter: Record<string, unknown>): Promise<(StoredScenario & { _id?: unknown }) | null>;
  find(filter: Record<string, unknown>): { sort(order: Record<string, number>): { limit(count: number): { toArray(): Promise<Array<StoredScenario & { _id?: unknown }>> } } };
}

const strip = (document: StoredScenario & { _id?: unknown }): StoredScenario => {
  const { _id, ...rest } = document;
  return rest;
};

/** The catalogue in MongoDB. Add is one upsert that never overwrites, touch is one $inc, update is one conditional write. */
export class MongoScenarioStore implements ScenarioStore {
  readonly driver = "mongodb" as const;

  constructor(
    private readonly collection: Collection,
    private readonly closeClient: () => Promise<void> = async () => {}
  ) {}

  static async prepare(collection: Collection, closeClient?: () => Promise<void>) {
    await collection.createIndex({ applicationId: 1, id: 1 }, { unique: true });
    await collection.createIndex({ applicationId: 1, status: 1 });
    return new MongoScenarioStore(collection, closeClient);
  }

  async list(applicationId: string) {
    return (await this.collection.find({ applicationId }).sort({ id: 1 }).limit(2000).toArray()).map(strip);
  }

  async get(applicationId: string, id: string) {
    const found = await this.collection.findOne({ applicationId, id });
    return found ? strip(found) : null;
  }

  async add(scenario: Parameters<ScenarioStore["add"]>[0]) {
    const at = now();
    const stored: StoredScenario = { ...scenario, createdAt: scenario.createdAt ?? at, updatedAt: at, usageCount: 0, version: 1 };
    const result = await this.collection.updateOne({ applicationId: stored.applicationId, id: stored.id }, { $setOnInsert: stored }, { upsert: true });
    if (result.upsertedCount) return { created: true, scenario: stored };
    return { created: false, scenario: (await this.get(stored.applicationId, stored.id)) ?? stored };
  }

  async touch(applicationId: string, ids: string[]) {
    const at = now();
    for (const id of new Set(ids)) await this.collection.updateOne({ applicationId, id }, { $inc: { usageCount: 1 }, $set: { lastUsedAt: at } });
  }

  async update(applicationId: string, id: string, change: ScenarioChange, expectedVersion: number) {
    const current = await this.get(applicationId, id);
    if (!current || current.version !== expectedVersion) throw new ScenarioConflict(id);
    const next = applyChange(current, change);
    // Only if the version is still the one that was read: two people changing it at once cannot both win.
    const result = await this.collection.updateOne({ applicationId, id, version: expectedVersion }, { $set: next });
    if (!result.matchedCount) throw new ScenarioConflict(id);
    return next;
  }

  async close() {
    await this.closeClient();
  }
}
