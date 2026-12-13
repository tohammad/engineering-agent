import fs from "node:fs";
import path from "node:path";

import type { HistorySettings } from "../../platform/config/index.js";
import { mongoDatabaseName } from "../../platform/history/mongodb.js";

import { draftsDir, EpicDraft } from "./drafts.js";

/** A plan with no sign of life for this long is taken to be abandoned (the server that was planning it has stopped). */
export const stalePlanningMs = 3 * 60_000;
/** How long one person's right to publish a draft lasts if they never release it (a crash). */
export const publishClaimMs = 10 * 60_000;

/**
 * The drafts, shared by every server and every person using the agent. Saving a draft replaces it whole; the right to
 * publish it is a separate claim that only one holder can have at a time, so two people (or two servers) cannot make the
 * same stories twice.
 */
export interface DraftStore {
  readonly driver: "mongodb" | "postgres" | "file";
  save(draft: EpicDraft): Promise<EpicDraft>;
  get(id: string): Promise<EpicDraft | undefined>;
  /** Newest first. */
  list(limit?: number): Promise<EpicDraft[]>;
  /** Says a plan is still being made, so it is not taken for abandoned. */
  heartbeat(id: string): Promise<void>;
  /** True when the caller now holds the claim. A claim older than ttlMs is free to take. */
  claim(id: string, owner: string, ttlMs?: number): Promise<boolean>;
  release(id: string, owner: string): Promise<void>;
  close(): Promise<void>;
}

const idPattern = /^[a-f0-9]{12}$/;
export const validDraftId = (id: string) => idPattern.test(id);

/** A draft still marked planning that nothing has touched for a while is failed, so it does not wait forever. */
export async function failStalePlanning(store: DraftStore, at = Date.now()) {
  for (const draft of await store.list(200)) {
    if (draft.status !== "planning") continue;
    const last = Date.parse(draft.heartbeatAt ?? draft.updatedAt);
    if (at - last > stalePlanningMs) await store.save({ ...draft, status: "failed", error: "The agent stopped before it finished the plan. Plan again." });
  }
}

/** One JSON file per draft in the state folder. Fine for one process; claims are not shared between processes. */
export class FileDraftStore implements DraftStore {
  readonly driver = "file" as const;
  private readonly claims = new Map<string, { owner: string; at: number }>();

  constructor(private readonly stateDir: string) {}

  private file(id: string) {
    return path.join(draftsDir(this.stateDir), `${id}.json`);
  }

