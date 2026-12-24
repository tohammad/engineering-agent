import fs from "node:fs";
import path from "node:path";

import type { ProbeStatus, TraceProfile } from "../../../model/traces.js";
import type { ServiceDefinition } from "../../../model/services.js";
import { probeLanguage } from "../settings.js";
import type { TraceStore } from "../store.js";
import { attachNode } from "./node.js";
import { attachPython } from "./python.js";
import type { AttachOptions, ProbeEvent, ProbeSession, ResolvedProbe } from "./types.js";

type Attach = (options: AttachOptions) => Promise<ProbeSession>;

export interface ProbeRunnerOptions {
  store: TraceStore;
  /** The enabled profiles with the services (and workspace folder) of the application each belongs to. Read again on every pass, so a change in agent-config is picked up. */
  sources: () => Array<{ profiles: TraceProfile[]; services: ServiceDefinition[]; workspaceRoot: string }>;
  /** For tests. */
  attachers?: { node: Attach; python: Attach };
}

interface Live { session?: ProbeSession; signature: string; retryAt: number }

const safe = (text: string) => text.replace(/[^\w.-]/g, "_").slice(0, 120);

/**
 * Records flows without touching the applications. While a flow is switched on in the console, the runner attaches to the debug port of each
 * service the flow passes through and sets logpoints, which report values when a line is reached and never stop the program. It looks again
 * every few seconds (reconcile), so it attaches when a service starts, attaches again after a restart, and lets go when the flow is switched off.
 */
