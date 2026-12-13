import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import type { ApplicationCommands, CommandDefinition, CommandEnvironment, CommandVariable } from "../../model/commands.js";

const idPattern = /^[\w.-]+$/;
const variableName = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Names that change how a program is loaded or found rather than what it works on, so a console value must never set them. */
const forbiddenVariables = /^(PATH|LD_\w+|DYLD_\w+|NODE_OPTIONS|PYTHONPATH|PYTHONSTARTUP|BASH_ENV|ENV|SHELL|HOME|IFS|PS4|PROMPT_COMMAND)$/i;
/** Names that usually hold a secret, so their values are masked in the output even when the file does not say so. */
const secretLooking = /(PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|PRIVATE|CREDENTIAL|_URI$|_URL$|CONNECTION)/i;

export const looksSecret = (name: string) => secretLooking.test(name);

/** Reads applications/<id>/commands.yaml. A missing file means this application offers no commands. */
export function readApplicationCommands(dir: string | undefined): ApplicationCommands | undefined {
  if (!dir) return undefined;
  const file = path.join(dir, "commands.yaml");
  if (!fs.existsSync(file)) return undefined;
  // Not interpolated here: a ${NAME} value is read when the command runs, so a secret is not copied into the loaded configuration.
  return normalizeCommands((yaml.parse(fs.readFileSync(file, "utf8")) ?? {}) as RawCommands, file);
}

const stringMap = (value: Record<string, unknown> | undefined, source: string, owner: string) =>
  Object.fromEntries(
    Object.entries(value ?? {}).map(([name, text]) => {
      if (!variableName.test(name) || forbiddenVariables.test(name)) throw new Error(`${source}: ${owner} sets "${name}", which is not allowed as an environment variable.`);
      return [name, String(text ?? "")];
    })
  );

