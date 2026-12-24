import type { TestScenario } from "../../platform/policy/testing.js";

/** available: in the catalogue and usable. needed: wanted, does not exist. proposed: an agent created it in a pull request, QA has not accepted it. retired: no longer used. */
export type ScenarioStatus = "available" | "needed" | "proposed" | "retired";

export interface StoredScenario extends Omit<TestScenario, "status"> {
  applicationId: string;
  status: ScenarioStatus;
  /** The repository files that create it, when an agent proposed it. */
  files: string[];
  /** seed, a run key (the run that proposed it), or a person. */
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  approvedBy?: string;
  usageCount: number;
  lastUsedAt?: string;
  /** Raised on every change. A change that names an older version is refused, so two people editing it cannot overwrite each other. */
  version: number;
}

export interface ScenarioChange {
  status?: ScenarioStatus;
  title?: string;
  description?: string;
  tags?: string[];
  contains?: string[];
  how?: string;
  approvedBy?: string;
}

/** Thrown when a change names a version that is no longer current. */
export class ScenarioConflict extends Error {
  readonly status = 409;
  constructor(id: string) {
    super(`${id} was changed by someone else. Reload it and try again.`);
  }
}

/**
 * The catalogue of test data scenarios, shared by every run and every person using the agent. Each operation is atomic,
 * so runs that start at the same time cannot lose each other's scenarios or counts.
 */
export interface ScenarioStore {
  readonly driver: "mongodb" | "postgres" | "file" | "memory";
  list(applicationId: string): Promise<StoredScenario[]>;
  get(applicationId: string, id: string): Promise<StoredScenario | null>;
  /** Adds a scenario if the id is free. An existing one is never overwritten (created: false). */
  add(scenario: Omit<StoredScenario, "usageCount" | "version" | "createdAt" | "updatedAt"> & Partial<Pick<StoredScenario, "createdAt">>): Promise<{ created: boolean; scenario: StoredScenario }>;
  /** Counts a use of each id, and when. Ids that do not exist are ignored. */
  touch(applicationId: string, ids: string[]): Promise<void>;
  /** Changes a scenario if its version is still `expectedVersion`; otherwise throws ScenarioConflict. */
  update(applicationId: string, id: string, change: ScenarioChange, expectedVersion: number): Promise<StoredScenario>;
  close(): Promise<void>;
}

export const now = () => new Date().toISOString();

export function applyChange(current: StoredScenario, change: ScenarioChange, at = now()): StoredScenario {
  const next: StoredScenario = { ...current, version: current.version + 1, updatedAt: at };
  if (change.title !== undefined) next.title = change.title.trim().slice(0, 120) || current.title;
  if (change.description !== undefined) next.description = change.description.trim().slice(0, 600);
  if (change.how !== undefined) next.how = change.how.trim().slice(0, 600);
  if (change.tags !== undefined) next.tags = change.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean).slice(0, 12);
  if (change.contains !== undefined) next.contains = change.contains.map((item) => item.trim()).filter(Boolean).slice(0, 20);
  if (change.status !== undefined) {
    next.status = change.status;
    if (change.status === "available") {
      next.approvedAt = at;
      if (change.approvedBy) next.approvedBy = change.approvedBy;
    }
  }
  return next;
}
