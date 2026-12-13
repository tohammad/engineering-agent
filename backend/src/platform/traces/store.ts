import fs from "node:fs";
import path from "node:path";
import type { TraceEvent, TraceRecord, TraceRecording, TraceSummary } from "../../model/traces.js";

/** The longest an event's data may be once written as JSON. A longer one is cut, and the event says so. */
export const maxEventBytes = 200_000;
/** How many events one trace keeps, and how many traces one flow keeps. Older ones go. */
export const maxEventsPerTrace = 200;
export const maxTracesPerFlow = 50;
/** The longest a flow may record without being switched on again, so nobody leaves it recording by mistake. */
export const maxRecordingMinutes = 480;

const safeName = /^[\w.-]{1,120}$/;
const secretKey = /(token|password|passwd|secret|authorization|api[-_]?key|cookie|credential|private[-_]?key)/i;

/** The data with every value under a key that looks like a secret replaced, wherever it is, so a trace never keeps a token. */
export function withoutSecrets(value: unknown, depth = 0): unknown {
  if (depth > 12) return "[too deep]";
  if (Array.isArray(value)) return value.map((item) => withoutSecrets(item, depth + 1));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, secretKey.test(key) ? "[hidden]" : withoutSecrets(item, depth + 1)]));
  }
  return value;
}

/** Traces, one file each, under <stateDir>/traces/<flow>/. The switch that says which flows are being recorded is one more file. */
export class TraceStore {
  constructor(private readonly options: { stateDir: string; now?: () => Date }) {}

  private now() { return (this.options.now ?? (() => new Date()))(); }
  private root() { return path.join(this.options.stateDir, "traces"); }
  private flowDir(flow: string) { return path.join(this.root(), flow); }
  private file(flow: string, id: string) { return path.join(this.flowDir(flow), `${id}.json`); }
  private switchFile() { return path.join(this.root(), "recording.json"); }

  // A switch is when it runs out and who turned it on. Files from before owners were kept hold just the time.
  private readSwitch(): Record<string, string | { until: string; by?: string }> {
    try { return JSON.parse(fs.readFileSync(this.switchFile(), "utf8")) as Record<string, string | { until: string; by?: string }>; } catch { return {}; }
  }

  /** Whether a flow is being recorded now, and by whom. A switch that has run out is off. */
  recording(flow: string): TraceRecording {
    const entry = this.readSwitch()[flow];
    const until = typeof entry === "string" ? entry : entry?.until;
    const by = typeof entry === "object" ? entry?.by : undefined;
    return until && Date.parse(until) > this.now().getTime() ? { on: true, until, ...(by ? { by } : {}) } : { on: false };
  }

  /**
   * Switches a flow on for some minutes (at most maxRecordingMinutes), or off with 0. One person records a flow at a time, because the probes
   * are set in the one running service and what they report is kept for the person recording. Another person (not an administrator,
   * who may take it over) is told who has it.
   */
  setRecording(flow: string, minutes: number, by?: string, force = false): TraceRecording {
    if (!safeName.test(flow)) throw Object.assign(new Error("That is not a flow."), { status: 400 });
    const current = this.recording(flow);
    const holder = current.on ? current.by : undefined;
    if (holder && by && !force && holder.toLowerCase() !== by.toLowerCase()) {
      throw Object.assign(new Error(minutes > 0 ? `${holder} is recording this flow until ${current.until}. Try again then, or ask them to stop.` : `${holder} is recording this flow, so only they can stop it.`), { status: 409 });
    }
    const switches = this.readSwitch();
    if (minutes > 0) switches[flow] = { until: new Date(this.now().getTime() + Math.min(minutes, maxRecordingMinutes) * 60_000).toISOString(), ...(by ? { by } : {}) };
    else delete switches[flow];
    fs.mkdirSync(this.root(), { recursive: true });
    fs.writeFileSync(this.switchFile(), JSON.stringify(switches, null, 2), { mode: 0o600 });
    return this.recording(flow);
  }

  /** Keeps one event of a trace. Returns false, and keeps nothing, when the flow is not being recorded. */
  record(flow: string, id: string, step: string, input: { at?: string; service?: string; data: unknown }): boolean {
    if (!safeName.test(flow) || !safeName.test(id) || !safeName.test(step)) throw Object.assign(new Error("A flow, a trace and a step are named with letters, digits, dot, dash or underscore."), { status: 400 });
    if (!this.recording(flow).on) return false;
    const clean = withoutSecrets(input.data);
    let data = clean;
    let truncated = false;
    const json = JSON.stringify(clean) ?? "null";
    if (Buffer.byteLength(json) > maxEventBytes) {
      data = { cut: `The data was ${json.length.toLocaleString()} characters, more than a trace keeps. This is the start of it.`, start: json.slice(0, maxEventBytes / 4) };
      truncated = true;
    }
    const now = this.now().toISOString();
    const at = input.at && !Number.isNaN(Date.parse(input.at)) ? new Date(input.at).toISOString() : now;
    fs.mkdirSync(this.flowDir(flow), { recursive: true });
    const holder = this.recording(flow).by;
    const record: TraceRecord = this.get(flow, id) ?? { id, flow, startedAt: at, updatedAt: at, events: [], ...(holder ? { owner: holder.toLowerCase() } : {}) };
    record.events.push({ step, at, ...(input.service ? { service: input.service } : {}), data, ...(truncated ? { truncated } : {}) } satisfies TraceEvent);
    record.events = record.events.sort((a, b) => a.at.localeCompare(b.at)).slice(-maxEventsPerTrace);
    record.startedAt = record.events[0].at;
    record.updatedAt = now;
    fs.writeFileSync(this.file(flow, id), JSON.stringify(record), { mode: 0o600 });
    this.prune(flow);
    return true;
  }

  get(flow: string, id: string): TraceRecord | undefined {
    if (!safeName.test(flow) || !safeName.test(id)) return undefined;
    try { return JSON.parse(fs.readFileSync(this.file(flow, id), "utf8")) as TraceRecord; } catch { return undefined; }
  }

  /** The traces of a flow, the most recently updated first. */
  list(flow: string, limit = 30, owner?: string): TraceSummary[] {
    if (!safeName.test(flow) || !fs.existsSync(this.flowDir(flow))) return [];
    return fs.readdirSync(this.flowDir(flow))
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.get(flow, name.slice(0, -5)))
      .filter((record): record is TraceRecord => Boolean(record))
      .filter((record) => !owner || record.owner === owner.trim().toLowerCase())
      .map((record) => ({ id: record.id, flow, startedAt: record.startedAt, updatedAt: record.updatedAt, steps: record.events.length, ...(record.owner ? { owner: record.owner } : {}) }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }

  remove(flow: string, id: string): boolean {
    if (!this.get(flow, id)) return false;
    fs.rmSync(this.file(flow, id), { force: true });
    return true;
  }

  private prune(flow: string) {
    // Each person keeps their own newest traces, so one person recording a lot cannot wipe out another's.
    const all = this.list(flow, 10_000);
    const seen = new Map<string, number>();
    const excess = all.filter((trace) => {
      const key = trace.owner ?? "";
      seen.set(key, (seen.get(key) ?? 0) + 1);
      return (seen.get(key) ?? 0) > maxTracesPerFlow;
    });
    for (const old of excess) fs.rmSync(this.file(flow, old.id), { force: true });
  }
}
