import assert from "node:assert/strict";
import test from "node:test";
import { accountBilling } from "../src/platform/config/accounts.js";
import { costByStory } from "../src/platform/usage/by-story.js";
import type { UsageEvent } from "../src/platform/usage/types.js";

const claude = { id: "claude", email: "a@b.c", apiKeyEnv: "ANTHROPIC_API_KEY", engine: "claude" } as never;

test("an API key means separate, per-token billing; the subscription token means none; neither means it cannot run", () => {
  const api = accountBilling(claude, { ANTHROPIC_API_KEY: "sk-test", CLAUDE_CODE_OAUTH_TOKEN: "t" });
  assert.deepEqual([api.mode, api.separateBilling], ["api", true]);
  assert.match(api.note, /separate bill/);
  const subscription = accountBilling(claude, { CLAUDE_CODE_OAUTH_TOKEN: "t" });
  assert.deepEqual([subscription.mode, subscription.separateBilling], ["subscription", false]);
  assert.match(subscription.note, /no separate bill/);
  assert.equal(accountBilling(claude, {}).mode, "none");
});

test("a story's cost says whether it was billed: api, subscription, or mixed when both paid for it", () => {
  const event = (accountId: string): UsageEvent => ({ id: Math.random().toString(), at: "2026-11-04T00:00:00Z", accountId, engine: "claude", runKey: "A-1", phase: "development", models: {}, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 1 });
  const billingOf = (id: string) => (id === "paid" ? "api" : "subscription");
  assert.equal(costByStory([event("paid")], ["A-1"], billingOf)["A-1"].billing, "api");
  assert.equal(costByStory([event("sub")], ["A-1"], billingOf)["A-1"].billing, "subscription");
  assert.equal(costByStory([event("paid"), event("sub")], ["A-1"], billingOf)["A-1"].billing, "mixed");
  assert.equal(costByStory([event("paid")], ["A-1"])["A-1"].billing, "unknown");
});
