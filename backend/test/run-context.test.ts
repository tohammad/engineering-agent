import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { activeElsewhere, quietMs, recordRunProcess } from "../src/platform/run/activity.js";
import { mergeNotes, parseNotesMode } from "../src/platform/run/notes.js";

const at = new Date("2026-11-13T10:30:00Z");

test("adding context keeps the earlier notes and marks what is new", () => {
  const merged = mergeNotes("Use the existing service.", "Also keep the API stable.", "append", at);
  assert.ok(merged.startsWith("Use the existing service."));
  assert.ok(merged.includes("Added by the operator on 2026-11-13 10:30 UTC"));
  assert.ok(merged.endsWith("Also keep the API stable."));
});

test("replacing starts the notes again, and empty text changes nothing", () => {
  assert.equal(mergeNotes("old", "  new  ", "replace", at), "new");
  assert.equal(mergeNotes(undefined, "first", "append", at), "first");
  assert.equal(mergeNotes("old", "   ", "append", at), "old");
  assert.equal(mergeNotes("old", "   ", "replace", at), "old");
});

test("any mode that is not replace is append", () => {
  assert.equal(parseNotesMode("replace"), "replace");
  assert.equal(parseNotesMode("append"), "append");
  assert.equal(parseNotesMode(undefined), "append");
  assert.equal(parseNotesMode("anything"), "append");
});

function logWith(dir: string, key: string, types: string[], ageMs: number) {
  const file = path.join(dir, `${key}.events.jsonl`);
  fs.writeFileSync(file, types.map((type, seq) => JSON.stringify({ seq, type })).join("\n") + "\n");
  const when = new Date(Date.now() - ageMs);
  fs.utimesSync(file, when, when);
}

test("a run is active elsewhere only while its log is fresh and does not end with the run's own end", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "activity-"));
  try {
    logWith(dir, "K-1", ["log", "tool_start"], 10_000);
    assert.equal(activeElsewhere(dir, "K-1"), true);
    logWith(dir, "K-2", ["log", "run_end"], 10_000);
    assert.equal(activeElsewhere(dir, "K-2"), false);
    logWith(dir, "K-3", ["log", "tool_start"], quietMs + 1000);
    assert.equal(activeElsewhere(dir, "K-3"), false);
    assert.equal(activeElsewhere(dir, "K-4"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a run with a process record is active while that process lives, however quiet its log", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "activity-"));
  try {
    logWith(dir, "K-1", ["log"], quietMs * 4);
    const forget = recordRunProcess(dir, ["K-1"], process.pid);
    assert.equal(activeElsewhere(dir, "K-1"), true);
    forget();
    assert.equal(fs.existsSync(path.join(dir, "K-1.pid")), false);
    assert.equal(activeElsewhere(dir, "K-1"), false);
    // A record of a process that is gone, even with a fresh log, means the run is not going.
    logWith(dir, "K-2", ["log"], 1000);
    fs.writeFileSync(path.join(dir, "K-2.pid"), "2147483646");
    assert.equal(activeElsewhere(dir, "K-2"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a newer process's record is not removed by an older one finishing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "activity-"));
  try {
    const forget = recordRunProcess(dir, ["K-1"], 111);
    fs.writeFileSync(path.join(dir, "K-1.pid"), "222");
    forget();
    assert.equal(fs.readFileSync(path.join(dir, "K-1.pid"), "utf8"), "222");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
