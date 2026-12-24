import path from "node:path";

import type { HistorySettings } from "../../platform/config/index.js";
import type { Application } from "../../types.js";
import { mongoDatabaseName } from "../../platform/history/mongodb.js";
import { MemoryScenarioStore } from "./memory.js";
import { MongoScenarioStore } from "./mongodb.js";
import { PostgresScenarioStore } from "./postgres.js";
import { ScenarioStore, StoredScenario } from "./types.js";

export * from "./types.js";
export { MemoryScenarioStore } from "./memory.js";

/**
 * Opens the shared catalogue in the run history database (MongoDB or Postgres), so every run and every person sees
 * the same one. With no database configured it is a JSON file in the state folder, which suits one process.
 */
export async function openScenarioStore(history: HistorySettings, stateDir: string): Promise<ScenarioStore> {
  if (history.driver === "postgres") {
    let Pool: new (config: { connectionString: string }) => { query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>; end: () => Promise<void> };
    try {
      Pool = ((await import("pg")) as unknown as { Pool: typeof Pool }).Pool;
    } catch {
      throw new Error("The test data catalogue uses the run history database (postgres), but the pg package is not installed. In backend/, run npm install pg.");
    }
    const pool = new Pool({ connectionString: history.url });
    try {
      return await PostgresScenarioStore.prepare(pool);
    } catch (error) {
      await pool.end().catch(() => undefined);
      throw new Error(`Could not prepare the test data catalogue table. ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (history.driver === "off") return new MemoryScenarioStore(path.join(stateDir, "test-scenarios.json"));
  let MongoClient: new (url: string) => { connect(): Promise<unknown>; db(name?: string): { collection(name: string): never }; close(): Promise<void> };
  try {
    MongoClient = ((await import("mongodb")) as unknown as { MongoClient: typeof MongoClient }).MongoClient;
  } catch {
    throw new Error("The test data catalogue uses the run history database (mongodb), but the mongodb package is not installed. In backend/, run npm install mongodb.");
  }
  const client = new MongoClient(history.url);
  try {
    await client.connect();
    return await MongoScenarioStore.prepare(client.db(mongoDatabaseName(history.url, history.database)).collection("test_scenarios"), () => client.close());
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Could not prepare the test data catalogue collection. ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * Adds the scenarios an application lists in policy.yaml (testing.scenarios) to the catalogue. They are a starting
 * point: one already in the catalogue is left as it is, so changes made in the console are never overwritten.
 */
export async function seedScenarios(store: ScenarioStore, applications: Application[]) {
  let added = 0;
  for (const app of applications) {
    for (const item of app.policy?.testing.scenarios ?? []) {
      const result = await store.add({ applicationId: app.id, ...item, files: [], createdBy: "seed" });
      if (result.created) added += 1;
    }
  }
  return added;
}

const words = (text: string) => new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((word) => !stop.has(word)));
const stop = new Set(["the", "and", "for", "with", "that", "this", "when", "from", "are", "not", "its", "has", "have", "can", "will", "should", "tab", "shows"]);

export interface ChosenScenarios {
  /** The scenarios to describe to the agent in full. */
  chosen: StoredScenario[];
  /** The rest, by id only, so the agent knows they exist. */
  others: string[];
}

/**
 * The scenarios worth showing an agent for a story: the ones whose tags, title or id share words with the story, then
 * the ones that are available and most used, up to `cap`. A catalogue can grow without growing every prompt.
 */
export function chooseScenarios(all: StoredScenario[], storyText: string, cap = 15): ChosenScenarios {
  const wanted = words(storyText);
  const live = all.filter((item) => item.status !== "retired");
  const scored = live.map((item) => {
    const tagHits = item.tags.filter((tag) => tag.split(/[^a-z0-9]+/).some((part) => wanted.has(part))).length;
    const nameHits = [...words(`${item.title} ${item.id.replace(/-/g, " ")}`)].filter((word) => wanted.has(word)).length;
    return { item, score: tagHits * 3 + nameHits * 2 + (item.status === "available" ? 1 : 0) + Math.min(item.usageCount, 10) * 0.1 };
  });
  scored.sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id));
  const chosen = scored.slice(0, cap).map((entry) => entry.item);
  return { chosen, others: scored.slice(cap).map((entry) => entry.item.id) };
}

/** The part of a prompt that tells an agent which scenarios exist and how to name and propose them. Empty without any. */
export function scenarioPrompt(picked: ChosenScenarios, who: "designer" | "coder"): string {
  if (picked.chosen.length === 0) return "";
  const note: Record<string, string> = { available: "available", needed: "needed", proposed: "proposed, not merged yet" };
  const lines = picked.chosen.map(
    (item) => `- ${item.id} [${note[item.status] ?? item.status}] ${item.title}${item.description ? `: ${item.description}` : ""}${item.contains.length ? `\n    holds: ${item.contains.join("; ")}` : ""}${item.how ? `\n    how: ${item.how}` : ""}${item.tags.length ? `\n    tags: ${item.tags.join(", ")}` : ""}`
  );
  const more = picked.others.length ? `\nOther scenarios exist that this story is unlikely to need: ${picked.others.join(", ")}.` : "";
  const common = `TEST DATA SCENARIOS (this application's shared catalogue, owned by QA):\n${lines.join("\n")}${more}\nA scenario marked available exists and is used as it is. One marked needed is wanted and does not exist yet. One marked proposed was created by another run and is not merged: do not depend on it, but keep its id if you need the same data, so the pull requests agree.\nPrefer one scenario with a setting (a customer with Gift Wrap on or off) to a new scenario for every combination.`;
  if (who === "designer") {
    return `${common}\nFor every case set "scenario" to the id of the scenario whose data it needs. Use only ids listed above. If none fits, set it to "new:<short-kebab-name>" and describe the data in data.creates. Do not describe data a listed scenario already provides.`;
  }
  return `${common}
When a case names a scenario that is available, use its data as the "how" says. Do not rebuild it.
When a case names a scenario that is needed, proposed, or "new:<name>", create it yourself as code in the repository's own test fixtures or factories: synthetic data only, isolated or removed after the test, and no real customer data or secrets. Then list it in the completion report under "newScenarios": [{ "id": "kebab-case-name", "title": "", "description": "", "tags": [""], "contains": [""], "how": "the file and the command that create it", "files": [""] }]. QA reviews every new scenario in the pull request before it is accepted.`;
}
