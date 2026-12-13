import assert from "node:assert/strict";
import test from "node:test";
import { buildAdvice } from "../src/features/model-advice/index.js";
import type { UsageEvent } from "../src/platform/usage/types.js";

const model = (costUsd: number) => ({ inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, webSearches: 0 });
const event = (phase: string, name: string, costUsd: number, failed = false): UsageEvent => ({ id: `${phase}${name}${Math.random()}`, at: "2026-11-04T00:00:00Z", accountId: "claude", engine: "claude", phase, models: { [name]: model(costUsd), "claude-haiku-4-5": model(0.001) }, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd, ...(failed ? { failed } : {}) });
const none = (ids: string[]) => ids.map((id) => ({ id, model: null, effort: null }));
const stage = (advice: ReturnType<typeof buildAdvice>, id: string) => advice.stages.find((item) => item.id === id)!;

test("a stage that only reads or writes text on the strongest model is told to move, with a saving; code stays", () => {
  const events = [...Array.from({ length: 10 }, () => event("grooming", "claude-opus-5-5", 0.3)), event("development", "claude-opus-5-5", 5)];
  const advice = buildAdvice(events, none(["grooming", "development"]), "claude-opus-5-5", new Date("2026-11-10T00:00:00Z"), 10, 30);
  const grooming = stage(advice, "grooming");
  assert.equal(grooming.verdict, "switch");
  assert.match(grooming.recommend?.model ?? "", /haiku/);
  // 3.00 so far at 0.30 a day, 20 days left: 6.00 still to come, and a small model costs 20% of the strongest, so 4.80 less.
  assert.ok(Math.abs((grooming.savingUsd ?? 0) - 6 * 0.8) < 0.01, String(grooming.savingUsd));
  assert.equal(stage(advice, "development").verdict, "keep");
  assert.ok(advice.savingUsd >= (grooming.savingUsd ?? 0));
});

test("nothing is recommended for a stage already on a small enough model, or with no runs", () => {
  const events = [event("pr_report", "claude-haiku-5-5", 0.05)];
  const advice = buildAdvice(events, [{ id: "pr_report", model: "claude-haiku-5-5", effort: "low" }, ...none(["impact_analysis"])], "claude-opus-5-5");
  assert.equal(stage(advice, "pr_report").verdict, "fine");
  assert.equal(stage(advice, "impact_analysis").verdict, "no-data");
  assert.equal(stage(advice, "impact_analysis").savingUsd, undefined);
});

test("a stage that ran on two models shows the same work before and after, and warns when more runs failed", () => {
  const events = [event("grooming", "claude-opus-5-5", 0.3), event("grooming", "claude-opus-5-5", 0.3), event("grooming", "claude-haiku-5-5", 0.03), event("grooming", "claude-haiku-5-5", 0.03, true)];
  const comparison = stage(buildAdvice(events, [{ id: "grooming", model: "claude-haiku-5-5", effort: "low" }], "claude-opus-5-5"), "grooming").comparison;
  assert.ok(comparison);
  assert.ok(Math.abs(comparison.perRunChange + 0.9) < 0.01);
  assert.match(comparison.note, /check the quality/);
});

test("a model that is not known is priced as the strongest, so a text stage on it is still advised to move", () => {
  const advice = buildAdvice([event("grooming", "some-new-model", 1)], none(["grooming"]), "some-new-model");
  assert.equal(stage(advice, "grooming").verdict, "switch");
});
