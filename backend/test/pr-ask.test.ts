import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { askAboutReview } from "../src/features/pr-report/ask.js";
import { parsePullRequestReference } from "../src/features/pr-report/reference.js";
import { PrReviewRecord } from "../src/features/pr-report/report.js";
import { memoryReviewStore } from "../src/features/pr-report/store.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { fakeAgent, testConfig } from "./helpers.js";

const apps = testConfig().applications;

const host = (): ScmProvider => ({
  id: "bitbucket", label: "Bitbucket", location: "ws", requestNoun: "pull request", credentialHint: "",
  canOpenPullRequests: () => true, newPullRequestUrl: () => "", openPullRequest: async () => ({ url: "", existing: false }),
  pullRequestDetails: async () => ({ id: "42", title: "T", description: "D", author: "Ada", state: "open", source: "K-1", destination: "master", url: "https://bitbucket.org/acme-team/core-api/pull-requests/42", files: [], diff: "diff --git a/src/a.ts b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n", comments: [] }),
});

const finished = (): PrReviewRecord => ({
  id: "r1", status: "done", stage: "Done", createdAt: new Date().toISOString(), input: "core-api#42",
  target: { provider: "bitbucket", providerLabel: "Bitbucket", namespace: "acme-team", repository: "core-api", id: "42", url: "https://bitbucket.org/acme-team/core-api/pull-requests/42" },
  pr: { title: "T", author: "Ada", state: "open", source: "K-1", destination: "master", files: 1, additions: 1, deletions: 1, comments: 0, omitted: [] },
  report: { summary: "S", functionality: [], impact: { areas: [], breakingChanges: [], migrationsOrConfig: [] }, issues: [], tests: { assessment: "", gaps: [] }, risks: [], questions: [], reviewFocus: [] },
  rating: { score: 75, label: "Good", dimensions: [], verdict: "approve" },
} as unknown as PrReviewRecord);

test("a question about a finished review reaches the agent with the files, and the answer is kept on the thread", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ask-"));
  try {
    const shot = path.join(dir, "mock.png");
    fs.writeFileSync(shot, "png");
    const prompts: string[] = [];
    const readable: string[][] = [];
    const agent = fakeAgent({
      launch: async (_app, prompt, phase) => { assert.equal(phase, "pr_report"); prompts.push(prompt); return { agentId: "a", runId: "r" }; },
      waitForRun: async () => ({ id: "r", status: "FINISHED", result: "The button is blue in the code, the design says green." }),
      inWorkspace: (_root, extra) => { readable.push(extra ?? []); return agent; },
    });
    const store = memoryReviewStore();
    const record = finished();
    store.save(record);
    const deps = { applications: apps, workspaceRoot: "/nowhere", agent, store, filesDir: path.join(dir, "files"), log: () => {}, scmFor: host };
    parsePullRequestReference("core-api#42", apps);

    const asked = askAboutReview(deps, record, { question: "Does it match the design?", files: [{ name: "mock.png", type: "image/png", size: 3, path: shot }], by: "ada" });
    assert.equal(store.get("r1")?.thread?.[0].status, "running");
    assert.throws(() => askAboutReview(deps, record, { question: "again", files: [], by: "ada" }), /still being answered/);
    await asked.done;

    const message = store.get("r1")!.thread![0];
    assert.equal(message.status, "done");
    assert.match(message.answer!, /design says green/);
    assert.deepEqual(message.files, [{ name: "mock.png", type: "image/png", size: 3 }]);
    assert.match(prompts[0], /QUESTION:\nDoes it match the design\?/);
    assert.match(prompts[0], /mock\.png: .*pr-review-files|mock\.png: .*files/);
    assert.match(prompts[0], /DIFF:\ndiff --git a\/src\/a\.ts/);
    assert.equal(readable[0].length, 1, "the agent may read the folder holding the attachments");
    assert.ok(fs.existsSync(path.join(readable[0][0], "mock.png")));

    // A follow-up sees the earlier answer.
    await askAboutReview(deps, record, { question: "And the colour?", files: [], by: "ada" }).done;
    assert.match(prompts[1], /Q: Does it match the design\?\nA: The button is blue/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a failed answer is kept as a failure, and only a finished review can be asked about", async () => {
  const agent = fakeAgent({ launch: async () => ({ agentId: "a", runId: "r" }), waitForRun: async () => ({ id: "r", status: "ERROR", message: "boom" }) });
  const store = memoryReviewStore();
  const record = finished();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-ask-"));
  try {
    const deps = { applications: apps, workspaceRoot: "/nowhere", agent, store, filesDir: dir, log: () => {}, scmFor: host };
    await askAboutReview(deps, record, { question: "why?", files: [], by: "ada" }).done;
    assert.equal(record.thread![0].status, "failed");
    assert.match(record.thread![0].error!, /boom/);
    assert.throws(() => askAboutReview(deps, { ...finished(), status: "running" }, { question: "x", files: [], by: "ada" }), /finished review/);
    assert.throws(() => askAboutReview(deps, finished(), { question: "  ", files: [], by: "ada" }), /Write the question/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
