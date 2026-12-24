import fs from "node:fs";
import path from "node:path";
import type { TestKit, TestKitEnvironment, TestKitEnvironmentResults, TestKitResults, TestKitStep, TestKitStepResult } from "../../model/test-kits.js";
import { fill, fillDeep, listKits, missingValues, readKit, valuesFor } from "./kit.js";

/** What the runner needs from the outside, so tests can give fakes. */
export interface TestKitDeps {
  /** Sends a message. Without a cluster, the first cluster that allows sending. */
  produce(message: { cluster?: string; topic: string; key?: string; value: string }): Promise<{ cluster: string; partition: number; offset: string }>;
  /** The log file of a local service. */
  logFile(serviceId: string): string;
  /** Lines of a logs.yaml environment that contain the text, from the last minutes. */
  searchLogs(environment: string, text: string, logService: string | undefined, minutes: number): Promise<string[]>;
  /** Of these local services, the ones that are not running. */
  notRunning?(serviceIds: string[]): Promise<string[]>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

const pollLocalMs = 1000;
const pollRemoteMs = 10_000;
/** Remote logs arrive late, so a search looks this far back. */
const remoteMinutes = 15;
const maxEvidence = 400;
const maxRead = 20 * 1024 * 1024;

/** The message of a JSON log line, or the line itself. */
export function readableLine(line: string): string {
  const trimmed = line.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { message?: unknown };
      if (typeof parsed.message === "string") return parsed.message;
    } catch {
      // Not JSON after all: the line as it is.
    }
  }
  return trimmed;
}

const shorten = (line: string) => (line.length > maxEvidence ? `${line.slice(0, maxEvidence)}…` : line);

/** The size of a file, or 0 when it is not there yet. */
function sizeOf(file: string) {
  try {
    return fs.statSync(file).size;
  } catch {
    return 0;
  }
}

/** The lines written to a file since an offset. A file that got shorter was started again, so it is read from its start. */
function linesSince(file: string, offset: number): string[] {
  const size = sizeOf(file);
  const from = size < offset ? 0 : offset;
  if (size <= from) return [];
  const start = Math.max(from, size - maxRead);
  const buffer = Buffer.alloc(size - start);
  const fd = fs.openSync(file, "r");
  try {
    fs.readSync(fd, buffer, 0, buffer.length, start);
  } finally {
    fs.closeSync(fd);
  }
  return buffer.toString("utf8").split(/\r?\n/);
}

