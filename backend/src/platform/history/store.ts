import type { RunHistoryQuery, RunHistoryRecord, RunHistoryStore } from "./types.js";

/** Keeps the first start time when the same attempt is updated as the run moves on. */
export async function saveRunHistory(store: RunHistoryStore, record: RunHistoryRecord) {
  const existing = await store.get(record.runKey, record.attempt);
  const next = existing
    ? { ...record, startedAt: existing.startedAt, finishedAt: record.finishedAt ?? existing.finishedAt }
    : record;
  await store.upsert(next);
  return next;
}

/** In-memory store used by tests. The same methods back the Postgres and MongoDB stores. */
export class MemoryHistoryStore implements RunHistoryStore {
  readonly driver = "memory" as const;
  readonly records: RunHistoryRecord[] = [];

  async upsert(record: RunHistoryRecord) {
    const index = this.records.findIndex((item) => item.runKey === record.runKey && item.attempt === record.attempt);
    if (index >= 0) this.records[index] = record;
    else this.records.push({ ...record });
  }

  async get(runKey: string, attempt: number) {
    return this.records.find((item) => item.runKey === runKey && item.attempt === attempt) ?? null;
  }

  async list(query?: RunHistoryQuery) {
    const limit = query?.limit ?? 50;
    const owner = query?.owner?.trim().toLowerCase();
    return this.records
      .filter((item) => !query?.runKey || item.runKey === query.runKey)
      .filter((item) => !owner || item.owner === owner)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.attempt - left.attempt)
      .slice(0, limit)
      .map((item) => ({ ...item }));
  }

  async close() {}
}
