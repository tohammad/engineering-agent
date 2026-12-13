import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { cancelRequested, clearCancel, requestCancel } from "../src/pipeline/core/control.js";
import { currentRunStop, RunStop, withRunOutput } from "../src/platform/run/output.js";

test("a cancel is remembered until it is cleared, and does not touch another run", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cancel-"));
  requestCancel(dir, "A-1");
  assert.equal(cancelRequested(dir, "A-1"), true);
  assert.equal(cancelRequested(dir, "A-2"), false);
  clearCancel(dir, "A-1");
  assert.equal(cancelRequested(dir, "A-1"), false);
});

test("a stop interrupts the sessions registered for its run, and one registered late is interrupted at once", async () => {
  const stop = new RunStop();
  const seen: string[] = [];
  await withRunOutput(() => undefined, async () => {
    const own = currentRunStop();
    assert.equal(own, stop);
    const release = own!.onStop(() => seen.push("first"));
    own!.onStop(() => seen.push("second"));
    release();
    stop.trigger();
    own!.onStop(() => seen.push("late"));
  }, stop);
  assert.deepEqual(seen, ["second", "late"]);
  assert.equal(stop.stopped, true);
  assert.equal(currentRunStop(), undefined);
});
