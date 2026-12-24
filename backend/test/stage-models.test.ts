import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { claudeOptions } from "../src/connectors/engines/claude.js";
import { cleanChoices, stageRouting } from "../src/platform/engines/routing.js";

const credential = { variable: "ANTHROPIC_API_KEY", value: "x" } as never;
const options = (phase: never, effort?: never) => claudeOptions(phase, credential, "/tmp", { id: "s", resume: false }, [], effort);

test("a stage runs with its own model and effort, a console choice wins over agent.yaml, and anything else uses the installation's", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stages-"));
  stageRouting.configure({ defaults: { grooming: { model: "claude-haiku-5-5", effort: "low" }, pr_report: { model: "claude-haiku-5-5" } }, stateDir: dir });
  assert.equal(options("grooming" as never).model, "claude-haiku-5-5");
  assert.equal(options("grooming" as never).effort, "low");
  assert.notEqual(options("development" as never).model, "claude-haiku-5-5");
  stageRouting.save({ grooming: { model: "claude-sonnet-5-5" } });
  assert.equal(options("grooming" as never).model, "claude-sonnet-5-5");
  assert.equal(options("grooming" as never).effort, "low", "agent.yaml still gives the effort the console left alone");
  // The console's choice is kept for the next start.
  stageRouting.configure({ defaults: {}, stateDir: dir });
  assert.equal(options("grooming" as never).model, "claude-sonnet-5-5");
  // A run that names its own effort wins over the stage's.
  stageRouting.save({ grooming: { effort: "low" } });
  assert.equal(options("grooming" as never, "high" as never).effort, "high");
  stageRouting.save({});
  stageRouting.configure({ defaults: {} });
});

test("a choice that is not a stage, a model or an effort is dropped", () => {
  assert.deepEqual(cleanChoices({ grooming: { model: "claude-haiku-5-5; rm -rf", effort: "ludicrous" }, nonsense: { model: "claude-opus-5-5" }, pr_report: { model: "claude-opus-5-5", effort: "MEDIUM" } }), { pr_report: { model: "claude-opus-5-5", effort: "medium" } });
});
