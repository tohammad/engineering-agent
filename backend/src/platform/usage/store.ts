import fs from "node:fs";
import path from "node:path";

import type { HistorySettings } from "../config/index.js";
import { mongoDatabaseName } from "../history/mongodb.js";

import { PlanSnapshot, UsageEvent, UsageModel } from "./types.js";

/** What a session has used so far, from what was recorded, so a resumed session's running totals can be turned into this call's share. */
export interface SessionTotals {
  costUsd: number;
  models: Record<string, UsageModel>;
}

/**
 * The record of what agents used, shared by every server and person. Recording the same run twice is one event. Plan windows
 * are kept as the latest reading per account.
 */
export interface UsageStore {
  readonly driver: "mongodb" | "postgres" | "file";
  has(id: string): Promise<boolean>;
  add(event: UsageEvent): Promise<void>;
  /** Events from `from` (inclusive) on, oldest first. */
  since(from: Date): Promise<UsageEvent[]>;
  sessionTotals(sessionId: string): Promise<SessionTotals>;
  setPlan(snapshot: PlanSnapshot): Promise<void>;
  plans(): Promise<PlanSnapshot[]>;
  /** Forgets events older than this. */
  prune(before: Date): Promise<void>;
  close(): Promise<void>;
}

export const emptyModel = (): UsageModel => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, webSearches: 0 });

export function sumSession(events: UsageEvent[]): SessionTotals {
  const totals: SessionTotals = { costUsd: 0, models: {} };
  for (const event of events) {
    totals.costUsd += event.costUsd;
    for (const [name, model] of Object.entries(event.models)) {
      const into = (totals.models[name] ??= emptyModel());
      into.inputTokens += model.inputTokens;
      into.outputTokens += model.outputTokens;
      into.cacheReadTokens += model.cacheReadTokens;
      into.cacheWriteTokens += model.cacheWriteTokens;
      into.costUsd += model.costUsd;
      into.webSearches += model.webSearches;
    }
  }
  return totals;
}

/** One JSON line per event, a file for each month, in the state folder. Fine for one process; plans are one small file. */
export class FileUsageStore implements UsageStore {
  readonly driver = "file" as const;
  private readonly dir: string;

  constructor(stateDir: string) {
    this.dir = path.join(stateDir, "usage");
  }

  private file(at: string) {
    return path.join(this.dir, `events-${at.slice(0, 7)}.jsonl`);
  }

  private read(file: string): UsageEvent[] {
    if (!fs.existsSync(file)) return [];
    return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).flatMap((line) => {
      try {
        return [JSON.parse(line) as UsageEvent];
      } catch {
        return [];
      }
    });
  }

  private all(): UsageEvent[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs.readdirSync(this.dir).filter((name) => /^events-\d{4}-\d{2}\.jsonl$/.test(name)).sort().flatMap((name) => this.read(path.join(this.dir, name)));
  }

  async has(id: string) {
    return this.all().some((event) => event.id === id);
  }

  async add(event: UsageEvent) {
    fs.mkdirSync(this.dir, { recursive: true });
    if (await this.has(event.id)) return;
    fs.appendFileSync(this.file(event.at), `${JSON.stringify(event)}\n`);
  }

  async since(from: Date) {
    return this.all().filter((event) => Date.parse(event.at) >= from.getTime()).sort((a, b) => a.at.localeCompare(b.at));
  }

  async sessionTotals(sessionId: string) {
    return sumSession(this.all().filter((event) => event.sessionId === sessionId));
  }

  async setPlan(snapshot: PlanSnapshot) {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, "plans.json");
    const current: Record<string, PlanSnapshot> = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
    current[snapshot.accountId] = snapshot;
    fs.writeFileSync(file, JSON.stringify(current, null, 2));
  }

  async plans() {
    const file = path.join(this.dir, "plans.json");
    return fs.existsSync(file) ? (Object.values(JSON.parse(fs.readFileSync(file, "utf8"))) as PlanSnapshot[]) : [];
  }

  async prune(before: Date) {
    if (!fs.existsSync(this.dir)) return;
    const cutoff = before.toISOString().slice(0, 7);
    for (const name of fs.readdirSync(this.dir)) {
      const month = /^events-(\d{4}-\d{2})\.jsonl$/.exec(name)?.[1];
      if (month && month < cutoff) fs.rmSync(path.join(this.dir, name), { force: true });
    }
  }

  async close() {}
}

interface MongoCollection {
  createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<{ upsertedCount?: number }>;
  findOne(filter: Record<string, unknown>): Promise<Record<string, unknown> | null>;
  find(filter: Record<string, unknown>): { sort(order: Record<string, number>): { limit(count: number): { toArray(): Promise<Array<Record<string, unknown>>> } }; toArray(): Promise<Array<Record<string, unknown>>> };
  deleteMany(filter: Record<string, unknown>): Promise<unknown>;
}

const clean = <T>(document: Record<string, unknown>) => {
  const { _id, ...rest } = document;
  return rest as T;
};

/** The events in MongoDB (`usage_events`, one document per run) and the latest plan reading per account (`usage_plans`). */
export class MongoUsageStore implements UsageStore {
  readonly driver = "mongodb" as const;

  constructor(
    private readonly events: MongoCollection,
    private readonly planCollection: MongoCollection,
    private readonly closeClient: () => Promise<void> = async () => {}
  ) {}