export class ProbeRunner {
  private live = new Map<string, Live>();
  private statuses = new Map<string, ProbeStatus>();
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly options: ProbeRunnerOptions) {}

  start(everyMs = 4000) {
    if (this.timer) return;
    this.timer = setInterval(() => void this.reconcile(), everyMs);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await Promise.all([...this.live.values()].map((entry) => entry.session?.close()));
    this.live.clear();
    this.statuses.clear();
  }

  /** How each checkpoint of a flow stands, by checkpoint id. Empty while the flow is not being recorded. */
  status(flow: string): Record<string, ProbeStatus> {
    return Object.fromEntries([...this.statuses].filter(([key]) => key.startsWith(`${flow}/`)).map(([key, value]) => [key.slice(flow.length + 1), value]));
  }

  async reconcile(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const wanted = new Set<string>();
      for (const source of this.options.sources()) {
        for (const profile of source.profiles) {
          if (!this.options.store.recording(profile.id).on) continue;
          const byService = new Map<string, TraceProfile["checkpoints"]>();
          for (const checkpoint of profile.checkpoints) if (checkpoint.probe) byService.set(checkpoint.probe.service, [...(byService.get(checkpoint.probe.service) ?? []), checkpoint]);
          for (const [serviceId, checkpoints] of byService) {
            const key = `${profile.id}/${serviceId}`;
            wanted.add(key);
            await this.ensure(key, profile.id, serviceId, checkpoints, source);
          }
        }
      }
      for (const [key, entry] of [...this.live]) {
        if (wanted.has(key)) continue;
        this.live.delete(key);
        await entry.session?.close();
      }
      // A flow that is no longer recorded shows no probe state.
      const flowsWanted = new Set([...wanted].map((key) => key.split("/")[0]));
      for (const statusKey of [...this.statuses.keys()]) if (!flowsWanted.has(statusKey.split("/")[0])) this.statuses.delete(statusKey);
    } finally {
      this.busy = false;
    }
  }

  private mark(flow: string, step: string, status: ProbeStatus) {
    this.statuses.set(`${flow}/${step}`, status);
  }

  private async ensure(key: string, flow: string, serviceId: string, checkpoints: TraceProfile["checkpoints"], source: { services: ServiceDefinition[]; workspaceRoot: string }) {
    const service = source.services.find((item) => item.id === serviceId);
    const markAll = (state: ProbeStatus["state"], detail: string) => { for (const checkpoint of checkpoints) this.mark(flow, checkpoint.id, { state, detail, ...(this.statuses.get(`${flow}/${checkpoint.id}`)?.where ? { where: this.statuses.get(`${flow}/${checkpoint.id}`)!.where } : {}) }); };
    if (!service) return markAll("problem", `There is no service "${serviceId}" in this application's services.yaml.`);
    if (!service.debugPort) return markAll("problem", `${service.label} has no debug_port in services.yaml, so the engine cannot attach to it.`);

    // Find each line by its text now, so a file that changed since the last time is read again.
    const resolved: ResolvedProbe[] = [];
    for (const checkpoint of checkpoints) {
      const probe = checkpoint.probe!;
      const file = path.resolve(source.workspaceRoot, service.cwd ?? ".", probe.file);
      let lines: string[];
      try { lines = fs.readFileSync(file, "utf8").split(/\r?\n/); } catch { this.mark(flow, checkpoint.id, { state: "problem", detail: `The file ${probe.file} was not found in ${service.label}'s folder.` }); continue; }
      const index = lines.findIndex((line) => line.includes(probe.find));
      if (index < 0) { this.mark(flow, checkpoint.id, { state: "problem", detail: `The text "${probe.find}" is no longer in ${probe.file}. The code changed: update the probe in traces.yaml.` }); continue; }
      const taken = resolved.find((other) => other.file === file && other.line === index + 1);
      if (taken) { this.mark(flow, checkpoint.id, { state: "problem", detail: `Another checkpoint (${taken.step}) already reports at the same line. Give each probe its own line.` }); continue; }
      resolved.push({ step: checkpoint.id, file, line: index + 1, ...(probe.id ? { id: probe.id } : {}), capture: probe.capture });
      this.mark(flow, checkpoint.id, { state: "waiting", detail: "Not attached yet.", where: `${probe.file}:${index + 1}` });
    }
    if (resolved.length === 0) return;

    const signature = JSON.stringify(resolved);
    const entry = this.live.get(key);
    if (entry?.session && entry.signature === signature) {
      for (const probe of resolved) this.mark(flow, probe.step, { state: "armed", detail: "Waiting for execution to reach this line.", where: `${path.relative(path.resolve(source.workspaceRoot, service.cwd ?? "."), probe.file)}:${probe.line}` });
      return;
    }
    if (entry?.session) { await entry.session.close(); this.live.delete(key); }
    else if (entry && entry.signature === signature && entry.retryAt > Date.now()) {
      for (const probe of resolved) this.mark(flow, probe.step, { state: "waiting", detail: `Waiting for ${service.label} to be started in debug mode (debug port ${service.debugPort}).` });
      return;
    }

    const attach = probeLanguage(resolved[0].file) === "python" ? (this.options.attachers?.python ?? attachPython) : (this.options.attachers?.node ?? attachNode);
    try {
      const session = await attach({
        port: service.debugPort,
        probes: resolved,
        onEvent: (event) => this.keep(flow, serviceId, event),
        onClose: (reason) => {
          const current = this.live.get(key);
          if (current) this.live.set(key, { signature, retryAt: 0 });
          for (const probe of resolved) this.mark(flow, probe.step, { state: "waiting", detail: reason });
        },
      });
      this.live.set(key, { session, signature, retryAt: 0 });
      for (const probe of resolved) this.mark(flow, probe.step, { state: "armed", detail: "Waiting for execution to reach this line.", where: `${path.relative(path.resolve(source.workspaceRoot, service.cwd ?? "."), probe.file)}:${probe.line}` });
    } catch (error) {
      this.live.set(key, { signature, retryAt: Date.now() + 3000 });
      for (const probe of resolved) this.mark(flow, probe.step, { state: "waiting", detail: `${(error as Error).message}` });
    }
  }

  /** Keeps a reported value in the trace of its run. A step without an id joins the run most recently written, or starts one. */
  private keep(flow: string, service: string, event: ProbeEvent) {
    const store = this.options.store;
    const id = safe(event.id) || store.list(flow, 1)[0]?.id || `run-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
    try {
      store.record(flow, id, event.step, { service, data: event.error ? { error: `The probe could not read the value here: ${event.error}` } : event.data });
      if (event.error) this.statuses.set(`${flow}/${event.step}`, { state: "problem", detail: `The capture expression failed: ${event.error}`, ...(this.statuses.get(`${flow}/${event.step}`)?.where ? { where: this.statuses.get(`${flow}/${event.step}`)!.where } : {}) });
    } catch { /* a name the store refuses: nothing to keep */ }
  }
}