  async save(draft: EpicDraft) {
    fs.mkdirSync(draftsDir(this.stateDir), { recursive: true });
    const next = { ...draft, updatedAt: new Date().toISOString() };
    const temporary = `${this.file(draft.id)}.${process.pid}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify(next, null, 2));
    fs.renameSync(temporary, this.file(draft.id));
    return next;
  }

  async get(id: string) {
    if (!validDraftId(id)) return undefined;
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as EpicDraft;
    } catch {
      return undefined;
    }
  }

  async list(limit = 100) {
    const dir = draftsDir(this.stateDir);
    if (!fs.existsSync(dir)) return [];
    const drafts: EpicDraft[] = [];
    for (const name of fs.readdirSync(dir).filter((item) => item.endsWith(".json"))) {
      try {
        drafts.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as EpicDraft);
      } catch {
        // A file that cannot be read is skipped.
      }
    }
    return drafts.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  async heartbeat(id: string) {
    const draft = await this.get(id);
    if (draft) await this.save({ ...draft, heartbeatAt: new Date().toISOString() });
  }

  async claim(id: string, owner: string, ttlMs = publishClaimMs) {
    const held = this.claims.get(id);
    if (held && Date.now() - held.at < ttlMs) return false;
    this.claims.set(id, { owner, at: Date.now() });
    return true;
  }

  async release(id: string, owner: string) {
    if (this.claims.get(id)?.owner === owner) this.claims.delete(id);
  }

  async close() {}
}

interface MongoCollection {
  createIndex(keys: Record<string, number>, options?: { unique?: boolean }): Promise<unknown>;
  updateOne(filter: Record<string, unknown>, update: Record<string, unknown>, options?: { upsert?: boolean }): Promise<{ matchedCount?: number }>;
  findOne(filter: Record<string, unknown>): Promise<(EpicDraft & { _id?: unknown; lock?: unknown }) | null>;
  find(filter: Record<string, unknown>): { sort(order: Record<string, number>): { limit(count: number): { toArray(): Promise<Array<EpicDraft & { _id?: unknown; lock?: unknown }>> } } };
}

const strip = (document: EpicDraft & { _id?: unknown; lock?: unknown }): EpicDraft => {
  const { _id, lock, ...rest } = document;
  return rest;
};

/** The drafts in MongoDB. A save is one upsert that leaves the claim alone; a claim is one conditional write. */
export class MongoDraftStore implements DraftStore {
  readonly driver = "mongodb" as const;

  constructor(
    private readonly collection: MongoCollection,
    private readonly closeClient: () => Promise<void> = async () => {}
  ) {}

  static async prepare(collection: MongoCollection, closeClient?: () => Promise<void>) {
    await collection.createIndex({ id: 1 }, { unique: true });
    await collection.createIndex({ createdAt: -1 });
    return new MongoDraftStore(collection, closeClient);
  }

  async save(draft: EpicDraft) {
    const next = { ...draft, updatedAt: new Date().toISOString() };
    await this.collection.updateOne({ id: next.id }, { $set: next }, { upsert: true });
    return next;
  }

  async get(id: string) {
    if (!validDraftId(id)) return undefined;
    const found = await this.collection.findOne({ id });
    return found ? strip(found) : undefined;
  }

  async list(limit = 100) {
    return (await this.collection.find({}).sort({ createdAt: -1 }).limit(limit).toArray()).map(strip);
  }

  async heartbeat(id: string) {
    await this.collection.updateOne({ id }, { $set: { heartbeatAt: new Date().toISOString() } });
  }

  async claim(id: string, owner: string, ttlMs = publishClaimMs) {
    const cutoff = new Date(Date.now() - ttlMs).toISOString();
    const result = await this.collection.updateOne({ id, $or: [{ lock: { $exists: false } }, { lock: null }, { "lock.at": { $lt: cutoff } }] }, { $set: { lock: { owner, at: new Date().toISOString() } } });
    return Boolean(result.matchedCount);
  }

  async release(id: string, owner: string) {
    await this.collection.updateOne({ id, "lock.owner": owner }, { $unset: { lock: "" } });
  }

  async close() {
    await this.closeClient();
  }
}

interface PgPool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end(): Promise<void>;
}

export const draftSchema = `
CREATE TABLE IF NOT EXISTS epic_drafts (
  id text PRIMARY KEY,
  application_id text NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL,
  lock_owner text,
  lock_at timestamptz,
  doc jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS epic_drafts_created ON epic_drafts (created_at DESC);
`;

const fromRow = (row: Record<string, unknown>) => (typeof row.doc === "string" ? JSON.parse(row.doc) : row.doc) as EpicDraft;

/** The drafts in Postgres. A claim is one UPDATE whose WHERE checks that nobody holds a recent one. */
export class PostgresDraftStore implements DraftStore {
  readonly driver = "postgres" as const;

  constructor(private readonly pool: PgPool) {}

  static async prepare(pool: PgPool) {
    await pool.query(draftSchema);
    return new PostgresDraftStore(pool);
  }

  async save(draft: EpicDraft) {
    const next = { ...draft, updatedAt: new Date().toISOString() };
    await this.pool.query(
      `INSERT INTO epic_drafts (id, application_id, status, created_at, doc) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, doc = EXCLUDED.doc`,
      [next.id, next.applicationId, next.status, next.createdAt, JSON.stringify(next)]
    );
    return next;
  }

  async get(id: string) {
    if (!validDraftId(id)) return undefined;
    const result = await this.pool.query("SELECT doc FROM epic_drafts WHERE id = $1", [id]);
    return result.rows[0] ? fromRow(result.rows[0]) : undefined;
  }

  async list(limit = 100) {
    return (await this.pool.query("SELECT doc FROM epic_drafts ORDER BY created_at DESC LIMIT $1", [limit])).rows.map(fromRow);
  }

  async heartbeat(id: string) {
    await this.pool.query(`UPDATE epic_drafts SET doc = jsonb_set(doc, '{heartbeatAt}', to_jsonb($2::text)) WHERE id = $1`, [id, new Date().toISOString()]);
  }

  async claim(id: string, owner: string, ttlMs = publishClaimMs) {
    const result = await this.pool.query(
      `UPDATE epic_drafts SET lock_owner = $2, lock_at = now() WHERE id = $1 AND (lock_at IS NULL OR lock_at < now() - ($3::bigint * interval '1 millisecond'))`,
      [id, owner, ttlMs]
    );
    return Boolean(result.rowCount);
  }

  async release(id: string, owner: string) {
    await this.pool.query("UPDATE epic_drafts SET lock_owner = NULL, lock_at = NULL WHERE id = $1 AND lock_owner = $2", [id, owner]);
  }

  async close() {
    await this.pool.end();
  }
}

/** Opens the drafts in the run history database (MongoDB or Postgres), or a folder of files when none is configured. */
export async function openDraftStore(history: HistorySettings, stateDir: string): Promise<DraftStore> {
  if (history.driver === "postgres") {
    let Pool: new (config: { connectionString: string }) => PgPool;
    try {
      Pool = ((await import("pg")) as unknown as { Pool: typeof Pool }).Pool;
    } catch {
      throw new Error("Epic drafts use the run history database (postgres), but the pg package is not installed. In backend/, run npm install pg.");
    }
    const pool = new Pool({ connectionString: history.url });
    try {
      return await PostgresDraftStore.prepare(pool);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new Error(`Could not prepare the epic drafts table. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (history.driver === "off") return new FileDraftStore(stateDir);
  let MongoClient: new (url: string) => { connect(): Promise<unknown>; db(name?: string): { collection(name: string): never }; close(): Promise<void> };
  try {
    MongoClient = ((await import("mongodb")) as unknown as { MongoClient: typeof MongoClient }).MongoClient;
  } catch {
    throw new Error("Epic drafts use the run history database (mongodb), but the mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(history.url);
  try {
    await client.connect();
    return await MongoDraftStore.prepare(client.db(mongoDatabaseName(history.url, history.database)).collection("epic_drafts"), () => client.close());
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Could not prepare the epic drafts collection. ${error instanceof Error ? error.message : String(error)}`);
  }
}
