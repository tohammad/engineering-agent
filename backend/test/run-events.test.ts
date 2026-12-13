import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { describeTool, eventsFile, isTestCommand, parseTestSummary, readRunEvents, RunEventLog, withRunEvents, runEvents } from "../src/platform/run/events.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

test("test summaries are read from the common runners' output", () => {
  assert.deepEqual(parseTestSummary("PASS a.test.js\nTests:       1 failed, 1 skipped, 12 passed, 14 total\nTime: 2s"), { passed: 12, failed: 1, skipped: 1, total: 14, framework: "jest" });
  assert.deepEqual(parseTestSummary("\u001b[32m Tests \u001b[39m 2 failed | 40 passed (42)\n"), { passed: 40, failed: 2, skipped: 0, total: 42, framework: "vitest" });
  assert.deepEqual(parseTestSummary("# tests 66\n# pass 65\n# fail 1\n# skipped 0"), { passed: 65, failed: 1, skipped: 0, total: 66, framework: "node" });
  assert.deepEqual(parseTestSummary("===== 5 passed, 1 failed, 2 skipped in 0.42s ====="), { passed: 5, failed: 1, skipped: 2, total: 8, framework: "pytest" });
  assert.deepEqual(parseTestSummary("  12 passing (40ms)\n  1 failing"), { passed: 12, failed: 1, skipped: 0, total: 13, framework: "mocha" });
  assert.deepEqual(parseTestSummary("  2 failed\n  9 passed (3.1s)"), { passed: 9, failed: 2, skipped: 0, total: 11, framework: "playwright" });
  assert.equal(parseTestSummary("Compiled successfully."), null);
});

test("test commands are told apart from other commands", () => {
  for (const command of ["CI=true npm test -- src/common", "npx jest", "pnpm run test:e2e", "npx playwright test", "pytest -q", "node --test", "go test ./..."]) {
    assert.ok(isTestCommand(command), command);
  }
  for (const command of ["git status", "npm run build", "ls tests/", "cat jest.config.js"]) assert.ok(!isTestCommand(command), command);
});

test("Claude and Cursor tool calls become readable actions", () => {
  const root = "/work";
  assert.deepEqual(describeTool("Read", { file_path: "/work/app/src/a.ts" }, root), { kind: "read", title: "Reading a.ts", target: "app/src/a.ts" });
  assert.deepEqual(describeTool("Edit", { file_path: "/work/app/a.ts", old_string: "a\nb", new_string: "a\nb\nc" }, root), { kind: "edit", title: "Editing a.ts", target: "app/a.ts", added: 3, removed: 2 });
  assert.deepEqual(describeTool("MultiEdit", { file_path: "/work/a.ts", edits: [{ old_string: "x", new_string: "y\nz" }, { old_string: "q", new_string: "" }] }, root).added, 2);
  assert.equal(describeTool("Write", { file_path: "/work/a.test.ts", content: "1\n2\n3\n" }, root).added, 3);
  assert.deepEqual(describeTool("Bash", { command: "npm test", description: "Run tests" }, root), { kind: "test", title: "Running tests", command: "npm test" });
  assert.equal(describeTool("Bash", { command: "npx playwright test" }, root, "development").title, "Running tests (integration)");
  assert.deepEqual(describeTool("Bash", { command: "git status", description: "Show status" }, root), { kind: "command", title: "Show status", command: "git status" });
  assert.equal(describeTool("Grep", { pattern: "formatNumber" }, root).title, "Searching for formatNumber");
  assert.equal(describeTool("TodoWrite", { todos: [] }, root).kind, "plan");
  // Cursor names its tools differently.
  assert.equal(describeTool("read_file", { target_file: "a/b.ts" }, root).kind, "read");
  assert.equal(describeTool("run_terminal_cmd", { command: "yarn test" }, root).kind, "test");
  assert.equal(describeTool("edit_file", { target_file: "a/b.ts", code_edit: "x\ny" }, root).added, 2);
});

