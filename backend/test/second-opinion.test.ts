import assert from "node:assert/strict";
import test from "node:test";
import { startPrReview } from "../src/features/pr-report/review.js";
import { parsePullRequestReference } from "../src/features/pr-report/reference.js";
import { PrIssue, PrReport, reportMarkdown } from "../src/features/pr-report/report.js";
import { agreementSummary, compareReports, mergeOpinions, overlap, resolveSecondAccount, reviewerLabels, sameIssue } from "../src/features/pr-report/second.js";
import { memoryReviewStore } from "../src/features/pr-report/store.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { fakeAgent, testConfig } from "./helpers.js";

const scores = (n: number) => ({ correctness: n, tests: n, security: n, performance: n, scalability: n, maintainability: n, clarity: n, risk: n });
const issue = (over: Partial<PrIssue> = {}): PrIssue => ({ severity: "major", category: "correctness", file: "src/a.ts", line: 12, title: "Empty role crashes", detail: "A user with no role makes this throw an error.", ...over });
const report = (issues: PrIssue[], over: Partial<PrReport> = {}): PrReport => ({ summary: "S", functionality: [], impact: { areas: [], breakingChanges: [], migrationsOrConfig: [] }, issues, tests: { assessment: "", gaps: [] }, risks: [], questions: [], scores: scores(4), scoreNotes: {}, verdict: "approve_with_comments", reviewFocus: [], ...over });

test("two findings are the same problem when they are on the same lines, or say the same thing", () => {
  assert.ok(sameIssue(issue(), issue({ line: 14, title: "Throws for users without a role", detail: "Nothing handles it." })) > 0, "five lines apart on the same file");
  assert.ok(sameIssue(issue(), issue({ line: 90, title: "Empty role crashes the page", detail: "A user with no role makes this throw an error." })) > 0, "far apart but described alike");
  assert.equal(sameIssue(issue(), issue({ line: 90, title: "Unused import", detail: "Remove it." })), 0, "far apart and different");
  assert.equal(sameIssue(issue(), issue({ file: "src/b.ts" })), 0, "another file");
  const noFile = (title: string, detail: string, category = "tests") => issue({ file: undefined, line: undefined, title, detail, category });
  assert.ok(sameIssue(noFile("No test for the empty role", "Nothing covers the empty role case."), noFile("Empty role has no test", "The empty role case is not covered by a test.")) > 0);
  assert.equal(sameIssue(noFile("No test for the empty role", "x"), noFile("No test for the empty role", "x", "security")), 0, "another area");
  assert.equal(overlap("", "anything"), 0);
  assert.equal(overlap("the and for", "with that"), 0, "only stop words");
});

test("what the two reviewers found is split into both, only the first, and only the second, each matched once", () => {
  const first = report([issue(), issue({ file: "src/c.ts", line: 3, title: "Hard-coded key", detail: "A secret key is in the source.", category: "security", severity: "blocker" }), issue({ file: "src/d.ts", line: 1, title: "Slow loop", detail: "Loads every row.", category: "performance" })]);
  const second = report([issue({ line: 13, severity: "minor", title: "Role missing crashes", detail: "Throws when the role is missing." }), issue({ file: "src/e.ts", line: 8, title: "No pagination", detail: "The list has no paging.", category: "scalability" })], { verdict: "request_changes", scores: { ...scores(4), correctness: 2 } });
  const result = compareReports(first, second);
  assert.deepEqual(result.agreed.map((pair) => [pair.first, pair.second]), [[0, 0]]);
  assert.deepEqual(result.onlyFirst, [1, 2]);
  assert.deepEqual(result.onlySecond, [1]);
  assert.deepEqual(result.severityGaps, [], "major against minor is one step");
  assert.deepEqual(result.verdicts, { first: "approve_with_comments", second: "request_changes", same: false, stricter: "request_changes" });
  assert.deepEqual(result.scoreGaps, { correctness: -2 });
  // One finding of the first is not matched with two of the second.
  const twice = compareReports(report([issue()]), report([issue({ line: 12 }), issue({ line: 13 })]));
  assert.equal(twice.agreed.length, 1);
  assert.deepEqual(twice.onlySecond, [1]);
  assert.equal(compareReports(report([issue({ severity: "blocker" })]), report([issue({ severity: "minor" })])).severityGaps.length, 1, "blocker against minor is a real disagreement");
});

