import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { profileArgs } from "../src/interfaces/server/console-api.js";
import { buildTestRun, testRunComment } from "../src/pipeline/testing/store.js";

test("--write-tests and --fix-attempts become part of the run's profile and come back as the same flags", () => {
  const options = parseArgs(["PROJ-1", "--write-tests", "--fix-attempts=2", "--with-suite=ui-e2e-isolated"]);
  assert.equal(options.writeTests, true);
  assert.equal(options.fixAttempts, 2);
  const flags = profileArgs({ writeTests: options.writeTests, fixAttempts: options.fixAttempts, withSuites: options.withSuites });
  assert.deepEqual(flags, ["--with-suite=ui-e2e-isolated", "--write-tests", "--fix-attempts=2"]);
  assert.equal(parseArgs(["PROJ-1"]).writeTests, undefined, "nothing changes unless asked");
  assert.equal(parseArgs(["PROJ-1", "--fix-attempts=0"]).fixAttempts, 0, "0 is a real choice");
  assert.throws(() => parseArgs(["PROJ-1", "--fix-attempts=lots"]), /0 to 9/);
});

test("the report says why each failure probably happened, and sums the causes", () => {
  const failing = (title: string, message: string) => ({ name: "ui", type: "command" as const, command: "run", cwd: "/w", status: "failed" as const, exitCode: 1, durationMs: 1, passed: 0, failed: 1, flaky: 0, skipped: 0, failures: [{ title, message }], outputTail: "", passedTitles: [], failedTitles: [title] });
  const record = buildTestRun({ storyKeys: ["A-1"], summary: "", applicationId: "a", branch: "b", base: "m", commits: {}, stage: "pre_pr" as never, attempt: 1, startedAt: "2026-10-27T10:00:00.000Z", runKey: "A-1", product: "p", suites: [failing("A-1-TC1 opens", "page.goto: net::ERR_CONNECTION_REFUSED")] });
  const text = testRunComment(record);
  assert.match(text, /Likely causes \(guessed from the error text\): 1 environment\./);
  assert.match(text, /A-1-TC1 opens — page\.goto: net::ERR_CONNECTION_REFUSED \[environment\]/);
});
