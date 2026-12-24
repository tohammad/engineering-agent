import fs from "node:fs";
import path from "node:path";

import type { HistorySettings } from "../config/index.js";
import { mongoDatabaseName } from "../history/mongodb.js";
import type { CredentialService, StoredCredential } from "./types.js";

/**
 * Each person's own keys, one record per person and service, kept with the rest of the shared records. The secret part is already
 * sealed when it gets here, so a store never holds a key in the clear.
 */
export interface UserCredentialStore {
  readonly driver: "mongodb" | "postgres" | "file";
  get(userId: string, service: CredentialService): Promise<StoredCredential | undefined>;
  list(userId: string): Promise<StoredCredential[]>;
  set(credential: StoredCredential): Promise<void>;
  remove(userId: string, service: CredentialService): Promise<boolean>;
  close(): Promise<void>;
}

const keyOf = (userId: string, service: string) => `${userId.toLowerCase()}|${service}`;

/** Files: one JSON file in the state folder, readable by its owner only. */
export class FileUserCredentialStore implements UserCredentialStore {
  readonly driver = "file" as const;
  private readonly file: string;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, "user-credentials.json");
  }

  private read(): Record<string, StoredCredential> {
    try {
      return JSON.parse(fs.readFileSync(this.file, "utf8")) as Record<string, StoredCredential>;
    } catch {
      return {};
    }
  }

  private write(all: Record<string, StoredCredential>) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(all, null, 2), { mode: 0o600 });
    fs.renameSync(temp, this.file);
  }

  async get(userId: string, service: CredentialService) {
    return this.read()[keyOf(userId, service)];
  }

  async list(userId: string) {
    return Object.values(this.read()).filter((item) => item.userId.toLowerCase() === userId.toLowerCase());
  }

  async set(credential: StoredCredential) {
    const all = this.read();
    all[keyOf(credential.userId, credential.service)] = credential;
    this.write(all);
  }

  async remove(userId: string, service: CredentialService) {
    const all = this.read();
    const key = keyOf(userId, service);
    if (!all[key]) return false;
    delete all[key];
    this.write(all);
    return true;
  }

  async close() {}
}

interface MongoCollection {
  createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<unknown>;
  deleteOne(filter: Record<string, unknown>): Promise<{ deletedCount?: number }>;
  findOne(filter: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  find(filter: Record<string, unknown>): { toArray(): Promise<Array<Record<string, unknown>>> };
}
const clean = (document: Record<string, unknown>) => {
  const { _id, ...rest } = document;
  return rest as unknown as StoredCredential;
};

export class MongoUserCredentialStore implements UserCredentialStore {
  readonly driver = "mongodb" as const;

  constructor(private readonly collection: MongoCollection, private readonly closeClient: () => Promise<void> = async () => {}) {}

  static async prepare(collection: MongoCollection, closeClient?: () => Promise<void>) {
    await collection.createIndex({ userId: 1, service: 1 }, { unique: true });
    return new MongoUserCredentialStore(collection, closeClient);
  }

  async get(userId: string, service: CredentialService) {
    const found = await this.collection.findOne({ userId: userId.toLowerCase(), service });
    return found ? clean(found) : undefined;
  }

  async list(userId: string) {
    return (await this.collection.find({ userId: userId.toLowerCase() }).toArray()).map(clean);
  }

  async set(credential: StoredCredential) {
    const record = { ...credential, userId: credential.userId.toLowerCase() };
    await this.collection.updateOne({ userId: record.userId, service: record.service }, { $set: record }, { upsert: true });
  }

  async remove(userId: string, service: CredentialService) {
    return ((await this.collection.deleteOne({ userId: userId.toLowerCase(), service })).deletedCount ?? 0) > 0;
  }

  async close() {
    await this.closeClient();
  }
}

interface PgPool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end(): Promise<void>;
}

export const userCredentialsSchema = `
CREATE TABLE IF NOT EXISTS user_credentials (
  user_id text NOT NULL,
  service text NOT NULL,
  updated_at timestamptz NOT NULL,
  doc jsonb NOT NULL,
  PRIMARY KEY (user_id, service)
);
`;

const doc = (row: Record<string, unknown>) => (typeof row.doc === "string" ? JSON.parse(row.doc) : row.doc) as StoredCredential;

export class PostgresUserCredentialStore implements UserCredentialStore {
  readonly driver = "postgres" as const;

  constructor(private readonly pool: PgPool) {}

  static async prepare(pool: PgPool) {
    await pool.query(userCredentialsSchema);
    return new PostgresUserCredentialStore(pool);
  }

  async get(userId: string, service: CredentialService) {
    const rows = (await this.pool.query("SELECT doc FROM user_credentials WHERE user_id = $1 AND service = $2", [userId.toLowerCase(), service])).rows;
    return rows[0] ? doc(rows[0]) : undefined;
  }

  async list(userId: string) {
    return (await this.pool.query("SELECT doc FROM user_credentials WHERE user_id = $1", [userId.toLowerCase()])).rows.map(doc);
  }

  async set(credential: StoredCredential) {
    const record = { ...credential, userId: credential.userId.toLowerCase() };
    await this.pool.query(
      "INSERT INTO user_credentials (user_id, service, updated_at, doc) VALUES ($1, $2, $3, $4) ON CONFLICT (user_id, service) DO UPDATE SET updated_at = EXCLUDED.updated_at, doc = EXCLUDED.doc",
      [record.userId, record.service, record.updatedAt, JSON.stringify(record)]
    );
  }

  async remove(userId: string, service: CredentialService) {
    return ((await this.pool.query("DELETE FROM user_credentials WHERE user_id = $1 AND service = $2", [userId.toLowerCase(), service])).rowCount ?? 0) > 0;
  }

  async close() {
    await this.pool.end();
  }
}

/** Opens the credentials in the run history database (MongoDB or Postgres), or in a file when none is configured. */
export async function openUserCredentialStore(history: HistorySettings, stateDir: string): Promise<UserCredentialStore> {
  if (history.driver === "postgres") {
    let Pool: new (config: { connectionString: string }) => PgPool;
    try {
      Pool = ((await import("pg")) as unknown as { Pool: typeof Pool }).Pool;
    } catch {
      throw new Error("Credentials are kept in the run history database (postgres), but the pg package is not installed. In backend/, run npm install pg.");
    }
    const pool = new Pool({ connectionString: history.url });
    try {
      return await PostgresUserCredentialStore.prepare(pool);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new Error(`Could not prepare the credentials table. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (history.driver === "off") return new FileUserCredentialStore(stateDir);
  let MongoClient: new (url: string) => { connect(): Promise<unknown>; db(name?: string): { collection(name: string): never }; close(): Promise<void> };
  try {
    MongoClient = ((await import("mongodb")) as unknown as { MongoClient: typeof MongoClient }).MongoClient;
  } catch {
    throw new Error("Credentials are kept in the run history database (mongodb), but the mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(history.url);
  try {
    await client.connect();
    const db = client.db(mongoDatabaseName(history.url, history.database));
    return await MongoUserCredentialStore.prepare(db.collection("user_credentials"), () => client.close());
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Could not prepare the credentials collection. ${error instanceof Error ? error.message : String(error)}`);
  }
}
