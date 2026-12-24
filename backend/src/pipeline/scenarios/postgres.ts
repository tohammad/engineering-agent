import { applyChange, ScenarioChange, ScenarioConflict, ScenarioStore, StoredScenario, now } from "./types.js";

interface Pool {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end(): Promise<void>;
}

export const scenarioSchema = `
CREATE TABLE IF NOT EXISTS test_scenarios (
  application_id text NOT NULL,
  id text NOT NULL,
  status text NOT NULL,
  version integer NOT NULL,
  usage_count integer NOT NULL DEFAULT 0,
  last_used_at timestamptz,
  doc jsonb NOT NULL,
  PRIMARY KEY (application_id, id)
);
CREATE INDEX IF NOT EXISTS test_scenarios_status ON test_scenarios (application_id, status);
`;

const fromRow = (row: Record<string, unknown>): StoredScenario => {
  const doc = (typeof row.doc === "string" ? JSON.parse(row.doc) : row.doc) as StoredScenario;
  return { ...doc, status: row.status as StoredScenario["status"], version: Number(row.version), usageCount: Number(row.usage_count), ...(row.last_used_at ? { lastUsedAt: new Date(String(row.last_used_at)).toISOString() } : {}) };
};

/** The catalogue in Postgres. Add is INSERT ... ON CONFLICT DO NOTHING, touch is one UPDATE, update checks the version in its WHERE. */
export class PostgresScenarioStore implements ScenarioStore {
  readonly driver = "postgres" as const;

  constructor(private readonly pool: Pool) {}

  static async prepare(pool: Pool) {
    await pool.query(scenarioSchema);
    return new PostgresScenarioStore(pool);
  }

  async list(applicationId: string) {
    return (await this.pool.query("SELECT * FROM test_scenarios WHERE application_id = $1 ORDER BY id", [applicationId])).rows.map(fromRow);
  }

  async get(applicationId: string, id: string) {
    const found = (await this.pool.query("SELECT * FROM test_scenarios WHERE application_id = $1 AND id = $2", [applicationId, id])).rows[0];
    return found ? fromRow(found) : null;
  }

  async add(scenario: Parameters<ScenarioStore["add"]>[0]) {
    const at = now();
    const stored: StoredScenario = { ...scenario, createdAt: scenario.createdAt ?? at, updatedAt: at, usageCount: 0, version: 1 };
    const inserted = await this.pool.query("INSERT INTO test_scenarios (application_id, id, status, version, usage_count, doc) VALUES ($1, $2, $3, 1, 0, $4) ON CONFLICT DO NOTHING", [stored.applicationId, stored.id, stored.status, JSON.stringify(stored)]);
    if (inserted.rowCount) return { created: true, scenario: stored };
    return { created: false, scenario: (await this.get(stored.applicationId, stored.id)) ?? stored };
  }

  async touch(applicationId: string, ids: string[]) {
    if (ids.length === 0) return;
    await this.pool.query("UPDATE test_scenarios SET usage_count = usage_count + 1, last_used_at = now() WHERE application_id = $1 AND id = ANY($2)", [applicationId, [...new Set(ids)]]);
  }

  async update(applicationId: string, id: string, change: ScenarioChange, expectedVersion: number) {
    const current = await this.get(applicationId, id);
    if (!current || current.version !== expectedVersion) throw new ScenarioConflict(id);
    const next = applyChange(current, change);
    const done = await this.pool.query("UPDATE test_scenarios SET status = $1, version = $2, doc = $3 WHERE application_id = $4 AND id = $5 AND version = $6", [next.status, next.version, JSON.stringify(next), applicationId, id, expectedVersion]);
    if (!done.rowCount) throw new ScenarioConflict(id);
    return next;
  }

  async close() {
    await this.pool.end();
  }
}
