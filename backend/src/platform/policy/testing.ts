import { normalizeQa, type QaPolicy } from "./qa.js";

/**
 * The application's catalogue of test data: named scenarios QA owns, such as "a customer with Gift Wrap off". The agent
 * picks scenarios by name when it designs and writes tests, and proposes a new one (for QA to approve) when none fits.
 */
export interface TestScenario {
  id: string;
  title: string;
  /** available: it exists and can be used as it is. needed: it is wanted and does not exist yet. */
  status: "available" | "needed";
  description: string;
  tags: string[];
  /** What the data holds, in a line each. */
  contains: string[];
  /** Where it is, and how to create or load it: a fixture, a factory, a script and its command, or a login. */
  how: string;
}

/** The variables the application reads its database from, so the test database can be pointed at: each is the connection url or the database name. */
export interface TestDatabaseSpec {
  env: Record<string, "url" | "name">;
  /** Anything that is not covered, such as another server the application also reads. */
  note?: string;
  /** How the empty test database is filled once from a local copy of the application's data (npm run test-db -- seed). */
  seed?: { sourceEnv: string; skip: string[] };
}

/** How the data a run creates is handled: whether it is removed afterwards, and the rules for creating it. */
export interface TestDataPolicy {
  /** on_pass removes a run's data when its tests pass and keeps it when they fail (to investigate); always and never do what they say. */
  cleanup: "on_pass" | "always" | "never";
  /** How to create test data in this application (which factories to use) and what to stamp on it. Shown to the agent that writes tests. */
  contract: string;
}

export interface TestingPolicy {
  scenarios: TestScenario[];
  database?: TestDatabaseSpec;
  data?: TestDataPolicy;
  /** The environments browser tests can be run against from the console. */
  qa?: QaPolicy;
}

export const noTesting: TestingPolicy = { scenarios: [] };

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : typeof value === "string" && value.trim() ? [value.trim()] : []);

/** Reads the `testing:` part of policy.yaml. Mistakes are errors, so a typo cannot silently hide a scenario from the agent. */
export function normalizeTesting(raw: Record<string, any> | undefined, source = "policy.yaml"): TestingPolicy {
  const scenarios: TestScenario[] = [];
  const seen = new Set<string>();
  (Array.isArray(raw?.scenarios) ? raw.scenarios : []).forEach((item: Record<string, unknown>, index: number) => {
    const where = `${source} testing.scenarios[${index}]`;
    const id = text(item?.id).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(id)) throw new Error(`${where} has an invalid id "${text(item?.id)}". Use lower-case words and hyphens, such as customer-gift-wrap-off.`);
    if (seen.has(id)) throw new Error(`${where} repeats the id "${id}".`);
    seen.add(id);
    const status = text(item.status || "available").toLowerCase();
    if (status !== "available" && status !== "needed") throw new Error(`${where} (${id}) has status "${status}". Use available or needed.`);
    const how = text(item.how);
    if (status === "available" && !how) throw new Error(`${where} (${id}) is available but says nothing about how to use it. Add how:.`);
    scenarios.push({ id, title: text(item.title) || id, status, description: text(item.description), tags: list(item.tags).map((tag) => tag.toLowerCase()), contains: list(item.contains), how });
  });
  return { scenarios, ...(raw?.database ? { database: normalizeDatabase(raw.database, source) } : {}), ...(raw?.data ? { data: normalizeData(raw.data, source) } : {}), ...(raw?.qa ? { qa: normalizeQa(raw.qa, source) } : {}) };
}

function normalizeDatabase(raw: Record<string, any>, source: string): TestDatabaseSpec {
  const where = `${source} testing.database`;
  const entries = Object.entries(raw?.env && typeof raw.env === "object" && !Array.isArray(raw.env) ? (raw.env as Record<string, unknown>) : {});
  if (entries.length === 0) throw new Error(`${where} needs env: a list of the variables the application reads, each set to url or name.`);
  const env: Record<string, "url" | "name"> = {};
  for (const [name, kind] of entries) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) throw new Error(`${where}.env has "${name}", which is not an environment variable name.`);
    if (kind !== "url" && kind !== "name") throw new Error(`${where}.env.${name} is "${text(kind)}". Use url or name.`);
    env[name] = kind;
  }
  const seed = raw.seed && typeof raw.seed === "object" ? (raw.seed as Record<string, any>) : undefined;
  const sourceEnv = text(seed?.source_env);
  if (seed && !/^[A-Z_][A-Z0-9_]*$/.test(sourceEnv)) throw new Error(`${where}.seed.source_env must be the name of an environment variable holding the local database address.`);
  const skip = Array.isArray(seed?.skip) ? (seed!.skip as unknown[]).map(text).filter(Boolean) : [];
  return { env, ...(text(raw.note) ? { note: text(raw.note) } : {}), ...(seed ? { seed: { sourceEnv, skip } } : {}) };
}

function normalizeData(raw: Record<string, any>, source: string): TestDataPolicy {
  const where = `${source} testing.data`;
  const cleanup = text(raw.cleanup || "on_pass").toLowerCase();
  if (cleanup !== "on_pass" && cleanup !== "always" && cleanup !== "never") throw new Error(`${where}.cleanup is "${cleanup}". Use on_pass, always or never.`);
  return { cleanup, contract: text(raw.contract).slice(0, 4000) };
}
