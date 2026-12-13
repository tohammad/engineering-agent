import type { AgentConfig } from "../config/index.js";
import type { TraceProfile } from "../../model/traces.js";
import { TraceStore } from "./store.js";

import { ProbeRunner } from "./probes/runner.js";

export { TraceStore } from "./store.js";
export { ProbeRunner } from "./probes/runner.js";

let shared: { dir: string; store: TraceStore } | undefined;

/** The one trace store of this server, which keeps its files in the state folder. */
export function traceStore(config: AgentConfig): TraceStore {
  if (!shared || shared.dir !== config.paths.stateDir) shared = { dir: config.paths.stateDir, store: new TraceStore({ stateDir: config.paths.stateDir }) };
  return shared.store;
}

/** The profiles of every enabled application, in the order of their files. A profile id is used once: the first one wins. */
export function traceProfiles(config: AgentConfig): TraceProfile[] {
  const seen = new Set<string>();
  return config.applications
    .filter((app) => app.enabled && app.traces)
    .flatMap((app) => app.traces!.profiles)
    .filter((profile) => !seen.has(profile.id) && Boolean(seen.add(profile.id)));
}

let runner: { dir: string; value: ProbeRunner } | undefined;

/** The one probe runner of this server. It records only while a flow is switched on, and does nothing until start() is called. */
export function probeRunner(config: AgentConfig): ProbeRunner {
  if (!runner || runner.dir !== config.paths.stateDir) {
    runner = {
      dir: config.paths.stateDir,
      value: new ProbeRunner({
        store: traceStore(config),
        sources: () => config.applications.filter((app) => app.enabled && app.traces && app.services).map((app) => ({ profiles: app.traces!.profiles, services: app.services!.services, workspaceRoot: config.paths.workspaceRoot })),
      }),
    };
  }
  return runner.value;
}
