import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { interpolate } from "../config/env.js";
import type { ApplicationServices, ServiceDefinition, ServiceKind } from "../../model/services.js";
import { resolveDebugAdapter, writeAttachLaunch } from "./debug-launch.js";

const portToken = /\{port:([^}]+)\}/g;

/** name=port lines. The same port cannot be given to two names. */
export function readPortsFile(file: string): Record<string, number> {
  if (!fs.existsSync(file)) throw new Error(`Ports file not found: ${file}`);
  const ports: Record<string, number> = {};
  const used = new Map<number, string>();
  for (const [index, rawLine] of fs.readFileSync(file, "utf8").split(/\r?\n/).entries()) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) throw new Error(`${file}:${index + 1}: expected name=port.`);
    const key = line.slice(0, eq).trim();
    const value = Number(line.slice(eq + 1).trim());
    if (!Number.isInteger(value) || value <= 0 || value >= 65536) throw new Error(`${file}:${index + 1}: invalid port for ${key}.`);
    if (ports[key] !== undefined) throw new Error(`${file}: ${key} is listed twice.`);
    const other = used.get(value);
    if (other) throw new Error(`${file}: port ${value} is assigned to both ${other} and ${key}.`);
    ports[key] = value;
    used.set(value, key);
  }
  return ports;
}

function portOf(ports: Record<string, number>, file: string, key: string) {
  const port = ports[key];
  if (port === undefined) throw new Error(`${file}: no port named ${key}.`);
  return port;
}

/** The ports_file a configuration names, resolved against baseDir. Undefined when it names none. */
function portsFilePath(raw: unknown, baseDir: string, source: string): string | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const named = (raw as { ports_file?: unknown }).ports_file;
  if (named === undefined) return undefined;
  const relative = String(named).trim();
  if (!relative) throw new Error(`${source}: ports_file is empty.`);
  return path.resolve(baseDir, relative);
}

const warnedMissingPortsFiles = new Set<string>();

/**
 * True when the configuration names a ports file that is not on this machine. The agent config is shared
 * between machines, and the ports file belongs to the machine that runs that application locally, so a
 * missing file is not a configuration error: it only means that application cannot run locally here.
 * Warns once per configuration file instead of stopping the server.
 */
export function portsFileMissing(raw: unknown, baseDir: string, source: string, dropped: string[] = []): boolean {
  const file = portsFilePath(raw, baseDir, source);
  if (!file || fs.existsSync(file)) return false;
  if (!warnedMissingPortsFiles.has(source)) {
    warnedMissingPortsFiles.add(source);
    const what = dropped.length ? `${dropped.join(", ")} ${dropped.length === 1 ? "is" : "are"} left out` : "the local ports it names are unavailable";
    console.warn(`${source}: ports file ${file} is not on this machine, so ${what} here.`);
  }
  return true;
}

/** True when a value still needs a port from the ports file: a {port:name} token, port_from or debug_port_from. */
function needsPorts(value: unknown): boolean {
  if (typeof value === "string") return value.includes("{port:");
  if (Array.isArray(value)) return value.some(needsPorts);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, item]) => key === "port_from" || key === "debug_port_from" || needsPorts(item));
}

/**
 * Fills {port:name} and port_from from ports_file. The path is relative to baseDir. No ports_file leaves the
 * value unchanged. When the ports file is missing on this machine, each top-level section that needs a port
 * from it is left out, because it would fail validation or start something on the wrong port.
 */
export function applyPortsFile<T>(raw: T, baseDir: string, source: string): T {
  const file = portsFilePath(raw, baseDir, source);
  if (!file) return raw;
  if (!fs.existsSync(file)) {
    const { ports_file: _unused, ...rest } = raw as Record<string, unknown>;
    const dropped = Object.keys(rest).filter((key) => needsPorts(rest[key]));
    portsFileMissing(raw, baseDir, source, dropped);
    for (const key of dropped) delete rest[key];
    return rest as T;
  }
  const ports = readPortsFile(file);
  const applied = fillPorts(raw, ports, file) as Record<string, unknown>;
  delete applied.ports_file;
  return applied as T;
}

