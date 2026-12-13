import fs from "node:fs";
import path from "node:path";

import { applyChange, now, ScenarioChange, ScenarioConflict, ScenarioStore, StoredScenario } from "./types.js";

/**
 * A catalogue kept in memory, and in a JSON file when given one. For one process: use it when no run history database
 * is configured, and in tests. Operations run one at a time inside the process, so they are atomic there.
 */
export class MemoryScenarioStore implements ScenarioStore {
  readonly driver: "file" | "memory";
  private items = new Map<string, StoredScenario>();

  constructor(private readonly file?: string) {
    this.driver = file ? "file" : "memory";
    if (file && fs.existsSync(file)) {
      try {
        for (const item of JSON.parse(fs.readFileSync(file, "utf8")) as StoredScenario[]) this.items.set(this.key(item.applicationId, item.id), item);
      } catch {
        // An unreadable file starts an empty catalogue. The seed fills it again.
      }
    }
  }

  private key = (applicationId: string, id: string) => `${applicationId}/${id}`;

  private save() {
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const temp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify([...this.items.values()], null, 2));
    fs.renameSync(temp, this.file);
  }

  async list(applicationId: string) {
    return [...this.items.values()].filter((item) => item.applicationId === applicationId).sort((a, b) => a.id.localeCompare(b.id)).map((item) => ({ ...item }));
  }

  async get(applicationId: string, id: string) {
    const found = this.items.get(this.key(applicationId, id));
    return found ? { ...found } : null;
  }

  async add(scenario: Parameters<ScenarioStore["add"]>[0]) {
    const existing = this.items.get(this.key(scenario.applicationId, scenario.id));
    if (existing) return { created: false, scenario: { ...existing } };
    const at = now();
    const stored: StoredScenario = { ...scenario, createdAt: scenario.createdAt ?? at, updatedAt: at, usageCount: 0, version: 1 };
    this.items.set(this.key(stored.applicationId, stored.id), stored);
    this.save();
    return { created: true, scenario: { ...stored } };
  }

  async touch(applicationId: string, ids: string[]) {
    const at = now();
    for (const id of new Set(ids)) {
      const found = this.items.get(this.key(applicationId, id));
      if (found) this.items.set(this.key(applicationId, id), { ...found, usageCount: found.usageCount + 1, lastUsedAt: at });
    }
    this.save();
  }

  async update(applicationId: string, id: string, change: ScenarioChange, expectedVersion: number) {
    const found = this.items.get(this.key(applicationId, id));
    if (!found || found.version !== expectedVersion) throw new ScenarioConflict(id);
    const next = applyChange(found, change);
    this.items.set(this.key(applicationId, id), next);
    this.save();
    return { ...next };
  }

  async close() {}
}
