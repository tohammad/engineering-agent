import assert from "node:assert/strict";
import test from "node:test";
import { hashForView, taskFromHash, viewFromHash } from "../../ui/src/app/hash.ts";

const screens = ["home", "policies", "tasks", "review", "schedule", "logs", "form", "guide", "scenarios", "epics", "usage", "settings", "qa", "refine", "adhoc", "data", "privacy", "uiaudit", "design", "roadmap", "about", "timesheet", "deploy", "kafka", "receipts"] as const;

test("every screen has an address that opens the same screen, so Back, Forward, a reload and a pasted link all land where the person was", () => {
  for (const view of screens) assert.equal(viewFromHash(hashForView(view)), view, `${view} -> ${hashForView(view)}`);
});

test("a task has an address of its own that names it, and an odd one does not break", () => {
  assert.equal(hashForView("task", "PROJ-43437"), "#task/PROJ-43437");
  assert.equal(viewFromHash("#task/PROJ-43437"), "task");
  assert.equal(taskFromHash("#task/PROJ-43437"), "PROJ-43437");
  assert.equal(taskFromHash(hashForView("task", "A+B/C D")), "A+B/C D", "an id with odd characters survives the round trip");
  assert.equal(taskFromHash("#guide"), "");
  assert.equal(taskFromHash("#task/%E0%A4%A"), "", "a broken escape is ignored");
  assert.equal(viewFromHash("#nothing-here"), "home");
  assert.equal(viewFromHash("#roadmap/PROJ-43313"), "roadmap");
  assert.equal(viewFromHash("#kafka/local/topic/orders"), "kafka");
  assert.equal(viewFromHash("#kafkaesque"), "home");
});
