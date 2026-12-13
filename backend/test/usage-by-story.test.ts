import assert from "node:assert/strict";
import test from "node:test";
import { costByStory } from "../src/platform/usage/by-story.js";
import type { UsageEvent } from "../src/platform/usage/types.js";

const event = (runKey: string, phase: string, costUsd: number, extra: Partial<UsageEvent> = {}): UsageEvent => ({ id: Math.random().toString(), at: "2026-11-04T00:00:00Z", accountId: "claude", engine: "claude", runKey, phase, models: {}, inputTokens: 100, outputTokens: 50, cacheReadTokens: 999, cacheWriteTokens: 10, costUsd, ...extra });

test("a story's cost is its own runs by stage, the dearest first; cache reads are not counted as tokens", () => {
  const result = costByStory([event("A-1", "development", 2), event("A-1", "grooming", 0.5), event("A-1", "development", 1), event("A-2", "grooming", 9), event("pr:x#1", "pr_report", 3)], ["A-1"]);
  assert.deepEqual(Object.keys(result), ["A-1"]);
  assert.equal(result["A-1"].runs, 3);
  assert.equal(result["A-1"].costUsd, 3.5);
  assert.equal(result["A-1"].tokens, 3 * 160);
  assert.deepEqual(result["A-1"].byStage.map((item) => [item.phase, item.costUsd]), [["development", 3], ["grooming", 0.5]]);
});

test("a run that covered several stories is split equally between them, and says so", () => {
  const result = costByStory([event("A-1+A-2", "development", 4)], ["A-1", "A-2", "A-3"]);
  assert.equal(result["A-1"].costUsd, 2);
  assert.equal(result["A-2"].shared, true);
  assert.equal(result["A-3"], undefined);
});

test("a call that reports no cost counts as a run and nothing else", () => {
  const result = costByStory([event("A-1", "development", 0, { unmetered: true })], ["A-1"]);
  assert.deepEqual([result["A-1"].runs, result["A-1"].unmetered, result["A-1"].costUsd], [1, 1, 0]);
});