function fillPorts(value: unknown, ports: Record<string, number>, file: string): unknown {
  if (typeof value === "string") return value.replace(portToken, (_match, key: string) => String(portOf(ports, file, key)));
  if (Array.isArray(value)) return value.map((item) => fillPorts(item, ports, file));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (key === "port_from" || key === "debug_port_from") continue;
    out[key] = fillPorts(item, ports, file);
  }
  const named = value as { port_from?: unknown; debug_port_from?: unknown };
  if (named.port_from !== undefined) {
    const key = String(named.port_from).trim();
    const port = portOf(ports, file, key);
    if (out.port !== undefined && Number(out.port) !== port) throw new Error(`${file}: ${key} is port ${port}, not ${String(out.port)}.`);
    out.port = port;
  }
  if (named.debug_port_from !== undefined) {
    const key = String(named.debug_port_from).trim();
    const port = portOf(ports, file, key);
    if (out.debug_port !== undefined && Number(out.debug_port) !== port) throw new Error(`${file}: ${key} is port ${port}, not ${String(out.debug_port)}.`);
    out.debug_port = port;
  }
  return out;
}

/** Reads applications/<id>/services.yaml. A missing file means this application has nothing to start locally. */
export function readApplicationServices(dir: string | undefined, env: NodeJS.ProcessEnv = process.env): ApplicationServices | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "services.yaml");
  if (!fs.existsSync(file)) return undefined;
  const raw = interpolate(yaml.parse(fs.readFileSync(file, "utf8")) ?? {}, env) as RawServices;
  // Every service listens on a port from that file, so without it nothing here can be started on this machine.
  if (portsFileMissing(raw, dir, file, ["services"])) return undefined;
  const services = normalizeServices(applyPortsFile(raw, dir, file), file);
  // Each application keeps its own attach file, written from these definitions so the ports stay in one place.
  writeAttachLaunch(dir, services.services);
  return services;
}

export function normalizeServices(raw: RawServices, source = "services.yaml"): ApplicationServices {
  const services: ServiceDefinition[] = [];
  for (const entry of raw.services ?? []) {
    const id = String(entry.id ?? "").trim();
    if (!/^[\w.-]+$/.test(id)) throw new Error(`${source}: every service needs an id of letters, digits, dot, dash or underscore (got "${entry.id ?? ""}").`);
    if (services.some((item) => item.id === id)) throw new Error(`${source}: service "${id}" is listed twice.`);
    const kind = String(entry.kind ?? (entry.container ? "container" : entry.compose_file ? "compose" : "process")).trim() as ServiceKind;
    if (kind !== "process" && kind !== "container" && kind !== "compose") throw new Error(`${source}: service ${id} has kind "${entry.kind}". Use process, container or compose.`);
    const command = String(entry.command ?? "").trim();
    const container = String(entry.container ?? "").trim();
    const composeFile = String(entry.compose_file ?? "").trim();
    if (kind === "process" && !command) throw new Error(`${source}: process service ${id} needs a command.`);
    if (kind === "container" && !container) throw new Error(`${source}: container service ${id} needs a container name.`);
    if (kind === "compose" && !composeFile) throw new Error(`${source}: compose service ${id} needs compose_file.`);
    const port = entry.port === undefined ? undefined : Number(entry.port);
    if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) throw new Error(`${source}: service ${id} has an invalid port.`);
    const debugPort = entry.debug_port === undefined ? undefined : Number(entry.debug_port);
    if (debugPort !== undefined && !(Number.isInteger(debugPort) && debugPort > 0 && debugPort < 65536)) throw new Error(`${source}: service ${id} has an invalid debug_port.`);
    if (debugPort && kind !== "process") throw new Error(`${source}: service ${id}: debug_port is for process services.`);
    const debugAlways = entry.debug_always === true;
    if (debugAlways && !debugPort) throw new Error(`${source}: service ${id}: debug_always needs debug_port.`);
    const debugAdapter = resolveDebugAdapter(command, entry.debug_adapter === undefined ? undefined : String(entry.debug_adapter).trim(), source, id);
    const stages = (entry.stages ?? []).map((stage) => {
      const stageId = String(stage.id ?? "").trim();
      const stageCommand = String(stage.command ?? "").trim();
      if (!/^[a-z0-9][a-z0-9-]*$/.test(stageId)) throw new Error(`${source}: service ${id} has a stage with id "${stage.id}". Use lower-case letters, digits and dashes.`);
      if (!stageCommand) throw new Error(`${source}: service ${id} stage ${stageId} needs a command.`);
      return { id: stageId, label: String(stage.label ?? stageId).trim() || stageId, command: stageCommand, confirm: stage.confirm === true };
    });
    if (stages.length && kind !== "process") throw new Error(`${source}: service ${id}: stages are for process services.`);
    if (new Set(stages.map((stage) => stage.id)).size !== stages.length) throw new Error(`${source}: service ${id} lists a stage twice.`);
    services.push({
      id,
      label: String(entry.label ?? id).trim() || id,
      kind,
      group: String(entry.group ?? "default").trim() || "default",
      dependsOn: (entry.depends_on ?? []).map(String),
      optionalDependsOn: (entry.optional_depends_on ?? []).map(String),
      ...(command ? { command } : {}),
      ...(entry.cwd ? { cwd: String(entry.cwd) } : {}),
      ...(entry.prelude ? { prelude: String(entry.prelude) } : {}),
      env: Object.fromEntries(Object.entries(entry.env ?? {}).map(([key, value]) => [key, String(value)])),
      ...(container ? { container } : {}),
      ...(composeFile ? { composeFile } : {}),
      ...(entry.compose_service ? { composeService: String(entry.compose_service) } : {}),
      ...(port ? { port } : {}),
      ...(debugPort ? { debugPort } : {}),
      ...(debugAlways ? { debugAlways } : {}),
      ...(debugAdapter ? { debugAdapter } : {}),
      ...(stages.length ? { stages } : {}),
      startTimeoutSeconds: Math.max(1, Number(entry.start_timeout_seconds ?? 60)),
    });
  }
  for (const service of services) {
    for (const dep of [...service.dependsOn, ...service.optionalDependsOn]) if (!services.some((item) => item.id === dep)) throw new Error(`${source}: service ${service.id} depends on "${dep}", which is not listed.`);
    for (const dep of service.optionalDependsOn) if (service.dependsOn.includes(dep)) throw new Error(`${source}: service ${service.id} lists "${dep}" in both depends_on and optional_depends_on.`);
  }
  return { services };
}