test("the findings are listed together, the first reviewer's with who agreed, then what only the second found", () => {
  const first = report([issue(), issue({ file: "src/c.ts", line: 3, title: "Hard-coded key", detail: "A secret key.", severity: "blocker", category: "security" })], { questions: ["Why a new field?"] });
  const second = report([issue({ line: 13, severity: "blocker", title: "Role missing crashes", detail: "Throws when missing." }), issue({ file: "src/e.ts", line: 8, title: "No pagination", detail: "No paging." })], { questions: ["why a new field?", "Is the migration safe?"] });
  const labels = { first: "Claude", second: "Cursor" };
  const merged = mergeOpinions(first, second, labels);
  assert.deepEqual(merged.issues.map((item) => [item.title, item.by]), [["Empty role crashes", ["Claude", "Cursor"]], ["Hard-coded key", ["Claude"]], ["No pagination", ["Cursor"]]]);
  assert.equal(merged.issues[0].otherSeverity, "blocker", "who rated it higher is kept");
  assert.equal(merged.issues[0].severity, "major", "the first reviewer's own severity is not changed");
  assert.deepEqual(merged.questions, ["Why a new field?", "Is the migration safe?"], "the same question twice is one");
  assert.equal(agreementSummary(merged.comparison, labels), "1 found by both, 1 only by Claude, 1 only by Cursor. Claude would approve with comments; Cursor would approve with comments.".replace("Claude would approve with comments; Cursor would approve with comments.", "Both would approve with comments."));
  assert.match(agreementSummary(compareReports(report([]), report([], { verdict: "request_changes" })), labels), /0 found by both\. Claude would approve with comments; Cursor would request changes\./);
});

test("a second opinion is a different agent: off, auto, or a named account, and a mistake is an error", () => {
  const accounts = [{ id: "claude", engine: "claude" }, { id: "official", engine: "cursor" }, { id: "personal", engine: "cursor" }];
  const claude = accounts[0];
  assert.deepEqual(resolveSecondAccount(accounts, claude, undefined, "off"), { account: null });
  assert.deepEqual(resolveSecondAccount(accounts, claude, "off", "auto"), { account: null }, "the request beats the application's setting");
  assert.equal(resolveSecondAccount(accounts, claude, "auto", "off").account?.id, "official", "the first account on a different engine");
  assert.equal(resolveSecondAccount(accounts, claude, undefined, "auto").account?.id, "official", "the application's setting when the request says nothing");
  assert.equal(resolveSecondAccount(accounts, accounts[1], "auto", "off").account?.id, "claude", "a Cursor review gets Claude");
  assert.equal(resolveSecondAccount(accounts, claude, "personal", "off").account?.id, "personal");
  assert.match(resolveSecondAccount(accounts, accounts[1], "personal", "off").note!, /same engine/);
  const none = resolveSecondAccount([claude], claude, "auto", "off");
  assert.equal(none.account, null);
  assert.match(none.note!, /No account on a different engine/);
  assert.throws(() => resolveSecondAccount(accounts, claude, "ghost", "off"), /no account "ghost"[\s\S]*claude, official, personal/);
  assert.throws(() => resolveSecondAccount(accounts, claude, "claude", "off"), /already the first reviewer/);
  assert.deepEqual(reviewerLabels({ id: "claude", engine: "claude" }, { id: "official", engine: "cursor" }), { first: "Claude", second: "Cursor" });
  assert.deepEqual(reviewerLabels({ id: "official", engine: "cursor" }, { id: "personal", engine: "cursor" }), { first: "official", second: "personal" }, "two of the same engine are told apart by account");
});

