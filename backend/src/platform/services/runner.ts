import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { childEnvironment } from "../config/env.js";
import type { DebugAdapter, ServiceDefinition } from "../../model/services.js";
import { attachConfiguration, type AttachConfiguration } from "./debug-launch.js";
import { selectServices } from "./settings.js";

export type ServiceState = "running" | "starting" | "stopped" | "external" | "failed";

export interface ServiceStatus {
  id: string;
  label: string;
  kind: ServiceDefinition["kind"];
  group: string;
  port?: number;
  /** The port a debugger attaches to, when the service can be debugged. */
  debugPort?: number;
  /** Started with the debugger listening (so VS Code can attach). */
  debug?: boolean;
  /** The debugger is always listening (nothing to switch on), and which one it is. */
  debugAlways?: boolean;
  debugAdapter?: DebugAdapter;
  /** The VS Code attach entry for this service. Present whenever it has a debug port. */
  attach?: AttachConfiguration;
  /** The environments it can be pointed at, and the one it was started against (absent: its default). */
  stages?: Array<{ id: string; label: string; confirm: boolean }>;
  stage?: string;
  state: ServiceState;
  pid?: number;
  /** Plain words about the state: how long it has run, why it failed, "not started by the agent". */
  detail?: string;
  logFile?: string;
  /** process: the git repository its folder is in (relative to the workspace root) and the branch checked out there. */
  repo?: string;
  branch?: string;
}

export interface ServiceResult {
  id: string;
  action: "started" | "stopped" | "already-running" | "already-stopped" | "skipped" | "failed" | "switched";
  message: string;
}

/** What touches the machine, so tests can replace it. */
export interface ServiceHost {
  /** Runs a command and returns its output; rejects with the error text on a non-zero exit. */
  run(file: string, args: string[], options?: { cwd?: string; timeoutMs?: number }): Promise<string>;
  portOpen(port: number): Promise<boolean>;
  /** Process ids listening on a TCP port. Empty when nothing is, or the lookup cannot be done. */
  listeners(port: number): Promise<number[]>;
  alive(pid: number): boolean;
  /** Starts a detached shell script, logging to a file, and returns its pid. */
  spawnDetached(script: string, options: { cwd: string; env: NodeJS.ProcessEnv; logFile: string }): number;
  /** Signals a process group. */
  kill(pid: number, signal: NodeJS.Signals): void;
  sleep(ms: number): Promise<void>;
}

