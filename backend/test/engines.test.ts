import assert from "node:assert/strict";
import test from "node:test";
import { claudeEnv, claudeOptions, snapshotFromResult } from "../src/connectors/engines/claude.js";
import { connectionStalled, describeFetchFailure, runFailure } from "../src/connectors/engines/cursor-cloud.js";
import { localRunMessage } from "../src/connectors/engines/cursor-local.js";
import { agentRunners } from "../src/connectors/engines/index.js";
import { aiCredit } from "../src/platform/config/credit.js";

test("a failed Cursor connection reports the socket cause", () => {
  const cause = Object.assign(new Error("connect ECONNREFUSED ::1:443"), { code: "ECONNREFUSED" });
  assert.equal(describeFetchFailure(new TypeError("fetch failed", { cause })), "Cursor API request failed: connect ECONNREFUSED ::1:443 (ECONNREFUSED)");
});

test("a failed Cursor run names the agent page when the API returns no text", () => {
  const message = runFailure({ id: "run-eeee31a9-0081-457e-a8d7-2178efb6beb0", status: "ERROR" }, "bc-1dcfe356-e52c-4b5e-82b9-8da8528c26f2");
  assert.match(message, /ended ERROR/);
  assert.match(message, /no error text/);
  assert.match(message, /https:\/\/cursor.com\/agents\/bc-1dcfe356-e52c-4b5e-82b9-8da8528c26f2/);
  assert.equal(connectionStalled({ id: "run-1", status: "ERROR", message: "Connection stalled" }), true);
  assert.equal(connectionStalled({ id: "run-1", status: "ERROR", message: "model refused" }), false);
  assert.equal(localRunMessage(undefined, ["Tool grep failed. path denied", "Tool grep failed. path denied"]), "Tool grep failed. path denied\nTool grep failed. path denied");
  assert.equal(localRunMessage("done", [" "]), "done");
});

test("the Claude engine runs locally, read-only during impact analysis", () => {
  const claude = { id: "claude", email: "a@b.c", apiKeyEnv: "ANTHROPIC_API_KEY", engine: "claude" as const };
  const apiKey = { variable: "ANTHROPIC_API_KEY", value: "sk-test", label: "API key" };
  assert.throws(() => agentRunners(claude, apiKey, "/workspace", "cloud"), /Drop --cloud/);
  assert.equal(agentRunners(claude, apiKey, "/workspace", "auto").engine, "claude");
  assert.equal(agentRunners(claude, { variable: "CLAUDE_CODE_OAUTH_TOKEN", value: "t", label: "Claude subscription" }, "/workspace", "auto").auth, "Claude subscription");

  const analysis = claudeOptions("impact_analysis", apiKey, "/workspace", { id: "11111111-1111-1111-1111-111111111111", resume: false });
  assert.equal(analysis.cwd, "/workspace");
  assert.equal(analysis.model, process.env.CLAUDE_MODEL?.trim() || "claude-opus-5-5");
  assert.equal(analysis.permissionMode, "dontAsk");
  assert.equal(analysis.sessionId, "11111111-1111-1111-1111-111111111111");
  assert.equal(analysis.resume, undefined);
  assert.equal(analysis.allowedTools?.includes("Edit"), false);
  assert.ok(analysis.disallowedTools?.includes("Write"));
  assert.equal(analysis.env?.ANTHROPIC_API_KEY, "sk-test");

  const development = claudeOptions("development", apiKey, "/workspace", { id: "11111111-1111-1111-1111-111111111111", resume: true });
  assert.equal(development.resume, "11111111-1111-1111-1111-111111111111");
  assert.equal(development.sessionId, undefined);
  assert.ok(development.allowedTools?.includes("Edit"));
  assert.ok(development.allowedTools?.includes("Bash"));

  assert.equal(snapshotFromResult("run-1", undefined, ["spawn failed"]).status, "ERROR");
  assert.equal(snapshotFromResult("run-1", undefined, ["spawn failed"]).message, "spawn failed");
  assert.match(runFailure({ id: "run-1", status: "ERROR", message: "boom" }, "claude-abc"), /^Claude run run-1 ended ERROR\. boom$/);
});

test("the Claude agent gets exactly one credential", () => {
  const base = { PATH: "/bin", ANTHROPIC_API_KEY: "", CLAUDE_CODE_OAUTH_TOKEN: "stale" };
  const subscription = claudeEnv({ variable: "CLAUDE_CODE_OAUTH_TOKEN", value: "t", label: "Claude subscription" }, base);
  assert.equal(subscription.CLAUDE_CODE_OAUTH_TOKEN, "t");
  assert.ok(!("ANTHROPIC_API_KEY" in subscription), "an empty API key is removed, not passed through");
  assert.equal(subscription.PATH, "/bin");

  const keyed = claudeEnv({ variable: "ANTHROPIC_API_KEY", value: "sk", label: "API key" }, base);
  assert.equal(keyed.ANTHROPIC_API_KEY, "sk");
  assert.ok(!("CLAUDE_CODE_OAUTH_TOKEN" in keyed));
});

test("the Claude agent cannot see the orchestrator's service tokens, and may read the folders it is given", () => {
  const credential = { variable: "ANTHROPIC_API_KEY", value: "sk", label: "API key" };
  const env = claudeEnv(credential, { PATH: "/bin", JIRA_API_TOKEN: "j", BITBUCKET_API_TOKEN: "b", JENKINS_API_TOKEN: "n", MONGO_URL: "mongodb://x" });
  assert.deepEqual(Object.keys(env).sort(), ["ANTHROPIC_API_KEY", "MONGO_URL", "PATH"]);

  const session = { id: "s", resume: false };
  assert.equal(claudeOptions("development", credential, "/work", session).additionalDirectories, undefined);
  assert.deepEqual(claudeOptions("development", credential, "/work", session, ["/attachments"]).additionalDirectories, ["/attachments"]);
  assert.equal(claudeOptions("development", credential, "/work", session).cwd, "/work");
});

test("credit_ai: false tells Claude Code to leave its co-author and generated-with lines out", () => {
  const credential = { variable: "ANTHROPIC_API_KEY", value: "sk", label: "API key" };
  const session = { id: "s", resume: false };
  assert.equal(claudeOptions("development", credential, "/work", session).settings, undefined);
  aiCredit.configure(false);
  try {
    assert.deepEqual(claudeOptions("development", credential, "/work", session).settings, { attribution: { commit: "", pr: "", sessionUrl: false } });
  } finally {
    aiCredit.configure(true);
  }
});

test("credit_ai: false keeps the reviewers' names out of the review posted on the pull request", async () => {
  const { reviewMarkdown } = await import("../src/pipeline/delivery/review.js");
  const round = { round: 1, level: "standard" as const, reviewers: ["claude"], summary: "One gap.", blocking: 1, passed: false, at: "", findings: [{ severity: "major", title: "Missing check", repository: "shop-api", file: "orders.js", line: 4, reviewer: "claude" }] } as any;
  assert.match(reviewMarkdown(round), /Automated review, round 1 \(standard, claude\)/);
  aiCredit.configure(false);
  try {
    const text = reviewMarkdown(round);
    assert.match(text, /^\*\*Review, round 1: 1 blocking finding\*\*/);
    assert.doesNotMatch(text, /claude|Automated/i);
  } finally {
    aiCredit.configure(true);
  }
});
