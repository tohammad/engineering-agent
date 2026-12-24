/**
 * Test data that belongs to one run. Each run of the tests gets an execution id, hands it to the suites, and the data they create
 * carries it (`qaExecutionId`), so what a run made can be counted, kept for a failure, or removed without touching anyone else's data.
 */

/** The fields every record created for a test must carry. The application's factories add them. */
export const executionMarker = "qaExecutionId";

export const stampFields = (id: string) => ({ [executionMarker]: id, isTestData: true, createdBy: "autonomous-qa-agent" });

const idPattern = /^QA-[A-Z0-9]+-\d+-[0-9a-z]{6,12}$/;

/** `QA-PROJ-123-m1abc2d`: the story, and the moment, so old ones can be found and removed. */
export function newExecutionId(storyKey: string, now = new Date()): string {
  const key = storyKey.toUpperCase().replace(/[^A-Z0-9-]/g, "").replace(/-+/g, "-");
  const id = `QA-${key}-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 4)}`;
  if (!idPattern.test(id)) throw new Error(`"${storyKey}" cannot be made into an execution id.`);
  return id;
}

export const isExecutionId = (value: string) => idPattern.test(value);

/** When an execution was made, read back from its id. */
export function executionTime(id: string): Date | undefined {
  const stamp = id.split("-").pop() ?? "";
  const time = parseInt(stamp.slice(0, -2), 36);
  return Number.isFinite(time) && time > 1.5e12 ? new Date(time) : undefined;
}

/** What the suites and services are told, so the application's own factories can stamp what they create. */
export function executionEnvironment(id: string): Record<string, string> {
  return { QA_EXECUTION_ID: id, QA_CREATED_BY: "autonomous-qa-agent", QA_IS_TEST_DATA: "true" };
}

/** What this module needs from a MongoDB database: small enough to fake in a test. */
export interface TestDb {
  collectionNames(): Promise<string[]>;
  count(collection: string, filter: Record<string, unknown>): Promise<number>;
  remove(collection: string, filter: Record<string, unknown>): Promise<number>;
  distinct(collection: string, field: string): Promise<string[]>;
}

export interface ExecutionCensus {
  id: string;
  total: number;
  byCollection: Record<string, number>;
}

/** How many records an execution made, and where. */
export async function census(db: TestDb, id: string): Promise<ExecutionCensus> {
  if (!isExecutionId(id)) throw new Error(`"${id}" is not an execution id.`);
  const byCollection: Record<string, number> = {};
  for (const name of await db.collectionNames()) {
    const count = await db.count(name, { [executionMarker]: id });
    if (count > 0) byCollection[name] = count;
  }
  return { id, total: Object.values(byCollection).reduce((sum, n) => sum + n, 0), byCollection };
}

/** Removes only the records stamped with this execution id. Refuses anything that is not an id, so it can never be an empty filter. */
export async function cleanup(db: TestDb, id: string): Promise<ExecutionCensus> {
  const found = await census(db, id);
  for (const name of Object.keys(found.byCollection)) await db.remove(name, { [executionMarker]: id });
  return found;
}

/** Every execution that left data behind, with how much. */
export async function listExecutions(db: TestDb): Promise<Array<ExecutionCensus & { at?: string }>> {
  const all = new Map<string, Record<string, number>>();
  for (const name of await db.collectionNames()) {
    for (const id of await db.distinct(name, executionMarker)) {
      if (!isExecutionId(String(id))) continue;
      const entry = all.get(String(id)) ?? {};
      entry[name] = await db.count(name, { [executionMarker]: id });
      all.set(String(id), entry);
    }
  }
  return [...all.entries()]
    .map(([id, byCollection]) => ({ id, total: Object.values(byCollection).reduce((sum, n) => sum + n, 0), byCollection, ...(executionTime(id) ? { at: executionTime(id)!.toISOString() } : {}) }))
    .sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}

/** Removes every execution older than the cutoff. An id whose time cannot be read is left alone. */
export async function purgeOlderThan(db: TestDb, cutoff: Date): Promise<ExecutionCensus[]> {
  const removed: ExecutionCensus[] = [];
  for (const execution of await listExecutions(db)) {
    if (execution.at && new Date(execution.at) < cutoff) removed.push(await cleanup(db, execution.id));
  }
  return removed;
}

/** One line for the people reading the results. */
export function dataLine(found: ExecutionCensus, outcome: "cleaned" | "kept"): string {
  const collections = Object.keys(found.byCollection).length;
  if (found.total === 0) return `Test data: none was created (execution ${found.id}).`;
  return `Test data: ${found.total} synthetic record${found.total === 1 ? "" : "s"} in ${collections} collection${collections === 1 ? "" : "s"} (execution ${found.id}), ${outcome === "cleaned" ? "removed after the run" : `kept for investigation. Remove with: npm run test-db -- cleanup ${found.id}`}.`;
}