export const systemHost: ServiceHost = {
  run: (file, args, options) =>
    new Promise((resolve, reject) =>
      execFile(file, args, { cwd: options?.cwd, timeout: options?.timeoutMs ?? 120_000, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) =>
        error ? reject(new Error((stderr || stdout || error.message).toString().trim())) : resolve(stdout.toString())
      )
    ),
  portOpen: (port) =>
    new Promise((resolve) => {
      const socket = net.connect({ host: "127.0.0.1", port });
      const done = (open: boolean) => { socket.destroy(); resolve(open); };
      socket.setTimeout(500, () => done(false));
      socket.once("connect", () => done(true));
      socket.once("error", () => done(false));
    }),
  listeners: (port) =>
    new Promise((resolve) =>
      execFile("lsof", ["-nP", "-t", `-iTCP:${port}`, "-sTCP:LISTEN"], { timeout: 5000 }, (error, stdout) => {
        if (error) return resolve([]);
        resolve([...new Set(stdout.toString().split(/\s+/).map(Number).filter((pid) => Number.isInteger(pid) && pid > 1))]);
      })
    ),
  alive: (pid) => {
    try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
  },
  spawnDetached: (script, options) => {
    fs.mkdirSync(path.dirname(options.logFile), { recursive: true });
    const fd = fs.openSync(options.logFile, "a");
    const child = spawn("bash", ["-c", script], { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", fd, fd] });
    child.unref();
    fs.closeSync(fd);
    if (!child.pid) throw new Error("The shell did not start.");
    return child.pid;
  },
  kill: (pid, signal) => { try { process.kill(-pid, signal); } catch { try { process.kill(pid, signal); } catch { /* already gone */ } } },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

interface PidRecord { pid: number; startedAt: string; debug?: boolean; stage?: string }

export interface StartOptions {
  /** Start with the debugger listening. On restart, absent keeps the mode the service was running in. */
  debug?: boolean;
  /** Start against one of the service's stages (its own environment). "" is the default. On restart, absent keeps the one it was running against. */
  stage?: string;
}

/**
 * {inspect} becomes --inspect=<port> (Node), {debug_flag} becomes --debug <port> (Nest), and {delve} becomes a
 * headless Delve listen command (Go). Each is empty, or `go run` for {delve}, unless the service is started in debug mode.
 */
export function renderCommand(service: ServiceDefinition, debug: boolean, stage?: string): string {
  const port = service.debugPort;
  const chosen = stage ? service.stages?.find((item) => item.id === stage) : undefined;
  if (stage && !chosen) throw new Error(`${service.label} has no environment "${stage}". It can run against: ${(service.stages ?? []).map((item) => item.id).join(", ") || "none"}.`);
  const on = Boolean(debug && port);
  const delve = on ? `dlv debug --headless --listen=127.0.0.1:${port} --api-version=2 --accept-multiclient --continue` : "go run";
  return (chosen?.command ?? service.command ?? "")
    .replaceAll("{delve}", delve)
    .replaceAll("{inspect}", on ? `--inspect=${port}` : "")
    .replaceAll("{debug_flag}", on ? `--debug ${port}` : "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

const debuggable = (service: ServiceDefinition) => Boolean(service.debugPort && /\{(inspect|debug_flag|delve)\}/.test(service.command ?? ""));

/**
 * Starts, stops and reports the local services of one application. Processes it starts are detached, log to a file and are remembered by
 * pid; a process that was started some other way (a terminal) is reported as "external" and never stopped from here. Containers go through
 * the docker command line.
 */
export class LocalServices {
  constructor(
    private readonly options: {
      applicationId: string;
      definitions: ServiceDefinition[];
      workspaceRoot: string;
      /** Where pid files and logs are kept: <stateDir>/services/<application>. */
      stateDir: string;
      env?: NodeJS.ProcessEnv;
      host?: ServiceHost;
      /** Workspace-relative path of this application's debug/launch.json, when it has attach entries. */
      debugFile?: string;
    }
  ) {}

  private get host() { return this.options.host ?? systemHost; }
  private dir() { return path.join(this.options.stateDir, "services", this.options.applicationId); }
  private pidFile(id: string) { return path.join(this.dir(), `${id}.pid.json`); }
  logFile(id: string) { return path.join(this.dir(), `${id}.log`); }
  groups() { return [...new Set(this.options.definitions.map((item) => item.group))]; }
  debugLaunchFile() { return this.options.debugFile; }
  definitions() { return this.options.definitions; }

  private readPid(id: string): PidRecord | undefined {
    try { return JSON.parse(fs.readFileSync(this.pidFile(id), "utf8")) as PidRecord; } catch { return undefined; }
  }
  private clearPid(id: string) { fs.rmSync(this.pidFile(id), { force: true }); }

  /** Whether docker answers. Containers cannot be managed without it. */
  async dockerReady(): Promise<{ ready: boolean; detail: string }> {
    try { await this.host.run("docker", ["info", "--format", "{{.ServerVersion}}"], { timeoutMs: 8000 }); return { ready: true, detail: "Docker is running." }; }
    catch (error) { return { ready: false, detail: `Docker is not reachable: ${firstLine((error as Error).message)}. Start the docker service first (for example: sudo service docker start).` }; }
  }

  async status(target?: string): Promise<ServiceStatus[]> {
    const wanted = selectServices(this.options.definitions, target, false);
    const needsDocker = wanted.some((item) => item.kind !== "process");
    const docker = needsDocker ? await this.dockerReady() : { ready: true, detail: "" };
    return Promise.all(wanted.map(async (item) => ({ ...(await this.statusOf(item, docker)), ...(await this.gitOf(item)) })));
  }

  /** The repository a process service's folder is in and its checked-out branch ("HEAD" when detached). */
  private async gitOf(service: ServiceDefinition): Promise<{ repo: string; branch: string } | undefined> {
    if (service.kind !== "process" || !service.cwd) return undefined;
    try {
      const [top, branch] = (await this.host.run("git", ["rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"], { cwd: this.inside(service.cwd), timeoutMs: 5000 })).trim().split("\n");
      return top && branch ? { repo: path.relative(path.resolve(this.options.workspaceRoot), top) || ".", branch } : undefined;
    } catch { return undefined; }
  }

  /** Local branches of a service's repository, most recently committed first. */
  async branches(id: string): Promise<string[]> {
    const service = this.options.definitions.find((item) => item.id === id);
    if (!service || !(await this.gitOf(service))) throw new Error(`"${id}" is not a service in a git repository.`);
    const out = await this.host.run("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads"], { cwd: this.inside(service.cwd!), timeoutMs: 10_000 });
    return out.split("\n").map((line) => line.trim()).filter(Boolean);
  }

  /**
   * Checks out another branch in a service's repository. A branch that is not here yet is fetched from origin first. Git refuses when local
   * changes would be overwritten, and that message is passed on. Every service in the same repository moves with it.
   */
  async switchBranch(id: string, branch: string): Promise<ServiceResult> {
    const service = this.options.definitions.find((item) => item.id === id);
    const git = service && (await this.gitOf(service));
    if (!service || !git) throw new Error(`"${id}" is not a service in a git repository.`);
    if (!branch || branch.startsWith("-")) throw new Error("Name a branch.");
    const cwd = this.inside(service.cwd!);
    await this.host.run("git", ["check-ref-format", "--branch", branch], { cwd, timeoutMs: 5000 }).catch(() => { throw new Error(`"${branch}" is not a valid branch name.`); });
    try {
      await this.host.run("git", ["switch", branch], { cwd, timeoutMs: 60_000 });
    } catch (error) {
      await this.host.run("git", ["fetch", "origin", branch], { cwd, timeoutMs: 120_000 }).catch(() => { throw error; });
      await this.host.run("git", ["switch", branch], { cwd, timeoutMs: 60_000 });
    }
    const others = [];
    for (const item of this.options.definitions) if (item.id !== id && (await this.gitOf(item))?.repo === git.repo) others.push(item.id);
    return { id, action: "switched", message: `${git.repo} is now on ${branch}.${others.length ? ` Also in this repository: ${others.join(", ")}.` : ""} Restart the services that do not reload on their own.` };
  }

  private async statusOf(service: ServiceDefinition, docker: { ready: boolean; detail: string }): Promise<ServiceStatus> {
    const canAttach = Boolean(debuggable(service) || service.debugAlways);
    const attach = canAttach ? attachConfiguration(service) : undefined;
    const base = { id: service.id, label: service.label, kind: service.kind, group: service.group, ...(service.port ? { port: service.port } : {}), ...(canAttach ? { debugPort: service.debugPort } : {}), ...(service.debugAlways ? { debugAlways: true } : {}), ...(service.debugAdapter ? { debugAdapter: service.debugAdapter } : {}), ...(attach ? { attach } : {}), ...(service.stages ? { stages: service.stages.map((item) => ({ id: item.id, label: item.label, confirm: item.confirm })) } : {}) };
    if (service.kind !== "process") {
      if (!docker.ready) return { ...base, state: "stopped", detail: docker.detail };
      const up = await this.containerRunning(service);
      if (!up) return { ...base, state: "stopped" };
      if (service.port && !(await this.host.portOpen(service.port))) return { ...base, state: "starting", detail: `Container is up, port ${service.port} is not answering yet.` };
      return { ...base, state: "running" };
    }
    const record = this.readPid(service.id);
    const managed = record && this.host.alive(record.pid);
    if (record && !managed) this.clearPid(service.id);
    // Up is the app's port, or in debug mode the debug port when the app has no known port.
    const watch = service.port ?? (managed && record.debug ? service.debugPort : undefined);
    const open = watch ? await this.host.portOpen(watch) : undefined;
    if (managed) {
      const since = `since ${record.startedAt}`;
      const mode = { ...(record.debug || service.debugAlways ? { debug: true } : {}), ...(record.stage ? { stage: record.stage } : {}), pid: record.pid, logFile: this.logFile(service.id) };
      if (open === false) return { ...base, ...mode, state: "starting", detail: `Process is alive ${since}, port ${watch} is not answering yet.` };
      return { ...base, ...mode, state: "running", detail: `Started by the agent ${since}${record.stage ? `, against ${service.stages?.find((item) => item.id === record.stage)?.label ?? record.stage}` : ""}${record.debug || service.debugAlways ? `, debugger on port ${service.debugPort}` : ""}.` };
    }
    if (open) return { ...base, state: "external", detail: `Port ${service.port} is answering, but not from a process the agent started. Free port ends that process.` };
    return { ...base, state: "stopped", ...(record ? { detail: "The process ended on its own. See the log." } : {}), ...(fs.existsSync(this.logFile(service.id)) ? { logFile: this.logFile(service.id) } : {}) };
  }

  private async containerRunning(service: ServiceDefinition): Promise<boolean> {
    try {
      if (service.kind === "container") return (await this.host.run("docker", ["inspect", "-f", "{{.State.Running}}", service.container!])).trim() === "true";
      const out = await this.host.run("docker", ["compose", "-f", this.composePath(service), "ps", "--status", "running", "-q", ...(service.composeService ? [service.composeService] : [])]);
      return out.trim().length > 0;
    } catch { return false; }
  }

  private composePath(service: ServiceDefinition) { return this.inside(service.composeFile!); }

  /** A path under the workspace root. A service may not point outside it. */
  private inside(relative: string) {
    const root = path.resolve(this.options.workspaceRoot);
    const full = path.resolve(root, relative);
    if (full !== root && !full.startsWith(root + path.sep)) throw new Error(`"${relative}" is outside the workspace folder.`);
    return full;
  }

  async start(target?: string, options: StartOptions = {}): Promise<ServiceResult[]> {
    const wanted = selectServices(this.options.definitions, target, true);
    const docker = wanted.some((item) => item.kind !== "process") ? await this.dockerReady() : { ready: true, detail: "" };
    const results: ServiceResult[] = [];
    // Services that failed or were not started. What depends on one of them cannot start either, while a service that only lists it as an
    // optional dependency starts without it. Everything else carries on.
    const unavailable = new Map<string, "failed" | "skipped">();
    for (const service of wanted) {
      const blocker = service.dependsOn.find((id) => unavailable.has(id));
      if (blocker) {
        results.push({ id: service.id, action: "skipped", message: unavailable.get(blocker) === "failed" ? `Not started: ${blocker} failed.` : `Not started: ${blocker} was not started.` });
        unavailable.set(service.id, "skipped");
        continue;
      }
      const result = await this.startOne(service, docker, options).catch((error): ServiceResult => ({ id: service.id, action: "failed", message: (error as Error).message }));
      // A service that runs outside the agent ("skipped") is up, so it blocks nothing; only a failure does.
      if (result.action === "failed") unavailable.set(service.id, "failed");
      const without = service.optionalDependsOn.filter((id) => unavailable.has(id));
      results.push(without.length > 0 && result.action !== "failed" ? { ...result, message: `${result.message} Started without ${without.join(", ")}, which did not come up.` } : result);
    }
    return results;
  }

  private async startOne(service: ServiceDefinition, docker: { ready: boolean; detail: string }, options: StartOptions): Promise<ServiceResult> {
    const current = await this.statusOf(service, docker);
    if (current.state === "running" && service.kind === "process" && options.debug !== undefined && Boolean(current.debug) !== options.debug) {
      return { id: service.id, action: "already-running", message: `Already running ${current.debug ? "with" : "without"} the debugger. Restart it to switch.` };
    }
    if (current.state === "running" && service.kind === "process" && options.stage !== undefined && (current.stage ?? "") !== options.stage) {
      return { id: service.id, action: "already-running", message: `Already running ${current.stage ? `against ${current.stage}` : "with its default environment"}. Restart it to switch.` };
    }
    if (current.state === "running") return { id: service.id, action: "already-running", message: "Already running." };
    if (current.state === "external") return { id: service.id, action: "skipped", message: current.detail ?? "Running outside the agent." };
    if (service.kind !== "process") {
      if (!docker.ready) return { id: service.id, action: "failed", message: docker.detail };
      if (service.kind === "container") await this.host.run("docker", ["start", service.container!]);
      else await this.host.run("docker", ["compose", "-f", this.composePath(service), "up", "-d", ...(service.composeService ? [service.composeService] : [])], { timeoutMs: 600_000 });
      return this.waitUp(service, "Container started.");
    }
    if (current.state === "starting") return this.waitUp(service, "Was starting; now up.");
    const cwd = service.cwd ? this.inside(service.cwd) : path.resolve(this.options.workspaceRoot);
    if (!fs.existsSync(cwd)) return { id: service.id, action: "failed", message: `Folder not found: ${cwd}` };
    const debug = options.debug === true;
    if (debug && service.debugAlways) return { id: service.id, action: "failed", message: `Its debugger is always on (port ${service.debugPort}), so there is nothing to switch. Attach to it from VS Code.` };
    if (debug && !debuggable(service)) return { id: service.id, action: "failed", message: "This service has no debugger port set up (debug_port and {inspect}, {debug_flag} or {delve} in services.yaml)." };
    const stage = options.stage || undefined;
    if (stage && !service.stages?.some((item) => item.id === stage)) return { id: service.id, action: "failed", message: `${service.label} has no environment "${stage}". It can run against: ${(service.stages ?? []).map((item) => item.id).join(", ") || "none"}.` };
    const script = [service.prelude, renderCommand(service, debug, stage)].filter(Boolean).join("\n");
    const pid = this.host.spawnDetached(script, { cwd, env: { ...childEnvironment(this.options.env ?? process.env), ...service.env }, logFile: this.logFile(service.id) });
    fs.mkdirSync(this.dir(), { recursive: true });
    fs.writeFileSync(this.pidFile(service.id), JSON.stringify({ pid, startedAt: new Date().toISOString(), ...(debug ? { debug: true } : {}), ...(stage ? { stage } : {}) } satisfies PidRecord), { mode: 0o600 });
    return this.waitUp(service, `Started${stage ? ` against ${service.stages?.find((item) => item.id === stage)?.label ?? stage}` : ""}${debug ? ` with the debugger on port ${service.debugPort}` : ""} (pid ${pid}). Log: ${this.logFile(service.id)}`);
  }

  /** Waits for the port (or, without one, a short moment of staying alive). */
  private async waitUp(service: ServiceDefinition, started: string): Promise<ServiceResult> {
    const deadline = Date.now() + service.startTimeoutSeconds * 1000;
    const debugging = service.kind === "process" && this.readPid(service.id)?.debug;
    const settle = service.port || (debugging && service.debugPort) ? 0 : service.kind === "process" ? 1500 : 0;
    if (settle) await this.host.sleep(settle);
    for (;;) {
      const now = await this.statusOf(service, { ready: true, detail: "" });
      if (now.state === "running") return { id: service.id, action: "started", message: started };
      if (now.state === "stopped" || now.state === "failed") return { id: service.id, action: "failed", message: `Stopped right after starting.${this.tail(service.id)}` };
      if (Date.now() >= deadline) return { id: service.id, action: "failed", message: `Still not answering on port ${service.port ?? service.debugPort} after ${service.startTimeoutSeconds}s. It may need longer: check the log.${this.tail(service.id)}` };
      await this.host.sleep(500);
    }
  }

  private tail(id: string, count = 5) {
    try {
      const lines = fs.readFileSync(this.logFile(id), "utf8").trimEnd().split(/\r?\n/).slice(-count);
      return lines.length ? `\n  last log lines:\n${lines.map((line) => `    ${line}`).join("\n")}` : "";
    } catch { return ""; }
  }

  /** The last lines of a process service's log. */
  logs(id: string, count = 100): string {
    if (!this.options.definitions.some((item) => item.id === id)) throw new Error(`No service "${id}".`);
    try { return fs.readFileSync(this.logFile(id), "utf8").trimEnd().split(/\r?\n/).slice(-Math.max(1, Math.min(count, 2000))).join("\n"); } catch { return ""; }
  }

  async stop(target?: string): Promise<ServiceResult[]> {
    const wanted = selectServices(this.options.definitions, target, false).reverse();
    const docker = wanted.some((item) => item.kind !== "process") ? await this.dockerReady() : { ready: true, detail: "" };
    const results: ServiceResult[] = [];
    for (const service of wanted) results.push(await this.stopOne(service, docker).catch((error): ServiceResult => ({ id: service.id, action: "failed", message: (error as Error).message })));
    return results;
  }

  private async stopOne(service: ServiceDefinition, docker: { ready: boolean; detail: string }): Promise<ServiceResult> {
    if (service.kind !== "process") {
      if (!docker.ready) return { id: service.id, action: "failed", message: docker.detail };
      if (!(await this.containerRunning(service))) return { id: service.id, action: "already-stopped", message: "Not running." };
      if (service.kind === "container") await this.host.run("docker", ["stop", service.container!], { timeoutMs: 60_000 });
      else await this.host.run("docker", ["compose", "-f", this.composePath(service), "stop", ...(service.composeService ? [service.composeService] : [])], { timeoutMs: 120_000 });
      return { id: service.id, action: "stopped", message: "Container stopped." };
    }
    const record = this.readPid(service.id);
    if (!record || !this.host.alive(record.pid)) {
      this.clearPid(service.id);
      if (service.port && (await this.host.portOpen(service.port))) return { id: service.id, action: "skipped", message: `Port ${service.port} is answering from a process the agent did not start, so it was left alone.` };
      return { id: service.id, action: "already-stopped", message: "Not running." };
    }
    this.host.kill(record.pid, "SIGTERM");
    for (let waited = 0; waited < 10_000 && this.host.alive(record.pid); waited += 250) await this.host.sleep(250);
    if (this.host.alive(record.pid)) { this.host.kill(record.pid, "SIGKILL"); await this.host.sleep(250); }
    this.clearPid(service.id);
    return this.host.alive(record.pid) ? { id: service.id, action: "failed", message: `Process ${record.pid} would not stop.` } : { id: service.id, action: "stopped", message: "Stopped." };
  }

  /**
   * Ends whatever is listening on a service's port, including a process this agent did not start.
   * Only ports named for a service are accepted, so this cannot be aimed at an arbitrary port.
   */
  async freePort(target?: string): Promise<ServiceResult[]> {
    const wanted = selectServices(this.options.definitions, target, false);
    const results: ServiceResult[] = [];
    for (const service of wanted) {
      if (service.kind !== "process" || !service.port) {
        if (wanted.length === 1) results.push({ id: service.id, action: "skipped", message: "This one is not a process with a port. Stop a container with Stop." });
        continue;
      }
      results.push(await this.freeOne(service).catch((error): ServiceResult => ({ id: service.id, action: "failed", message: (error as Error).message })));
    }
    if (results.length === 0) results.push({ id: target ?? "all", action: "already-stopped", message: "No service port to free." });
    return results;
  }

  private async freeOne(service: ServiceDefinition): Promise<ServiceResult> {
    if (service.kind !== "process" || !service.port) return { id: service.id, action: "skipped", message: "This one is not a process with a port. Stop a container with Stop." };
    const ports = [service.port, ...(service.debugPort ? [service.debugPort] : [])];
    const found = new Set<number>();
    for (const port of ports) for (const pid of await this.host.listeners(port)) found.add(pid);
    const pids = [...found].filter((pid) => pid > 1 && pid !== process.pid);
    if (pids.length === 0) {
      if (await this.host.portOpen(service.port)) return { id: service.id, action: "failed", message: `Port ${service.port} is in use, but the listener could not be found.` };
      return { id: service.id, action: "already-stopped", message: `Port ${service.port} is free.` };
    }
    for (const pid of pids) this.host.kill(pid, "SIGTERM");
    for (let waited = 0; waited < 3000 && pids.some((pid) => this.host.alive(pid)); waited += 250) await this.host.sleep(250);
    for (const pid of pids) if (this.host.alive(pid)) this.host.kill(pid, "SIGKILL");
    await this.host.sleep(200);
    this.clearPid(service.id);
    if (await this.host.portOpen(service.port)) return { id: service.id, action: "failed", message: `Port ${service.port} is still in use.` };
    return { id: service.id, action: "stopped", message: `Freed port ${service.port}${pids.length ? ` (pid ${pids.join(", ")})` : ""}.` };
  }

  /** Stops then starts. Without options.debug each service comes back in the mode it was running in. */
  async restart(target?: string, options: StartOptions = {}): Promise<ServiceResult[]> {
    const wanted = selectServices(this.options.definitions, target, false);
    // How each was running, so it comes back the same way unless the person chose otherwise.
    const was = new Map(wanted.map((item) => { const record = this.readPid(item.id); return [item.id, { debug: Boolean(record?.debug), stage: record?.stage ?? "" }] as const; }));
    const stopped = await this.stop(target);
    const results = stopped.filter((item) => item.action === "failed");
    const first = was.get(wanted[0].id)!;
    const same = wanted.every((item) => was.get(item.id)!.debug === first.debug && was.get(item.id)!.stage === first.stage);
    if (options.debug !== undefined || options.stage !== undefined || same) {
      return [...results, ...(await this.start(target, { debug: options.debug ?? first.debug, stage: options.stage ?? first.stage }))];
    }
    // Mixed modes: each one back the way it was.
    for (const service of wanted) results.push(...(await this.start(service.id, { debug: was.get(service.id)!.debug, stage: was.get(service.id)!.stage })));
    return results;
  }
}

function firstLine(text: string) { return text.split(/\r?\n/)[0]; }