/** Runs the steps of an application's test kits and keeps their results per environment. */
export class TestKitRunner {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(
    readonly applicationDir: string,
    private readonly resultsDir: string,
    readonly environments: TestKitEnvironment[],
    private readonly deps: TestKitDeps
  ) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.now = deps.now ?? Date.now;
  }

  /** Of these local services, the ones that are not running, so a run can say what to start. */
  notRunning(serviceIds: string[]) {
    return this.deps.notRunning ? this.deps.notRunning(serviceIds) : Promise.resolve([]);
  }

  list() {
    return listKits(this.applicationDir).map(({ key, kit, error }) => {
      const results = this.results(key);
      const counts = Object.fromEntries(
        Object.entries(results.environments).map(([environment, saved]) => [environment, { passed: Object.values(saved.steps).filter((item) => item.status.endsWith("pass") || item.status === "passed").length, failed: Object.values(saved.steps).filter((item) => item.status.endsWith("fail") || item.status === "failed").length }])
      );
      return { key, title: kit?.title ?? key, steps: kit?.steps.length ?? 0, ...(error ? { error } : {}), results: counts };
    });
  }

  get(key: string) {
    return { kit: readKit(this.applicationDir, key), results: this.results(key), environments: this.environments };
  }

  results(key: string): TestKitResults {
    try {
      return JSON.parse(fs.readFileSync(this.resultsFile(key), "utf8")) as TestKitResults;
    } catch {
      return { key, environments: {} };
    }
  }

  /** Runs one step: sends its message, if any, then waits for every expected line. */
  async runStep(input: { key: string; step: string; environment: string; values: Record<string, unknown>; by: string }): Promise<TestKitStepResult> {
    const kit = readKit(this.applicationDir, input.key);
    const step = this.step(kit, input.step);
    const environment = this.environment(input.environment);
    if (!step.send && step.expect.length === 0) throw Object.assign(new Error("This step is checked by hand. Mark it passed or failed."), { status: 400 });
    const values = valuesFor(kit, input.values);
    const missing = missingValues(step, values);
    if (missing.length) throw Object.assign(new Error(`Fill in ${missing.join(", ")} first.`), { status: 400 });

    const results = this.results(kit.key);
    const session = results.environments[environment.id] ?? this.startSession(kit, environment);
    results.environments[environment.id] = session;

    const result = environment.kind === "local" ? await this.runLocal(step, values, session) : await this.runRemote(step, values, environment);
    session.steps[step.id] = { ...result, by: input.by };
    this.save(results);
    return session.steps[step.id];
  }

  /** Records a step checked by hand, or overrides a result. */
  mark(input: { key: string; step: string; environment: string; passed: boolean; by: string; detail?: string }): TestKitStepResult {
    const kit = readKit(this.applicationDir, input.key);
    const step = this.step(kit, input.step);
    const environment = this.environment(input.environment);
    const results = this.results(kit.key);
    const session = results.environments[environment.id] ?? this.startSession(kit, environment);
    results.environments[environment.id] = session;
    session.steps[step.id] = { status: input.passed ? "manual-pass" : "manual-fail", at: new Date(this.now()).toISOString(), detail: input.detail?.trim() || (input.passed ? "Checked by hand: passed." : "Checked by hand: failed."), evidence: [], by: input.by };
    this.save(results);
    return session.steps[step.id];
  }

  /** Forgets an environment's results. The next step starts a new session, reading logs from that point. */
  clear(key: string, environment: string) {
    const results = this.results(key);
    delete results.environments[environment];
    this.save(results);
  }

  /** The results of one environment as a Markdown table, for a pull request or a ticket. */
  report(key: string, environmentId: string): string {
    const kit = readKit(this.applicationDir, key);
    const environment = this.environment(environmentId);
    const session = this.results(key).environments[environmentId];
    const label = (status?: string) => (status === "passed" ? "Passed" : status === "failed" ? "Failed" : status === "manual-pass" ? "Passed (by hand)" : status === "manual-fail" ? "Failed (by hand)" : "Not run");
    const cell = (value: string) => value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
    const rows = kit.steps.map((step) => {
      const result = session?.steps[step.id];
      const evidence = result?.evidence.length ? result.evidence.map((line) => `\`${cell(line).replace(/`/g, "'")}\``).join("<br>") : cell(result?.detail ?? "");
      return `| ${cell(step.title)} | ${label(result?.status)} | ${evidence} |`;
    });
    const passed = kit.steps.filter((step) => /pass/.test(session?.steps[step.id]?.status ?? "")).length;
    const day = session ? new Date(session.startedAt).toISOString().slice(0, 10) : "";
    return [`**${kit.key} tests, ${environment.label}${day ? `, ${day}` : ""}: ${passed} of ${kit.steps.length} passed**`, "", "| Step | Result | Evidence |", "|---|---|---|", ...rows].join("\n");
  }

  private async runLocal(step: TestKitStep, values: Record<string, string>, session: TestKitEnvironmentResults): Promise<Omit<TestKitStepResult, "by">> {
    const started = this.now();
    const checks = step.expect.map((check) => ({ text: fill(check.contains, values), service: check.service }));
    const unnamed = checks.find((check) => !check.service);
    if (unnamed) throw Object.assign(new Error(`Step ${step.id}: an expected line needs service: the local service whose log has it.`), { status: 400 });
    // A step that sends reads the logs from just before it sends; one that only checks reads from the start of the session.
    const from = new Map(checks.map((check) => [check.service!, step.send ? sizeOf(this.deps.logFile(check.service!)) : (session.logOffsets[check.service!] ?? 0)]));
    let sent = "";
    if (step.send) {
      const kafka = step.send.kafka;
      const value = fillDeep(kafka.value, values, started);
      const topic = fill(kafka.topic, values, started);
      const result = await this.deps.produce({ ...(kafka.cluster ? { cluster: kafka.cluster } : {}), topic, ...(kafka.key !== undefined ? { key: fill(kafka.key, values, started) } : {}), value: typeof value === "string" ? value : JSON.stringify(value) });
      sent = `Sent to ${result.cluster}/${topic} (partition ${result.partition}, offset ${result.offset}). `;
    }
    const found = new Map<string, string>();
    const deadline = started + step.waitSeconds * 1000;
    for (;;) {
      for (const check of checks) {
        if (found.has(check.text)) continue;
        const line = linesSince(this.deps.logFile(check.service!), from.get(check.service!) ?? 0).map(readableLine).find((item) => item.includes(check.text));
        if (line) found.set(check.text, shorten(line));
      }
      if (found.size === checks.length || this.now() >= deadline) break;
      await this.sleep(pollLocalMs);
    }
    return this.outcome(checks.map((check) => check.text), found, sent, step.waitSeconds);
  }

  private async runRemote(step: TestKitStep, values: Record<string, string>, environment: TestKitEnvironment): Promise<Omit<TestKitStepResult, "by">> {
    const started = this.now();
    const checks = step.expect.map((check) => ({ text: fill(check.contains, values), logService: check.logService }));
    const sent = step.send ? `The message was not sent: in ${environment.label} it has to happen there. ` : "";
    const found = new Map<string, string>();
    const deadline = started + step.waitSeconds * 1000;
    for (;;) {
      for (const check of checks) {
        if (found.has(check.text)) continue;
        const line = (await this.deps.searchLogs(environment.id, check.text, check.logService, remoteMinutes)).map(readableLine).find((item) => item.includes(check.text));
        if (line) found.set(check.text, shorten(line));
      }
      if (found.size === checks.length || this.now() >= deadline) break;
      await this.sleep(pollRemoteMs);
    }
    return this.outcome(checks.map((check) => check.text), found, sent, step.waitSeconds);
  }

  private outcome(expected: string[], found: Map<string, string>, sent: string, waitSeconds: number): Omit<TestKitStepResult, "by"> {
    const missing = expected.filter((text) => !found.has(text));
    const evidence = expected.filter((text) => found.has(text)).map((text) => found.get(text)!);
    const at = new Date(this.now()).toISOString();
    if (missing.length === 0) return { status: "passed", at, detail: `${sent}Every expected line appeared.`, evidence };
    return { status: "failed", at, detail: `${sent}Not seen within ${waitSeconds}s: ${missing.map((text) => `"${shorten(text)}"`).join("; ")}.`, evidence };
  }

  private startSession(kit: TestKit, environment: TestKitEnvironment): TestKitEnvironmentResults {
    const services = environment.kind === "local" ? [...new Set(kit.steps.flatMap((step) => step.expect.map((check) => check.service).filter((item): item is string => Boolean(item))))] : [];
    return { startedAt: new Date(this.now()).toISOString(), logOffsets: Object.fromEntries(services.map((service) => [service, sizeOf(this.deps.logFile(service))])), steps: {} };
  }

  private step(kit: TestKit, id: string) {
    const step = kit.steps.find((item) => item.id === id);
    if (!step) throw Object.assign(new Error(`${kit.key} has no step "${id}".`), { status: 404 });
    return step;
  }

  private environment(id: string) {
    const environment = this.environments.find((item) => item.id === id);
    if (!environment) throw Object.assign(new Error(`No test environment "${id}". Use ${this.environments.map((item) => item.id).join(", ")}.`), { status: 400 });
    if (!environment.ready) throw Object.assign(new Error(`${environment.label} is not set up: ${environment.detail ?? "see its settings"}.`), { status: 400 });
    return environment;
  }

  private resultsFile(key: string) {
    return path.join(this.resultsDir, `${key}.json`);
  }

  private save(results: TestKitResults) {
    fs.mkdirSync(this.resultsDir, { recursive: true });
    const file = this.resultsFile(results.key);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(results, null, 2));
    fs.renameSync(`${file}.tmp`, file);
  }
}