export function normalizeCommands(raw: RawCommands, source = "commands.yaml"): ApplicationCommands {
  const environments: CommandEnvironment[] = [];
  for (const entry of raw.environments ?? []) {
    const id = String(entry.id ?? "").trim();
    if (!idPattern.test(id)) throw new Error(`${source}: every environment needs an id of letters, digits, dot, dash or underscore (got "${entry.id ?? ""}").`);
    if (environments.some((item) => item.id === id)) throw new Error(`${source}: environment "${id}" is listed twice.`);
    environments.push({
      id,
      label: String(entry.label ?? id).trim() || id,
      ...(entry.description ? { description: String(entry.description) } : {}),
      confirm: entry.confirm === true,
      ask: (entry.ask ?? []).map(String),
      env: stringMap(entry.env, source, `environment ${id}`),
    });
  }
  const commands: CommandDefinition[] = [];
  for (const entry of raw.commands ?? []) {
    const id = String(entry.id ?? "").trim();
    if (!idPattern.test(id)) throw new Error(`${source}: every command needs an id of letters, digits, dot, dash or underscore (got "${entry.id ?? ""}").`);
    if (commands.some((item) => item.id === id)) throw new Error(`${source}: command "${id}" is listed twice.`);
    const command = String(entry.command ?? "").trim();
    if (!command) throw new Error(`${source}: command ${id} needs a command.`);
    const cwd = String(entry.cwd ?? "").trim();
    if (!cwd) throw new Error(`${source}: command ${id} needs a cwd (the repository folder, relative to the workspace).`);
    const allowed = entry.environments?.map(String);
    for (const name of allowed ?? []) if (!environments.some((item) => item.id === name)) throw new Error(`${source}: command ${id} lists environment "${name}", which is not defined.`);
    const variables: CommandVariable[] = (entry.variables ?? []).map((item) => {
      const name = String(item.name ?? "").trim();
      if (!variableName.test(name) || forbiddenVariables.test(name)) throw new Error(`${source}: command ${id} has a variable "${name}", which is not allowed as an environment variable.`);
      const control = String(item.control ?? "text").trim();
      if (control !== "text" && control !== "checkbox") throw new Error(`${source}: command ${id} variable ${name} has control "${item.control}". Use text or checkbox.`);
      const only = item.environments?.map((value) => String(value).trim()).filter(Boolean);
      for (const envId of only ?? []) {
        if (!environments.some((env) => env.id === envId)) throw new Error(`${source}: command ${id} variable ${name} lists environment "${envId}", which is not defined.`);
        if (allowed && !allowed.includes(envId)) throw new Error(`${source}: command ${id} variable ${name} lists environment "${envId}", which the command cannot run against.`);
      }
      return {
        name,
        label: String(item.label ?? name).trim() || name,
        ...(item.help ? { help: String(item.help) } : {}),
        secret: item.secret === undefined ? looksSecret(name) : item.secret === true,
        required: item.required === true,
        ...(item.default !== undefined ? { default: String(item.default) } : {}),
        control,
        ...(only ? { environments: only } : {}),
      };
    });
    const menu = String(entry.menu ?? "").trim();
    if (menu && menu !== "deploy") throw new Error(`${source}: command ${id} has menu "${entry.menu}". Use deploy, or leave it out.`);
    const services = (entry.services ?? []).map((item) => {
      const serviceId = String(item.id ?? "").trim();
      if (!idPattern.test(serviceId)) throw new Error(`${source}: command ${id} has a service id "${item.id ?? ""}". Use letters, digits, dot, dash or underscore.`);
      const repo = String(item.repo ?? "").trim();
      if (!repo) throw new Error(`${source}: command ${id} service ${serviceId} needs a repo.`);
      return { id: serviceId, label: String(item.label ?? serviceId).trim() || serviceId, repo, group: String(item.group ?? "Services").trim() || "Services", checked: item.checked === true };
    });
    if (new Set(services.map((item) => item.id)).size !== services.length) throw new Error(`${source}: command ${id} lists a service id twice.`);
    const servicesVariable = String(entry.services_variable ?? "").trim();
    if (menu === "deploy") {
      if (services.length === 0) throw new Error(`${source}: command ${id} is on the Deploy page, so it needs services.`);
      if (!servicesVariable || !variables.some((item) => item.name === servicesVariable)) throw new Error(`${source}: command ${id} needs services_variable set to one of its variables.`);
    }
    const timeoutSeconds = Number(entry.timeout_seconds ?? 600);
    if (!(timeoutSeconds >= 1 && timeoutSeconds <= 3600)) throw new Error(`${source}: command ${id} has timeout_seconds ${entry.timeout_seconds}. Use 1 to 3600.`);
    commands.push({
      id,
      label: String(entry.label ?? id).trim() || id,
      ...(entry.description ? { description: String(entry.description) } : {}),
      group: String(entry.group ?? "default").trim() || "default",
      cwd,
      ...(entry.prelude ? { prelude: String(entry.prelude) } : {}),
      command,
      variables,
      env: stringMap(entry.env, source, `command ${id}`),
      ...(allowed ? { environments: allowed } : {}),
      ...(menu === "deploy" ? { menu: "deploy" as const, servicesVariable, services } : {}),
      timeoutSeconds,
    });
  }
  // What an environment asks the person for must be something the commands can take.
  for (const environment of environments) {
    for (const name of environment.ask) {
      const takers = commands.filter((item) => !item.environments || item.environments.includes(environment.id));
      if (takers.some((item) => !item.variables.some((variable) => variable.name === name))) throw new Error(`${source}: environment ${environment.id} asks for ${name}, which not every command it can run declares as a variable.`);
    }
  }
  return { environments, commands };
}

/** The ${NAME} a value refers to, or undefined for a value that is plain text. */
export const referencedName = (value: string) => /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(value.trim())?.[1];

export interface RawCommands {
  environments?: Array<{ id?: string; label?: string; description?: string; confirm?: boolean; ask?: string[]; env?: Record<string, unknown> }>;
  commands?: Array<{
    id?: string; label?: string; description?: string; group?: string; cwd?: string; prelude?: string; command?: string; environments?: string[];
    menu?: string; services_variable?: string;
    services?: Array<{ id?: string; label?: string; repo?: string; group?: string; checked?: boolean }>;
    env?: Record<string, unknown>; timeout_seconds?: number | string;
    variables?: Array<{ name?: string; label?: string; help?: string; secret?: boolean; required?: boolean; default?: unknown; control?: string; environments?: string[] }>;
  }>;
}