test("the event log records tools, plans, and coalesced text, and reads incrementally", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "run-events-"));
  try {
    const log = new RunEventLog(eventsFile(dir, "ACME-1"), "/work");
    await withRunEvents(log, async () => {
      log.phase = "development";
      runEvents()?.agentText("Reading the ");
      runEvents()?.agentText("utilities first.");
      runEvents()?.toolStart("t1", "TodoWrite", { todos: [{ content: "Add helper", status: "in_progress" }, { content: "Add tests", status: "pending" }] });
      runEvents()?.toolStart("t2", "Bash", { command: "CI=true npm test" });
      runEvents()?.toolEnd("t2", true, [{ type: "text", text: "Tests:       13 passed, 13 total" }]);
      runEvents()?.toolStart("t3", "Bash", { command: "npm test" });
      runEvents()?.toolEnd("t3", true, "Tests: 1 failed, 2 passed, 3 total");
      runEvents()?.toolEnd("unknown", true, "ignored");
    });

    const { events, last } = readRunEvents(dir, "ACME-1");
    assert.equal(events[0].type, "message");
    assert.equal(events[0].type === "message" && events[0].text, "Reading the utilities first.", "text chunks are joined before the next event");
    assert.equal(events[0].phase, "development");
    const plan = events.find((event) => event.type === "plan");
    assert.deepEqual(plan?.type === "plan" && plan.items.map((item) => item.status), ["in_progress", "pending"]);
    const ends = events.filter((event) => event.type === "tool_end");
    assert.equal(ends.length, 2);
    assert.deepEqual(ends[0].type === "tool_end" && ends[0].test, { passed: 13, failed: 0, skipped: 0, total: 13, framework: "jest", scope: "unit", command: "CI=true npm test" });
    assert.equal(ends[1].type === "tool_end" && ends[1].ok, false, "a run with failing tests is not ok even when the command exits 0");

    assert.deepEqual(readRunEvents(dir, "ACME-1", last).events, []);
    const reopened = new RunEventLog(eventsFile(dir, "ACME-1"), "/work");
    reopened.emit({ type: "log", text: "next", level: "info" });
    const next = readRunEvents(dir, "ACME-1", last);
    assert.equal(next.events.length, 1);
    assert.equal(next.events[0].seq, last + 1, "sequence numbers continue after a restart");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a run's timeline has its stages, subtasks, report, and gate", async () => {
  const { config, cleanup } = workspaceConfig();
  const target = story("ACME-41763", { summary: "Show admin role", subtasks: stageSubtasks() });
  const report = '```json\n{ "repositoriesChanged": ["core-api"], "filesChanged": ["core-api/src/a.ts"], "testsExecuted": ["npm test"], "implementationSummary": "Done", "pullRequests": [] }\n```';
  let run = 0;
  const agent = fakeAgent({
    launch: async () => {
      runEvents()?.toolStart("e1", "Edit", { file_path: "core-api/src/a.ts", old_string: "a", new_string: "a\nb" });
      runEvents()?.toolEnd("e1", true, "ok");
      return { agentId: "a", runId: `r${++run}` };
    },
    followUp: async (agentId) => ({ agentId, runId: `r${++run}` }),
    waitForRun: async (_agent, runId) => ({ id: runId, status: "FINISHED", result: report }),
  });
  try {
    await runOrchestrator(parseArgs(["ACME-41763", "--only=code-only"]), deps(config, { tracker: fakeTracker(target), agent }));
    const { events } = readRunEvents(config.paths.stateDir, "ACME-41763");
    const types = events.map((event) => event.type);
    assert.equal(types[0], "run_start");
    assert.ok(types.includes("phase_start"));
    const end = events.find((event) => event.type === "phase_end");
    assert.equal(end?.type === "phase_end" && end.status, "done");
    assert.equal(end?.phase, "development");
    const edit = events.find((event) => event.type === "tool_start");
    assert.equal(edit?.type === "tool_start" && edit.added, 2);
    assert.equal(edit?.phase, "development");
    const summary = events.find((event) => event.type === "report");
    assert.deepEqual(summary?.type === "report" && summary.filesChanged, ["core-api/src/a.ts"]);
    assert.equal(events.at(-1)?.type, "run_end");
    assert.ok(events.some((event) => event.type === "log" && event.text.startsWith("Finished development")));
  } finally {
    cleanup();
  }
});
