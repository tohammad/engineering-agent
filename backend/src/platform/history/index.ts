import type { HistorySettings } from "../config/index.js";
import { openMongoHistory } from "./mongodb.js";
import { openPostgresHistory } from "./postgres.js";
import type { RunHistoryStore } from "./types.js";

export type { RunHistoryAccount, RunHistoryRecord, RunHistoryStatus, RunHistoryStore } from "./types.js";
export { buildRunHistory, filesFromEvents } from "./record.js";
export { MemoryHistoryStore, saveRunHistory } from "./store.js";
export { mongoDatabaseName } from "./mongodb.js";

/** Connects when history is configured. Returns null when history.driver is off. */
export async function openHistoryStore(history: HistorySettings): Promise<RunHistoryStore | null> {
  if (history.driver === "off") return null;
  if (history.driver === "postgres") return openPostgresHistory(history.url);
  return openMongoHistory(history.url, history.database);
}
