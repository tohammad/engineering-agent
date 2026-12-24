import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { childEnvironment } from "../config/env.js";
import type { ApplicationCommands, CommandDefinition, CommandEnvironment, CommandRunRecord, CommandRunStatus } from "../../model/commands.js";
import { looksSecret, referencedName } from "./settings.js";

/** A process the runner started. The real one is a shell; tests supply a fake. */
export interface RunningProcess {
  onData(listener: (chunk: string) => void): void;
  onExit(listener: (code: number | null) => void): void;
  kill(signal: NodeJS.Signals): void;
}

export interface CommandHost {
  start(script: string, options: { cwd: string; env: NodeJS.ProcessEnv }): RunningProcess;
}

export const shellHost: CommandHost = {
  start(script, options) {
    const child = spawn("bash", ["-c", script], { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
    return {
      onData: (listener) => {
        child.stdout?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
        child.stderr?.on("data", (chunk: Buffer) => listener(chunk.toString("utf8")));
      },
      onExit: (listener) => {
        child.once("close", (code) => listener(code));
        // A shell that cannot start never closes normally.
        child.once("error", () => listener(null));
      },
      kill: (signal) => {
        try { if (child.pid) process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* already gone */ } }
      },
    };
  },
};

const maxValueLength = 4000;
const mask = "••••••";
/** Shorter values are not masked: they would blank out ordinary words in the output. */
const minMaskedLength = 4;

export interface CommandOverview {
  environments: Array<{
    id: string;
    label: string;
    description?: string;
    confirm: boolean;
    /** Variables the person must type to use it. */
    ask: string[];
    /** False when it refers to a variable of the engine's own environment (backend/.env) that is not set. */
    ready: boolean;
    missing: string[];
    /** Names it sets, never their values. */
    sets: string[];
  }>;
  commands: Array<Omit<CommandDefinition, "env" | "prelude" | "command"> & { command: string }>;
}

export interface StartRequest {
  commandId: string;
  environmentId: string;
  /** What the person typed, by variable name. */
  values?: Record<string, unknown>;
  /** The environment's id typed back, when the environment asks for it. */
  confirm?: string;
  by: string;
}

/**
 * Runs the commands of one application. A command is one the application listed, the environment is one it listed, and the only values a person can
 * add are the variables the command declares. The values reach the process as environment variables, never in the command line, and are masked in the
 * output and left out of what is kept.
 */
export class CommandRuns {
  private readonly live = new Map<string, { process: RunningProcess; key: string }>();

  constructor(
    private readonly options: {
      applicationId: string;
      definitions: ApplicationCommands;
      workspaceRoot: string;
      /** Records and logs are kept in <stateDir>/commands/<application>. */
      stateDir: string;
      /** The engine's own environment, where ${NAME} values are read. */
      env?: NodeJS.ProcessEnv;
      host?: CommandHost;
      maxConcurrent?: number;
      now?: () => Date;
    }
  ) {}

  private get env() { return this.options.env ?? process.env; }
  private get host() { return this.options.host ?? shellHost; }
  private now() { return (this.options.now ?? (() => new Date()))(); }
  private dir() { return path.join(this.options.stateDir, "commands", this.options.applicationId); }
  private recordFile(id: string) { return path.join(this.dir(), `${id}.json`); }
  private logFile(id: string) { return path.join(this.dir(), `${id}.log`); }

  /** What the console shows. Environment values are never in it: only whether each environment is ready and which names it sets. */
  overview(): CommandOverview {
    return {
      environments: this.options.definitions.environments.map((environment) => {
        const resolved = this.resolveEnvironment(environment);
        return { id: environment.id, label: environment.label, ...(environment.description ? { description: environment.description } : {}), confirm: environment.confirm, ask: environment.ask, ready: resolved.missing.length === 0, missing: resolved.missing, sets: Object.keys(environment.env) };
      }),
      commands: this.options.definitions.commands.map(({ env: _env, prelude: _prelude, ...rest }) => rest),
    };
  }

  /** The environment's values, with ${NAME} read from the engine's own environment. */
  private resolveEnvironment(environment: CommandEnvironment) {
    const values: Record<string, string> = {};
    const missing: string[] = [];
    for (const [name, text] of Object.entries(environment.env)) {
      const reference = referencedName(text);
      if (!reference) { values[name] = text; continue; }
      const value = this.env[reference];
      if (value === undefined || value === "") missing.push(reference);
      else values[name] = value;
    }
    return { values, missing: [...new Set(missing)] };
  }

  /** A path under the workspace root. A command may not run outside it. */
  private inside(relative: string) {
    const root = path.resolve(this.options.workspaceRoot);
    const full = path.resolve(root, relative);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`"${relative}" is outside the workspace folder.`);
    return full;
  }

  /** Starts a command. It returns as soon as the process is started: the output and the end are followed with output() and get(). */
  start(request: StartRequest): CommandRunRecord {
    const refuse = (message: string, status = 400) => Object.assign(new Error(message), { status });
    const command = this.options.definitions.commands.find((item) => item.id === request.commandId);
    if (!command) throw refuse(`No command "${request.commandId}".`, 404);
    const environment = this.options.definitions.environments.find((item) => item.id === request.environmentId);
    if (!environment) throw refuse(`No environment "${request.environmentId}".`, 404);
    if (command.environments && !command.environments.includes(environment.id)) throw refuse(`${command.label} cannot run against ${environment.label}.`);
    if (environment.confirm && request.confirm !== environment.id) throw refuse(`${environment.label} asks for confirmation: type "${environment.id}" to run ${command.label} against it.`, 409);

    const resolved = this.resolveEnvironment(environment);
    if (resolved.missing.length) throw refuse(`${environment.label} is not set up on this machine: ${resolved.missing.join(", ")} ${resolved.missing.length === 1 ? "is" : "are"} missing from the engine's environment (backend/.env).`);

    // Only what the command declares can be set from the console.
    const declared = new Map(command.variables.map((item) => [item.name, item]));
    const typed: Record<string, string> = {};
    for (const [name, raw] of Object.entries(request.values ?? {})) {
      if (!declared.has(name)) throw refuse(`${command.label} takes no variable named ${name}.`);
      if (raw === undefined || raw === null) continue;
      const text = String(raw);
      if (text === "") continue;
      if (text.length > maxValueLength || text.includes("\0")) throw refuse(`The value of ${name} is not usable.`);
      typed[name] = text;
    }
    const values: Record<string, string> = { ...command.env, ...resolved.values, ...typed };
    for (const name of environment.ask) {
      if (!typed[name] && !resolved.values[name]) throw refuse(`${environment.label} needs you to give ${declared.get(name)?.label ?? name} (${name}).`);
    }
    for (const variable of command.variables) {
      if (values[variable.name] === undefined && variable.default !== undefined) values[variable.name] = variable.default;
      if (variable.required && !values[variable.name]) throw refuse(`${variable.label} (${variable.name}) is needed to run ${command.label}.`);
    }

    const key = `${command.id}:${environment.id}`;
    if ([...this.live.values()].some((item) => item.key === key)) throw refuse(`${command.label} is already running against ${environment.label}.`, 409);
    if (this.live.size >= (this.options.maxConcurrent ?? 3)) throw refuse("Too many commands are running. Wait for one to finish.", 429);

    const cwd = this.inside(command.cwd);
    if (!fs.existsSync(cwd)) throw refuse(`Folder not found: ${command.cwd}.`);

    const secrets = new Set<string>();
    for (const [name, value] of Object.entries(values)) {
      if (value.length >= minMaskedLength && (declared.get(name)?.secret ?? looksSecret(name))) {
        secrets.add(value);
        secrets.add(encodeURIComponent(value));
      }
    }
    const record: CommandRunRecord = {
      id: `${this.now().getTime().toString(36)}-${crypto.randomBytes(3).toString("hex")}`,
      applicationId: this.options.applicationId,
      commandId: command.id,
      commandLabel: command.label,
      environmentId: environment.id,
      environmentLabel: environment.label,
      startedBy: request.by,
      startedAt: this.now().toISOString(),
      status: "running",
      typed: Object.keys(typed),
    };
    fs.mkdirSync(this.dir(), { recursive: true });
    fs.writeFileSync(this.logFile(record.id), "", { mode: 0o600 });
    this.save(record);
    this.prune();

    const script = [command.prelude, command.command].filter(Boolean).join("\n");
    const maskLine = (line: string) => [...secrets].reduce((text, secret) => text.split(secret).join(mask), line);
    let process_: RunningProcess;
    try {
      process_ = this.host.start(script, { cwd, env: { ...childEnvironment(this.env), ...values } });
    } catch (error) {
      return this.finish(record, "failed", null, maskLine(error instanceof Error ? error.message : String(error)));
    }
    this.live.set(record.id, { process: process_, key });

    // Output is masked a line at a time, so a secret split across two chunks is still caught.
    let pending = "";
    const write = (text: string) => fs.appendFileSync(this.logFile(record.id), text);
    process_.onData((chunk) => {
      pending += chunk;
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() ?? "";
      if (lines.length) write(lines.map(maskLine).join("\n") + "\n");
    });
    let timedOut = false;
    let cancelled = false;
    const timer = setTimeout(() => {
      timedOut = true;
      process_.kill("SIGTERM");
      setTimeout(() => process_.kill("SIGKILL"), 5000).unref();
    }, command.timeoutSeconds * 1000);
    timer.unref();
    this.cancelled.set(record.id, () => { cancelled = true; process_.kill("SIGTERM"); setTimeout(() => process_.kill("SIGKILL"), 5000).unref(); });
    process_.onExit((code) => {
      clearTimeout(timer);
      if (pending) write(maskLine(pending) + "\n");
      this.live.delete(record.id);
      this.cancelled.delete(record.id);
      const status: CommandRunStatus = timedOut ? "timed-out" : cancelled ? "cancelled" : code === 0 ? "succeeded" : "failed";
      this.finish(record, status, code, timedOut ? `Stopped after ${command.timeoutSeconds} seconds.` : cancelled ? "Cancelled." : code === 0 ? undefined : code === null ? "The command could not be started." : `Exited with code ${code}.`);
    });
    return { ...record };
  }

  private readonly cancelled = new Map<string, () => void>();

  private finish(record: CommandRunRecord, status: CommandRunStatus, code: number | null, detail?: string) {
    record.status = status;
    record.finishedAt = this.now().toISOString();
    if (code !== null) record.exitCode = code;
    if (detail) record.detail = detail;
    this.save(record);
    return { ...record };
  }

  private save(record: CommandRunRecord) {
    fs.writeFileSync(this.recordFile(record.id), JSON.stringify(record, null, 2), { mode: 0o600 });
  }

  /** Stops a command that is running. */
  cancel(id: string) {
    const stop = this.cancelled.get(id);
    if (!stop) throw Object.assign(new Error("That command is not running."), { status: 409 });
    stop();
  }

  /** A saved run. One that was running when the server stopped is shown as failed, since nothing is running it now. */
  get(id: string): CommandRunRecord | undefined {
    if (!/^[a-z0-9-]+$/.test(id)) return undefined;
    let record: CommandRunRecord;
    try { record = JSON.parse(fs.readFileSync(this.recordFile(id), "utf8")) as CommandRunRecord; } catch { return undefined; }
    if (record.status === "running" && !this.live.has(id)) {
      record = { ...record, status: "failed", finishedAt: record.finishedAt ?? this.now().toISOString(), detail: "The server stopped while this was running." };
      this.save(record);
    }
    return record;
  }

  /** Newest first. */
  list(limit = 30, owner?: string): CommandRunRecord[] {
    if (!fs.existsSync(this.dir())) return [];
    return fs.readdirSync(this.dir())
      .filter((name) => name.endsWith(".json"))
      .map((name) => this.get(name.slice(0, -5)))
      .filter((record): record is CommandRunRecord => Boolean(record))
      // One person's list is cut before the limit, so other people's newer runs cannot push theirs out of the page.
      .filter((record) => !owner || String(record.startedBy ?? "").trim().toLowerCase() === owner.trim().toLowerCase())
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, limit);
  }

  /**
   * Removes finished runs and their output: one run, or every finished run (of one person, when `owner` is given). A run that is still going is
   * never removed. Returns how many were.
   */
  remove(options: { id?: string; owner?: string } = {}): number {
    if (!fs.existsSync(this.dir())) return 0;
    const owner = options.owner?.trim().toLowerCase();
    let removed = 0;
    for (const name of fs.readdirSync(this.dir()).filter((item) => item.endsWith(".json"))) {
      const id = name.slice(0, -5);
      if (options.id && id !== options.id) continue;
      const record = this.get(id);
      if (!record || record.status === "running" || this.live.has(id)) continue;
      if (owner && String(record.startedBy ?? "").trim().toLowerCase() !== owner) continue;
      fs.rmSync(this.recordFile(id), { force: true });
      fs.rmSync(this.logFile(id), { force: true });
      removed += 1;
    }
    return removed;
  }

  /** The output from a byte position on, and where to continue from. */
  output(id: string, after = 0): { text: string; next: number } | undefined {
    if (!this.get(id)) return undefined;
    let fd: number;
    try { fd = fs.openSync(this.logFile(id), "r"); } catch { return { text: "", next: 0 }; }
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, Math.min(after, size));
      // A long output is read in pieces, so one answer stays small.
      const length = Math.min(size - start, 256 * 1024);
      const buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, start);
      return { text: buffer.toString("utf8"), next: start + length };
    } finally {
      fs.closeSync(fd);
    }
  }

  /** Old runs are removed so the folder does not grow for ever. */
  private prune(keep = 100) {
    const names = fs.readdirSync(this.dir()).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).sort();
    for (const id of names.slice(0, Math.max(0, names.length - keep))) {
      if (this.live.has(id)) continue;
      fs.rmSync(this.recordFile(id), { force: true });
      fs.rmSync(this.logFile(id), { force: true });
    }
  }
}
