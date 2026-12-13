import fs from "node:fs";
import path from "node:path";

import type { HistorySettings } from "../config/index.js";
import { mongoDatabaseName } from "../history/mongodb.js";
import type { UserSettings } from "./types.js";

/** What each signed-in person chose, kept with the rest of the shared records so every server sees the same. */
export interface UserSettingsStore {
  readonly driver: "mongodb" | "postgres" | "file";
  get(userId: string): Promise<UserSettings | undefined>;
  set(settings: UserSettings): Promise<void>;
  list(): Promise<UserSettings[]>;
  close(): Promise<void>;
}

/** Files: one JSON file in the state folder, readable by its owner only. */
export class FileUserSettingsStore implements UserSettingsStore {
  readonly driver = "file" as const;
  private readonly file: string;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, "user-settings.json");
  }

  private read(): Record<string, UserSettings> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, UserSettings>;
    } catch {
      return {};
    }
  }

  async get(userId: string) {
    return this.read()[userId];
  }

  async set(settings: UserSettings) {
    const all = this.read();
    all[settings.userId] = settings;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(all, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  async list() {
    return Object.values(this.read());
  }

  async close() {}
}

interface MongoCollection {
  createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<unknown>;
  findOne(filter: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  find(filter: Record<string, unknown>): { toArray(): Promise<Array<Record<string, unknown>>> };
}
const clean = (document: Record<string, unknown>) => {
  const { _id, ...rest } = document;
  return rest as unknown as UserSettings;
};

export class MongoUserSettingsStore implements UserSettingsStore {
  readonly driver = "mongodb" as const;

  constructor(private readonly collection: MongoCollection, private readonly closeClient: () => Promise<void> = async () => {}) {}

  static async prepare(collection: MongoCollection, closeClient?: () => Promise<void>) {
    await collection.createIndex({ userId: 1 }, { unique: true });
    return new MongoUserSettingsStore(collection, closeClient);
  }

  async get(userId: string) {
    const found = await this.collection.findOne({ userId });
    return found ? clean(found) : undefined;
  }

  async set(settings: UserSettings) {
    await this.collection.updateOne({ userId: settings.userId }, { $set: settings }, { upsert: true });
  }

  async list() {
    return (await this.collection.find({}).toArray()).map(clean);
  }

  async close() {
    await this.closeClient();
  }
}

interface PgPool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end(): Promise<void>;
}

export const userSettingsSchema = `
CREATE TABLE IF NOT EXISTS user_settings (
  user_id text PRIMARY KEY,
  updated_at timestamptz NOT NULL,
  doc jsonb NOT NULL
);
`;

const doc = (row: Record<string, unknown>) => (typeof row.doc === "string" ? JSON.parse(row.doc) : row.doc) as UserSettings;

export class PostgresUserSettingsStore implements UserSettingsStore {
  readonly driver = "postgres" as const;

  constructor(private readonly pool: PgPool) {}

  static async prepare(pool: PgPool) {
    await pool.query(userSettingsSchema);
    return new PostgresUserSettingsStore(pool);
  }

  async get(userId: string) {
    const rows = (await this.pool.query("SELECT doc FROM user_settings WHERE user_id = $1", [userId])).rows;
    return rows[0] ? doc(rows[0]) : undefined;
  }

  async set(settings: UserSettings) {
    await this.pool.query("INSERT INTO user_settings (user_id, updated_at, doc) VALUES ($1, $2, $3) ON CONFLICT (user_id) DO UPDATE SET updated_at = EXCLUDED.updated_at, doc = EXCLUDED.doc", [settings.userId, settings.updatedAt, JSON.stringify(settings)]);
  }

  async list() {
    return (await this.pool.query("SELECT doc FROM user_settings")).rows.map(doc);
  }

  async close() {
    await this.pool.end();
  }
}

/** Opens the settings in the run history database (MongoDB or Postgres), or in a file when none is configured. */
export async function openUserSettingsStore(history: HistorySettings, stateDir: string): Promise<UserSettingsStore> {
  if (history.driver === "postgres") {
    let Pool: new (config: { connectionString: string }) => PgPool;
    try {
      Pool = ((await import("pg")) as unknown as { Pool: typeof Pool }).Pool;
    } catch {
      throw new Error("Settings are kept in the run history database (postgres), but the pg package is not installed. In backend/, run npm install pg.");
    }
    const pool = new Pool({ connectionString: history.url });
    try {
      return await PostgresUserSettingsStore.prepare(pool);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new Error(`Could not prepare the settings table. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (history.driver === "off") return new FileUserSettingsStore(stateDir);
  let MongoClient: new (url: string) => { connect(): Promise<unknown>; db(name?: string): { collection(name: string): never }; close(): Promise<void> };
  try {
    MongoClient = ((await import("mongodb")) as unknown as { MongoClient: typeof MongoClient }).MongoClient;
  } catch {
    throw new Error("Settings are kept in the run history database (mongodb), but the mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(history.url);
  try {
    await client.connect();
    const db = client.db(mongoDatabaseName(history.url, history.database));
    return await MongoUserSettingsStore.prepare(db.collection("user_settings"), () => client.close());
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Could not prepare the settings collection. ${error instanceof Error ? error.message : String(error)}`);
  }
}
