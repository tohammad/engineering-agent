import fs from "node:fs";
import path from "node:path";
import type { DebugAdapter, ServiceDefinition } from "../../model/services.js";

/** Written next to services.yaml: agent-config/applications/<id>/debug/launch.json */
export const debugLaunchPath = "debug/launch.json";

/** One VS Code / Cursor attach entry for a service the agent started with a debugger listening. */
export interface AttachConfiguration {
  name: string;
  type: "go" | "node" | "debugpy";
  request: "attach";
  mode?: "remote";
  host?: string;
  port?: number;
  cwd?: string;
  restart?: boolean;
  skipFiles?: string[];
  justMyCode?: boolean;
  connect?: { host: string; port: number };
}

/** A launch.json document: the attach entries for one application, and one compound that attaches to all of them. */
export interface AttachLaunchDocument {
  version: "0.2.0";
  configurations: AttachConfiguration[];
  compounds?: Array<{ name: string; configurations: string[] }>;
}

const nodeToken = /\{(inspect|debug_flag)\}/;

/**
 * The debugger a service uses. An explicit debug_adapter wins. Otherwise {delve} is Go and {inspect} or {debug_flag} is Node.
 * Python is always explicit, because debugpy is started by the command itself.
 */
export function resolveDebugAdapter(command: string | undefined, explicit: string | undefined, source: string, id: string): DebugAdapter | undefined {
  if (explicit !== undefined && explicit !== "node" && explicit !== "python" && explicit !== "go") {
    throw new Error(`${source}: service ${id} has debug_adapter "${explicit}". Use node, python or go.`);
  }
  const delve = Boolean(command?.includes("{delve}"));
  const node = Boolean(command && nodeToken.test(command));
  if (delve && node) throw new Error(`${source}: service ${id} uses both {delve} and a Node debug token. Use one.`);
  if (explicit === "go" && node) throw new Error(`${source}: service ${id} is debug_adapter go and also uses a Node debug token.`);
  if (explicit === "node" && delve) throw new Error(`${source}: service ${id} is debug_adapter node and also uses {delve}.`);
  if (explicit === "python" && (delve || node)) throw new Error(`${source}: service ${id} is debug_adapter python and also uses {delve} or a Node debug token.`);
  if (explicit) return explicit;
  if (delve) return "go";
  if (node) return "node";
  return undefined;
}

/** The attach entry for one service. Absent when it has no debug port. Names stay unique when two labels match. */
export function attachConfigurations(services: ServiceDefinition[]): AttachConfiguration[] {
  const used = new Set<string>();
  const configurations: AttachConfiguration[] = [];
  for (const service of services) {
    if (service.kind !== "process" || !service.debugPort) continue;
    const adapter = service.debugAdapter ?? "node";
    let name = `Attach: ${service.label}`;
    if (used.has(name)) name = `Attach: ${service.label} (${service.id})`;
    used.add(name);
    const cwd = service.cwd ? `\${workspaceFolder}/${service.cwd}` : undefined;
    if (adapter === "go") {
      configurations.push({ name, type: "go", request: "attach", mode: "remote", host: "127.0.0.1", port: service.debugPort, ...(cwd ? { cwd } : {}) });
    } else if (adapter === "python") {
      configurations.push({ name, type: "debugpy", request: "attach", connect: { host: "127.0.0.1", port: service.debugPort }, justMyCode: false, ...(cwd ? { cwd } : {}) });
    } else {
      configurations.push({ name, type: "node", request: "attach", port: service.debugPort, restart: true, skipFiles: ["<node_internals>/**"], ...(cwd ? { cwd } : {}) });
    }
  }
  return configurations;
}

export function attachConfiguration(service: ServiceDefinition): AttachConfiguration | undefined {
  return attachConfigurations([service])[0];
}

/** The launch.json for one application. The compound is omitted when there is nothing to attach to, or only one service. */
export function attachLaunchDocument(services: ServiceDefinition[]): AttachLaunchDocument {
  const configurations = attachConfigurations(services);
  const compounds = configurations.length > 1 ? [{ name: "Attach all", configurations: configurations.map((item) => item.name) }] : [];
  return { version: "0.2.0", configurations, ...(compounds.length ? { compounds } : {}) };
}

/**
 * Writes applications/<id>/debug/launch.json from the service list, and leaves it untouched when the text is already
 * the same. Removes it when no service can be attached to. Returns the file path, or undefined when there is nothing to write.
 */
export function writeAttachLaunch(dir: string, services: ServiceDefinition[]): string | undefined {
  const file = path.join(dir, debugLaunchPath);
  const document = attachLaunchDocument(services);
  if (document.configurations.length === 0) {
    if (fs.existsSync(file)) fs.rmSync(file);
    return undefined;
  }
  const text = `${JSON.stringify(document, null, 2)}\n`;
  if (!fs.existsSync(file) || fs.readFileSync(file, "utf8") !== text) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  return file;
}
