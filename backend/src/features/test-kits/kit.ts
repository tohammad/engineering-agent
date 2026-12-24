import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import type { TestKit, TestKitLogCheck, TestKitStep } from "../../model/test-kits.js";

/** A kit's key is its file name: letters, digits and dashes, like a ticket key. */
export const kitKeyPattern = /^[A-Za-z][A-Za-z0-9]*-\d+$/;
const idPattern = /^[\w-]+$/;
const defaultWaitSeconds = 20;
const maxWaitSeconds = 600;

const text = (value: unknown) => (value === undefined || value === null ? "" : String(value).trim());

export const kitsDir = (applicationDir: string) => path.join(applicationDir, "test-kits");

/** The kits of an application, sorted by key. A file that does not read is listed with its error, so one bad kit does not hide the rest. */
export function listKits(applicationDir: string): Array<{ key: string; kit?: TestKit; error?: string }> {
  const dir = kitsDir(applicationDir);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .map((name) => name.replace(/\.ya?ml$/, ""))
    .filter((key) => kitKeyPattern.test(key))
    .sort()
    .map((key) => {
      try {
        return { key, kit: readKit(applicationDir, key) };
      } catch (error) {
        return { key, error: (error as Error).message };
      }
    });
}

export function readKit(applicationDir: string, key: string): TestKit {
  if (!kitKeyPattern.test(key)) throw Object.assign(new Error(`"${key}" is not a kit key.`), { status: 400 });
  const file = ["yaml", "yml"].map((ext) => path.join(kitsDir(applicationDir), `${key}.${ext}`)).find((item) => fs.existsSync(item));
  if (!file) throw Object.assign(new Error(`No test kit ${key}. Add test-kits/${key}.yaml to the application's folder.`), { status: 404 });
  return normalizeKit((yaml.parse(fs.readFileSync(file, "utf8")) ?? {}) as Record<string, unknown>, key, path.basename(file));
}

export function normalizeKit(raw: Record<string, unknown>, key: string, source = `${key}.yaml`): TestKit {
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const variables = list(raw.variables).map((entry: Record<string, unknown>) => {
    const name = text(entry.name);
    if (!idPattern.test(name)) throw new Error(`${source}: every variable needs a name of letters, digits, dash or underscore (got "${entry.name ?? ""}").`);
    return { name, label: text(entry.label) || name, ...(entry.default !== undefined ? { default: text(entry.default) } : {}) };
  });
  const steps: TestKitStep[] = list(raw.steps).map((entry: Record<string, unknown>, index: number) => {
    const id = text(entry.id) || `step-${index + 1}`;
    if (!idPattern.test(id)) throw new Error(`${source}: step id "${id}" may hold only letters, digits, dash or underscore.`);
    const title = text(entry.title);
    if (!title) throw new Error(`${source}: step ${id} needs a title.`);
    const kafka = (entry.send as Record<string, unknown> | undefined)?.kafka as Record<string, unknown> | undefined;
    if (entry.send && !kafka) throw new Error(`${source}: step ${id} has send without kafka. Only Kafka messages can be sent.`);
    if (kafka && (!text(kafka.topic) || kafka.value === undefined)) throw new Error(`${source}: step ${id} sends to Kafka without a topic or a value.`);
    const expect: TestKitLogCheck[] = list(entry.expect).map((check: Record<string, unknown>) => {
      const contains = text(check.log ?? check.contains);
      if (!contains) throw new Error(`${source}: step ${id} has an expect without the log text to look for.`);
      return { contains, ...(text(check.service) ? { service: text(check.service) } : {}), ...(text(check.log_service) ? { logService: text(check.log_service) } : {}) };
    });
    const wait = Number(entry.wait_seconds ?? defaultWaitSeconds);
    if (!Number.isFinite(wait) || wait < 1 || wait > maxWaitSeconds) throw new Error(`${source}: step ${id} wait_seconds must be 1 to ${maxWaitSeconds}.`);
    return {
      id,
      title,
      ...(text(entry.before) ? { before: text(entry.before) } : {}),
      ...(kafka ? { send: { kafka: { ...(text(kafka.cluster) ? { cluster: text(kafka.cluster) } : {}), topic: text(kafka.topic), ...(kafka.key !== undefined ? { key: text(kafka.key) } : {}), value: kafka.value } } } : {}),
      expect,
      waitSeconds: wait,
      ...(text(entry.note) ? { note: text(entry.note) } : {}),
    };
  });
  if (new Set(steps.map((step) => step.id)).size !== steps.length) throw new Error(`${source}: two steps share an id.`);
  return {
    key,
    title: text(raw.title) || key,
    ...(text(raw.summary) ? { summary: text(raw.summary) } : {}),
    links: list(raw.links).map((entry: Record<string, unknown>) => ({ label: text(entry.label) || text(entry.url), url: text(entry.url) })).filter((link) => /^https?:\/\//.test(link.url)),
    variables,
    setup: list(raw.setup).map(text).filter(Boolean),
    steps,
  };
}

/** Puts values in for {name}. {now} is the time in milliseconds. A name with no value is left as it is, so a missing value shows. */
export function fill(template: string, values: Record<string, string>, now = Date.now()): string {
  return template.replace(/\{([\w-]+)\}/g, (match, name: string) => (name === "now" ? String(now) : values[name] !== undefined && values[name] !== "" ? values[name] : match));
}

/** fill() through every string of an object or list. */
export function fillDeep(value: unknown, values: Record<string, string>, now = Date.now()): unknown {
  if (typeof value === "string") return fill(value, values, now);
  if (Array.isArray(value)) return value.map((item) => fillDeep(item, values, now));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, fillDeep(item, values, now)]));
  return value;
}

/** The values a step uses: the kit's defaults, then what the person typed. */
export function valuesFor(kit: TestKit, typed: Record<string, unknown>): Record<string, string> {
  const values: Record<string, string> = {};
  for (const variable of kit.variables) {
    const given = typed[variable.name];
    values[variable.name] = typeof given === "string" && given.trim() ? given.trim() : (variable.default ?? "");
  }
  return values;
}

/** Variables a step needs that have no value yet. */
export function missingValues(step: TestKitStep, values: Record<string, string>): string[] {
  const used = JSON.stringify([step.send ?? {}, step.expect]).match(/\{([\w-]+)\}/g) ?? [];
  return [...new Set(used.map((item) => item.slice(1, -1)))].filter((name) => name !== "now" && name in values && !values[name]);
}
