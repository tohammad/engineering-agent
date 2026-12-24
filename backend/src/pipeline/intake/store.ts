import fs from "node:fs";
import path from "node:path";

/**
 * What the intake has done with a story while it sat in the trigger status.
 * running: a run is going. waiting: it stopped for an approval or a policy. done, failed, needs-info: finished.
 */
export type IntakeState = "running" | "waiting" | "done" | "failed" | "needs-info" | "groomed" | "refined";

export interface IntakeEntry {
  state: IntakeState;
  runId?: string;
  /** groom: the story was only checked for readiness, and no run was started. */
  mode?: "groom" | "refine" | "stories";
  applicationId: string;
  updatedAt: string;
}

export interface IntakeStore {
  get(key: string): IntakeEntry | undefined;
  set(key: string, entry: IntakeEntry): void;
  delete(key: string): void;
  entries(): Array<[string, IntakeEntry]>;
}

export function memoryStore(): IntakeStore {
  const map = new Map<string, IntakeEntry>();
  return {
    get: (key) => map.get(key),
    set: (key, entry) => void map.set(key, entry),
    delete: (key) => void map.delete(key),
    entries: () => [...map.entries()],
  };
}

/** One small JSON file, so a restart remembers which stories were already handled. */
export function fileStore(stateDir: string): IntakeStore {
  const file = path.join(stateDir, "intake.json");
  const read = (): Record<string, IntakeEntry> => {
    try {
      return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, IntakeEntry>;
    } catch {
      return {};
    }
  };
  const write = (all: Record<string, IntakeEntry>) => {
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(all, null, 2));
  };
  return {
    get: (key) => read()[key],
    set: (key, entry) => write({ ...read(), [key]: entry }),
    delete: (key) => {
      const all = read();
      delete all[key];
      write(all);
    },
    entries: () => Object.entries(read()),
  };
}
