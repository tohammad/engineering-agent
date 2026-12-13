import type { RunHistoryQuery, RunHistoryRecord, RunHistoryStore } from "./types.js";

interface PgPool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<{ record: RunHistoryRecord | string }> }>;
  end(): Promise<void>;
}

const schema = `
CREATE TABLE IF NOT EXISTS run_history (
  run_key text NOT NULL,
  attempt integer NOT NULL,
  status text NOT NULL,
  account_id text NOT NULL,
  application_id text NOT NULL,
  started_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  finished_at timestamptz,
  record jsonb NOT NULL,
  PRIMARY KEY (run_key, attempt)
);
CREATE INDEX IF NOT EXISTS run_history_updated_at ON run_history (updated_at DESC);
CREATE INDEX IF NOT EXISTS run_history_account ON run_history (account_id);
CREATE INDEX IF NOT EXISTS run_history_application ON run_history (application_id);
`;

export async function openPostgresHistory(url: string): Promise<RunHistoryStore> {
  let Pool: new (config: { connectionString: string }) => PgPool;
  try {
    const pg = (await import("pg")) as unknown as { Pool: new (config: { connectionString: string }) => PgPool };
    Pool = pg.Pool;
  } catch {
    throw new Error("Run history is set to postgres, but the pg package is not installed. In backend/, run npm install pg.");
  }
  const pool = new Pool({ connectionString: url });
  try {
    await pool.query(schema);
  } catch (error) {
    await pool.end().catch(() => undefined);
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Could not prepare the postgres run history table. ${message}`);
  }
  return new PostgresHistoryStore(pool);
}

class PostgresHistoryStore implements RunHistoryStore {
  readonly driver = "postgres" as const;

  constructor(private readonly pool: PgPool) {}

  async upsert(record: RunHistoryRecord) {
    await this.pool.query(
      `INSERT INTO run_history (run_key, attempt, status, account_id, application_id, started_at, updated_at, finished_at, record)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       ON CONFLICT (run_key, attempt) DO UPDATE SET
         status = EXCLUDED.status,
         account_id = EXCLUDED.account_id,
         application_id = EXCLUDED.application_id,
         updated_at = EXCLUDED.updated_at,
         finished_at = EXCLUDED.finished_at,
         record = EXCLUDED.record`,
      [
        record.runKey,
        record.attempt,
        record.status,
        record.account.id,
        record.applicationId,
        record.startedAt,
        record.updatedAt,
        record.finishedAt ?? null,
        JSON.stringify(record),
      ]
    );
  }

  async get(runKey: string, attempt: number) {
    const result = await this.pool.query(`SELECT record FROM run_history WHERE run_key = $1 AND attempt = $2`, [runKey, attempt]);
    return parseRecord(result.rows[0]?.record);
  }

  async list(query?: RunHistoryQuery) {
    const limit = clampLimit(query?.limit);
    const result = await this.pool.query(
      `SELECT record FROM run_history
       WHERE ($1::text IS NULL OR run_key = $1)
         AND ($3::text IS NULL OR record->>'owner' = $3)
       ORDER BY updated_at DESC, attempt DESC
       LIMIT $2`,
      [query?.runKey ?? null, limit, query?.owner?.trim().toLowerCase() || null]
    );
    return result.rows.map((row) => parseRecord(row.record)).filter((record): record is RunHistoryRecord => Boolean(record));
  }

  async close() {
    await this.pool.end();
  }
}

function parseRecord(value: RunHistoryRecord | string | undefined) {
  if (!value) return null;
  if (typeof value === "string") return JSON.parse(value) as RunHistoryRecord;
  return value;
}

function clampLimit(limit: number | undefined) {
  if (!limit || limit < 1) return 50;
  return Math.min(limit, 200);
}
