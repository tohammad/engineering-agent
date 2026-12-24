import { childEnvironment } from "../../platform/config/env.js";
import type { QaExecution } from "../../types.js";
import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { cleanup, census, dataLine, executionEnvironment, newExecutionId } from "../testing/executions.js";
import { openTestDb, parseTestDatabase } from "../testing/test-database.js";

export interface Execution {
  id: string;
  /** What the suites and services are run with: the usual clean environment plus the execution id. */
  env: NodeJS.ProcessEnv;
}

/** A new execution for this run of the tests. The suites are told its id, so the data they create can be found again. */
export function beginExecution(run: RunContext, now = new Date()): Execution {
  const id = newExecutionId(run.stories[0]?.key ?? run.state.storyKey, now);
  run.log(`Test data execution ${id}.`);
  return { id, env: { ...childEnvironment(), ...executionEnvironment(id) } };
}

/**
 * Counts what the run created in the test database (found by its execution id), and removes it according to the application's
 * `testing.data.cleanup`: on_pass keeps a failed run's data so it can be looked at. It only ever touches records carrying this one
 * id, only in a database that passes the test-database checks, and it never stops the run.
 */
export async function finishExecution(run: RunContext, execution: Execution, passed: boolean, open: typeof openTestDb = openTestDb): Promise<QaExecution> {
  const { log } = run;
  const policy = run.app.policy?.testing.data;
  const unknown = (note: string): QaExecution => ({ id: execution.id, created: {}, total: 0, outcome: "not_counted", note });
  let result: QaExecution;
  try {
    if (!run.app.policy?.testing.database) result = unknown("The application's policy.yaml has no testing.database, so the test database is not known.");
    else {
      const target = parseTestDatabase(process.env.TEST_MONGODB_URL, { allowRemote: false });
      const { db, close } = await open(target);
      try {
        const found = await census(db, execution.id);
        const remove = (policy?.cleanup ?? "on_pass") === "always" || ((policy?.cleanup ?? "on_pass") === "on_pass" && passed);
        if (remove && found.total > 0) await cleanup(db, execution.id);
        result = { id: execution.id, created: found.byCollection, total: found.total, outcome: remove ? "cleaned" : "kept" };
        log(dataLine(found, remove ? "cleaned" : "kept"));
      } finally {
        await close();
      }
    }
  } catch (error) {
    result = unknown(error instanceof Error ? error.message : String(error));
    log(`Test data for ${execution.id} was not counted: ${result.note}`);
  }
  run.state.qaExecution = result;
  saveState(run.config.paths.stateDir, run.state);
  return result;
}