// A review run with two fake agents on different engines.
const config = testConfig();
const apps = config.applications;
const host = (): ScmProvider => ({
  id: "bitbucket", label: "Bitbucket", location: "ws", requestNoun: "pull request", credentialHint: "", canOpenPullRequests: () => true, newPullRequestUrl: () => "", openPullRequest: async () => ({ url: "", existing: false }),
  pullRequestDetails: async () => ({ id: "42", title: "Show admin role", description: "D", author: "Ada", state: "open", source: "K-1", destination: "master", url: "https://bitbucket.org/acme-team/core-api/pull-requests/42", files: [{ path: "src/a.ts", status: "modified", additions: 3, deletions: 1 }], diff: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n", comments: [] }),
} as ScmProvider);
const asReply = (r: PrReport) => `\`\`\`json\n${JSON.stringify(r)}\n\`\`\``;
const agentReplying = (engine: "claude" | "cursor", id: string, reply: () => string, prompts: string[] = []) => fakeAgent({ engine, account: { id, email: "" }, launch: async (_app, prompt) => { prompts.push(prompt); return { agentId: id, runId: "r" }; }, waitForRun: async () => ({ id: "r", status: "FINISHED", result: reply() }) });
const target = () => parsePullRequestReference("core-api#42", apps);

test("a review can ask a second agent in parallel, with the same prompt, and shows what both found", async () => {
  const claudePrompts: string[] = [];
  const cursorPrompts: string[] = [];
  const claude = agentReplying("claude", "claude", () => asReply(report([issue(), issue({ file: "src/z.ts", line: 1, title: "Only Claude", detail: "Something only Claude saw." })])), claudePrompts);
  const cursor = agentReplying("cursor", "official", () => asReply(report([issue({ line: 13, title: "Role missing crashes", detail: "Throws when missing." }), issue({ file: "src/y.ts", line: 2, title: "Only Cursor", detail: "Something only Cursor saw.", severity: "blocker" })], { verdict: "request_changes" })), cursorPrompts);
  const store = memoryReviewStore();
  const record = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, secondAgent: cursor, store, log: () => {}, scmFor: host }, target(), { input: "core-api#42" }).done;
  assert.equal(record.status, "done");
  assert.equal(claudePrompts.length, 1);
  assert.equal(cursorPrompts.length, 1);
  assert.equal(claudePrompts[0], cursorPrompts[0], "the second reviewer reads exactly what the first reads, and is not shown the first's answer");
  assert.equal(record.second?.status, "done");
  assert.equal(record.second?.by, "Cursor");
  assert.deepEqual(record.opinion?.labels, { first: "Claude", second: "Cursor" });
  assert.match(record.opinion!.summary, /1 found by both, 1 only by Claude, 1 only by Cursor\. Claude would approve with comments; Cursor would request changes\./);
  // Findings together: Claude's, then what only Cursor found, with who reported each.
  assert.deepEqual(record.report!.issues.map((item) => [item.title, item.by]), [["Empty role crashes", ["Claude", "Cursor"]], ["Only Claude", ["Claude"]], ["Only Cursor", ["Cursor"]]]);
  // The headline rating is Claude's own: Cursor's blocker does not change it. Cursor's own rating is beside it.
  assert.equal(record.rating?.score, 75, "all scores 4 is 75, and Cursor's blocker is not in it");
  assert.equal(record.rating?.cap, undefined);
  assert.equal(record.rating?.verdict, "approve_with_comments");
  assert.equal(record.rating?.secondOpinion?.by, "Cursor");
  assert.equal(record.rating?.secondOpinion?.verdict, "request_changes");
  assert.equal(record.rating?.secondOpinion?.stricter, true);
  const markdown = reportMarkdown(record);
  assert.match(markdown, /### Second opinion \(Cursor\)/);
  assert.match(markdown, /\[both reviewers\]/);
  assert.match(markdown, /\[only Cursor\]/);
  assert.match(markdown, /Cursor rated it \d+\/100 \(\w+\), Request changes, which is stricter\./);
});

test("a second opinion that fails does not fail the review, and says so", async () => {
  const claude = agentReplying("claude", "claude", () => asReply(report([issue()])));
  const broken = fakeAgent({ engine: "cursor", account: { id: "official", email: "" }, launch: async () => { throw new Error("Cursor is not signed in"); } });
  const store = memoryReviewStore();
  const record = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, secondAgent: broken, store, log: () => {}, scmFor: host }, target(), { input: "core-api#42" }).done;
  assert.equal(record.status, "done", "the first opinion stands");
  assert.equal(record.second?.status, "failed");
  assert.match(record.second!.error!, /Cursor is not signed in/);
  assert.equal(record.opinion, undefined);
  assert.equal(record.report!.issues.every((item) => item.by === undefined), true, "no second opinion, no attribution");
  assert.match(reportMarkdown(record), /The second opinion \(Cursor\) failed: Cursor is not signed in/);
  // And a second reviewer that answers with something unreadable twice is a failure of the second only.
  const garbled = agentReplying("cursor", "official", () => "no json here");
  const again = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, secondAgent: garbled, store, log: () => {}, scmFor: host }, target(), { input: "core-api#42" }).done;
  assert.equal(again.status, "done");
  assert.match(again.second!.error!, /did not return a readable report twice/);
});

