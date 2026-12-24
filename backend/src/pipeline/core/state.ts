import fs from "node:fs";
import path from "node:path";
import { RunState } from "../../types.js";

export function statePath(stateDir: string, storyKey: string) {
  return path.join(stateDir, `${storyKey}.json`);
}

export function loadState(stateDir: string, storyKey: string): RunState | null {
  const file = statePath(stateDir, storyKey);
  if (!fs.existsSync(file)) return null;
  return migrate(JSON.parse(fs.readFileSync(file, "utf8")) as RunState);
}

export function saveState(stateDir: string, state: RunState) {
  const file = statePath(stateDir, state.storyKey);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  state.updatedAt = new Date().toISOString();
  fs.writeFileSync(file, JSON.stringify(state, null, 2));
}

/** Every saved run. The folder also holds other files, such as the intake's intake.json, and only a run counts. */
export function listStates(stateDir: string) {
  if (!fs.existsSync(stateDir)) return [];
  return fs
    .readdirSync(stateDir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        return loadState(stateDir, name.replace(/\.json$/, ""));
      } catch {
        return null;
      }
    })
    .filter((state): state is RunState => isRunState(state));
}

function isRunState(value: unknown): value is RunState {
  const state = value as Partial<RunState> | null;
  return Boolean(state) && typeof state?.storyKey === "string" && state.storyKey !== "" && typeof state.applicationId === "string";
}

export function emptyState(storyKey: string, applicationId: string): RunState {
  return {
    storyKey,
    applicationId,
    completedPhases: [],
    subtasks: {},
    pullRequests: [],
    updatedAt: new Date().toISOString(),
  };
}

// Runs saved before the tracker was configurable name the last stage jira_closeout.
function migrate(state: RunState): RunState {
  const rename = (phases?: string[]) => phases?.map((phase) => (phase === "jira_closeout" ? "tracker_closeout" : phase)) as RunState["completedPhases"];
  return {
    ...state,
    completedPhases: rename(state.completedPhases) ?? [],
    plannedPhases: rename(state.plannedPhases),
  };
}
