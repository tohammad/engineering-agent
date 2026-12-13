import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrReviewRecord } from "./report.js";

/** Reviews saved one file each, so the console can list them and open one later. */
export interface PrReviewStore {
  save(record: PrReviewRecord): void;
  get(id: string): PrReviewRecord | undefined;
  /** Newest first. */
  list(limit?: number, owner?: string): PrReviewRecord[];
  /** Marks reviews that were running when the server stopped as failed. */
  failInterrupted(): void;
}

export const newReviewId = () => `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;

const safeId = /^[a-z0-9-]+$/;

export function fileReviewStore(stateDir: string): PrReviewStore {
  const dir = path.join(stateDir, "pr-reviews");
  const read = (file: string) => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as PrReviewRecord;
    } catch {
      return undefined;
    }
  };
  const store: PrReviewStore = {
    save(record) {
      if (!safeId.test(record.id)) throw new Error(`Invalid review id ${record.id}.`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${record.id}.json`), JSON.stringify(record, null, 2));
    },
    get(id) {
      return safeId.test(id) ? read(path.join(dir, `${id}.json`)) : undefined;
    },
    list(limit = 50, owner?: string) {
      if (!fs.existsSync(dir)) return [];
      return fs
        .readdirSync(dir)
        .filter((name) => name.endsWith(".json"))
        .map((name) => read(path.join(dir, name)))
        .filter((record): record is PrReviewRecord => Boolean(record))
        .filter((record) => !owner || String(record.requestedBy ?? "").trim().toLowerCase() === owner.trim().toLowerCase())
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, limit);
    },
    failInterrupted() {
      for (const record of store.list(500)) {
        const waiting = record.thread?.filter((item) => item.status === "running") ?? [];
        for (const item of waiting) Object.assign(item, { status: "failed", error: "The server stopped while this question was being answered.", finishedAt: new Date().toISOString() });
        if (waiting.length && record.status !== "running") store.save(record);
        if (record.status === "running") store.save({ ...record, status: "failed", stage: "Stopped", error: "The server stopped while this review was running.", finishedAt: new Date().toISOString() });
      }
    },
  };
  return store;
}

export function memoryReviewStore(): PrReviewStore {
  const records = new Map<string, PrReviewRecord>();
  const store: PrReviewStore = {
    save: (record) => void records.set(record.id, structuredClone(record)),
    get: (id) => records.get(id),
    list: (limit = 50) => [...records.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit),
    failInterrupted: () => {},
  };
  return store;
}