test("without a second agent a review is exactly as before, and if the first reviewer fails the review fails", async () => {
  const claude = agentReplying("claude", "claude", () => asReply(report([issue()])));
  const store = memoryReviewStore();
  const plain = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, store, log: () => {}, scmFor: host }, target(), { input: "core-api#42" }).done;
  assert.equal(plain.second, undefined);
  assert.equal(plain.opinion, undefined);
  assert.equal(plain.rating?.secondOpinion, undefined);
  const down = fakeAgent({ engine: "claude", launch: async () => { throw new Error("Claude is down"); } });
  const cursor = agentReplying("cursor", "official", () => asReply(report([])));
  const failed = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: down, secondAgent: cursor, store, log: () => {}, scmFor: host }, target(), { input: "core-api#42" }).done;
  assert.equal(failed.status, "failed");
  assert.match(failed.error!, /Claude is down/);
});

// --- On demand: after the review, only when asked ---

import { diffHash, startSecondOpinion } from "../src/features/pr-report/review.js";
import { postedItems } from "../src/features/pr-report/post.js";

function hostWith(diff: () => string): ScmProvider {
  const base = host();
  return { ...base, pullRequestDetails: async (repo: string, id: string) => ({ ...(await base.pullRequestDetails!(repo, id)), diff: diff() }) } as ScmProvider;
}

test("a second opinion is asked for after a review, reads the same code, and leaves the first review's rating and finding positions alone", async () => {
  let diff = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const scmFor = () => hostWith(() => diff);
  const claudePrompts: string[] = [];
  const cursorPrompts: string[] = [];
  const claude = agentReplying("claude", "claude", () => asReply(report([issue(), issue({ file: "src/z.ts", line: 1, title: "Only Claude", detail: "Something only Claude saw." })], { questions: ["Why a new field?"] })), claudePrompts);
  const store = memoryReviewStore();
  const first = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, store, log: () => {}, scmFor }, target(), { input: "core-api#42", account: "claude" }).done;
  assert.equal(first.second, undefined, "no second opinion unless asked");
  assert.equal(cursorPrompts.length, 0);
  assert.equal(first.diffHash, diffHash(diff), "what was reviewed is fingerprinted");
  const ratingBefore = JSON.stringify({ ...first.rating, secondOpinion: undefined });
  // Something was already chosen and posted by position.
  first.posts = [{ at: "", by: "t", items: ["issue:1"], comments: 1, inline: 0, failed: 0, ok: true, message: "" }];
  const titleOfPosted = first.report!.issues[1].title;

  const cursor = agentReplying("cursor", "official", () => asReply(report([issue({ line: 13, title: "Role missing crashes", detail: "Throws when missing." }), issue({ file: "src/y.ts", line: 2, title: "Only Cursor", detail: "Something only Cursor saw.", severity: "blocker" })], { verdict: "request_changes", questions: ["why a new field?", "Is the migration safe?"] })), cursorPrompts);
  const { done } = startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: cursor, store, log: () => {}, scmFor }, first);
  assert.equal((first.second as { status: string } | undefined)?.status, "running", "it is marked at once, before the agent has answered");
  const record = await done;
  assert.equal(record.second?.status, "done");
  assert.equal(record.opinion?.labels.second, "Cursor");
  assert.equal(cursorPrompts[0], claudePrompts[0], "the same prompt, with the same profile, as the first review");
  assert.equal(JSON.stringify({ ...record.rating, secondOpinion: undefined }), ratingBefore, "the headline rating is the first reviewer's and did not move");
  assert.equal(record.rating?.secondOpinion?.verdict, "request_changes");
  // The first reviewer's findings keep their places; what only Cursor found comes after them.
  assert.deepEqual(record.report!.issues.map((item) => item.title), ["Empty role crashes", "Only Claude", "Only Cursor"]);
  assert.equal(record.report!.issues[1].title, titleOfPosted);
  assert.deepEqual(postedItems(record), ["issue:1"], "issue:1 still means the finding that was posted");
  assert.deepEqual(record.report!.questions, ["Why a new field?", "Is the migration safe?"]);
  assert.equal(store.get(record.id)?.opinion?.summary, record.opinion?.summary, "saved");
  // It is only asked for once.
  assert.throws(() => startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: cursor, store, log: () => {}, scmFor }, record), /already has a second opinion/);
});