  static async prepare(events: MongoCollection, plans: MongoCollection, closeClient?: () => Promise<void>) {
    await events.createIndex({ id: 1 }, { unique: true });
    await events.createIndex({ at: 1 });
    await events.createIndex({ sessionId: 1 });
    await plans.createIndex({ accountId: 1 }, { unique: true });
    return new MongoUsageStore(events, plans, closeClient);
  }

  async has(id: string) {
    return Boolean(await this.events.findOne({ id }));
  }

  async add(event: UsageEvent) {
    // One upsert that never overwrites: two servers recording the same run make one event.
    await this.events.updateOne({ id: event.id }, { $setOnInsert: event }, { upsert: true });
  }

  async since(from: Date) {
    return (await this.events.find({ at: { $gte: from.toISOString() } }).sort({ at: 1 }).limit(200_000).toArray()).map((item) => clean<UsageEvent>(item));
  }

  async sessionTotals(sessionId: string) {
    return sumSession((await this.events.find({ sessionId }).toArray()).map((item) => clean<UsageEvent>(item)));
  }

  async setPlan(snapshot: PlanSnapshot) {
    await this.planCollection.updateOne({ accountId: snapshot.accountId }, { $set: snapshot }, { upsert: true });
  }

  async plans() {
    return (await this.planCollection.find({}).toArray()).map((item) => clean<PlanSnapshot>(item));
  }

  async prune(before: Date) {
    await this.events.deleteMany({ at: { $lt: before.toISOString() } });
  }

  async close() {
    await this.closeClient();
  }
}

interface PgPool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end(): Promise<void>;
}

export const usageSchema = `
CREATE TABLE IF NOT EXISTS usage_events (
  id text PRIMARY KEY,
  at timestamptz NOT NULL,
  account_id text NOT NULL,
  session_id text,
  doc jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_events_at ON usage_events (at);
CREATE INDEX IF NOT EXISTS usage_events_session ON usage_events (session_id);
CREATE TABLE IF NOT EXISTS usage_plans (
  account_id text PRIMARY KEY,
  doc jsonb NOT NULL
);
`;

const doc = <T>(row: Record<string, unknown>) => (typeof row.doc === "string" ? JSON.parse(row.doc) : row.doc) as T;

export class PostgresUsageStore implements UsageStore {
  readonly driver = "postgres" as const;

  constructor(private readonly pool: PgPool) {}

  static async prepare(pool: PgPool) {
    await pool.query(usageSchema);
    return new PostgresUsageStore(pool);
  }

  async has(id: string) {
    return ((await this.pool.query("SELECT 1 FROM usage_events WHERE id = $1", [id])).rowCount ?? 0) > 0;
  }

  async add(event: UsageEvent) {
    await this.pool.query("INSERT INTO usage_events (id, at, account_id, session_id, doc) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING", [event.id, event.at, event.accountId, event.sessionId ?? null, JSON.stringify(event)]);
  }

  async since(from: Date) {
    return (await this.pool.query("SELECT doc FROM usage_events WHERE at >= $1 ORDER BY at ASC LIMIT 200000", [from.toISOString()])).rows.map((row) => doc<UsageEvent>(row));
  }

  async sessionTotals(sessionId: string) {
    return sumSession((await this.pool.query("SELECT doc FROM usage_events WHERE session_id = $1", [sessionId])).rows.map((row) => doc<UsageEvent>(row)));
  }

  async setPlan(snapshot: PlanSnapshot) {
    await this.pool.query("INSERT INTO usage_plans (account_id, doc) VALUES ($1, $2) ON CONFLICT (account_id) DO UPDATE SET doc = EXCLUDED.doc", [snapshot.accountId, JSON.stringify(snapshot)]);
  }

  async plans() {
    return (await this.pool.query("SELECT doc FROM usage_plans")).rows.map((row) => doc<PlanSnapshot>(row));
  }

  async prune(before: Date) {
    await this.pool.query("DELETE FROM usage_events WHERE at < $1", [before.toISOString()]);
  }

  async close() {
    await this.pool.end();
  }
}

/** Opens the usage record in the run history database (MongoDB or Postgres), or in a folder of files when none is configured. */
export async function openUsageStore(history: HistorySettings, stateDir: string): Promise<UsageStore> {
  if (history.driver === "postgres") {
    let Pool: new (config: { connectionString: string }) => PgPool;
    try {
      Pool = ((await import("pg")) as unknown as { Pool: typeof Pool }).Pool;
    } catch {
      throw new Error("Usage is kept in the run history database (postgres), but the pg package is not installed. In backend/, run npm install pg.");
    }
    const pool = new Pool({ connectionString: history.url });
    try {
      return await PostgresUsageStore.prepare(pool);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new Error(`Could not prepare the usage tables. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (history.driver === "off") return new FileUsageStore(stateDir);
  let MongoClient: new (url: string) => { connect(): Promise<unknown>; db(name?: string): { collection(name: string): never }; close(): Promise<void> };
  try {
    MongoClient = ((await import("mongodb")) as unknown as { MongoClient: typeof MongoClient }).MongoClient;
  } catch {
    throw new Error("Usage is kept in the run history database (mongodb), but the mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(history.url);
  try {
    await client.connect();
    const db = client.db(mongoDatabaseName(history.url, history.database));
    return await MongoUsageStore.prepare(db.collection("usage_events"), db.collection("usage_plans"), () => client.close());
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Could not prepare the usage collections. ${error instanceof Error ? error.message : String(error)}`);
  }
}