/**
 * The services to act on: a service id, a group name, or all when nothing is named. With dependencies (starting), what they need comes
 * first. Without (stopping), only what was asked for, in file order.
 */
export function selectServices(all: ServiceDefinition[], target?: string, withDependencies = true): ServiceDefinition[] {
  const wanted = !target || target === "all" ? all : all.filter((item) => item.id === target || item.group === target);
  if (wanted.length === 0) throw new Error(`No service or group named "${target}". Known: ${all.map((item) => item.id).join(", ") || "none"}; groups: ${[...new Set(all.map((item) => item.group))].join(", ") || "none"}.`);
  if (!withDependencies) return all.filter((item) => wanted.includes(item));
  const ordered: ServiceDefinition[] = [];
  const visit = (service: ServiceDefinition, trail: string[]) => {
    if (ordered.includes(service)) return;
    if (trail.includes(service.id)) throw new Error(`Services depend on each other in a circle: ${[...trail, service.id].join(" -> ")}.`);
    // An optional dependency also starts first, so that the service finds it up when it can be.
    for (const dep of [...service.dependsOn, ...service.optionalDependsOn]) visit(all.find((item) => item.id === dep)!, [...trail, service.id]);
    ordered.push(service);
  };
  for (const service of all.filter((item) => wanted.includes(item))) visit(service, []);
  return ordered;
}

export interface RawServices {
  services?: Array<{
    id?: string; label?: string; kind?: string; group?: string; depends_on?: string[]; optional_depends_on?: string[]; command?: string; cwd?: string; prelude?: string;
    env?: Record<string, unknown>; container?: string; compose_file?: string; compose_service?: string; port?: number | string; debug_port?: number | string; debug_always?: boolean; debug_adapter?: string; stages?: Array<{ id?: string; label?: string; command?: string; confirm?: boolean }>; start_timeout_seconds?: number;
  }>;
}