test("a second opinion is refused when the pull request has changed, and the first review is untouched", async () => {
  let diff = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const scmFor = () => hostWith(() => diff);
  const claude = agentReplying("claude", "claude", () => asReply(report([issue()])));
  const store = memoryReviewStore();
  const first = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, store, log: () => {}, scmFor }, target(), { input: "core-api#42", account: "claude" }).done;
  const before = JSON.stringify({ report: first.report, rating: first.rating });
  diff += "+another commit\n";
  const prompts: string[] = [];
  const cursor = agentReplying("cursor", "official", () => asReply(report([])), prompts);
  const record = await startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: cursor, store, log: () => {}, scmFor }, first).done;
  assert.equal(record.second?.status, "failed");
  assert.match(record.second!.error!, /has changed since this review \(new commits\)[\s\S]*Run a new review/);
  assert.equal(prompts.length, 0, "the agent was never started, so no tokens were spent");
  assert.equal(record.opinion, undefined);
  assert.equal(JSON.stringify({ report: record.report, rating: record.rating }), before);
});

test("a failed second opinion can be asked for again, a running one cannot be doubled, and only a finished review can have one", async () => {
  const diff = "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const scmFor = () => hostWith(() => diff);
  const claude = agentReplying("claude", "claude", () => asReply(report([issue()])));
  const store = memoryReviewStore();
  const first = await startPrReview({ applications: apps, workspaceRoot: "/nowhere", agent: claude, store, log: () => {}, scmFor }, target(), { input: "core-api#42", account: "claude" }).done;
  const broken = fakeAgent({ engine: "cursor", account: { id: "official", email: "" }, launch: async () => { throw new Error("Cursor is not signed in"); } });
  const failedRun = await startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: broken, store, log: () => {}, scmFor }, first).done;
  assert.equal(failedRun.second?.status, "failed");
  assert.match(failedRun.second!.error!, /Cursor is not signed in/);
  assert.equal(failedRun.status, "done", "the review itself is still done");

  // Again, and this time while it is running a second request is refused.
  let release: () => void = () => {};
  const slow = fakeAgent({ engine: "cursor", account: { id: "official", email: "" }, launch: async () => ({ agentId: "a", runId: "r" }), waitForRun: () => new Promise((resolve) => { release = () => resolve({ id: "r", status: "FINISHED", result: asReply(report([])) }); }) });
  const again = startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: slow, store, log: () => {}, scmFor }, failedRun);
  assert.equal((failedRun.second as { status: string }).status, "running");
  assert.throws(() => startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: slow, store, log: () => {}, scmFor }, failedRun), /already being made/);
  await new Promise((resolve) => setTimeout(resolve, 20));
  release();
  assert.equal((await again.done).second?.status, "done");

  const running = { ...first, status: "running" as const };
  assert.throws(() => startSecondOpinion({ applications: apps, workspaceRoot: "/nowhere", secondAgent: slow, store, log: () => {}, scmFor }, running), /Only a finished review/);
});
