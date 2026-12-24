import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import type { RunEvent } from "../src/platform/run/events.js";
import { buildRunHistory, filesFromEvents, MemoryHistoryStore, saveRunHistory } from "../src/platform/history/index.js";
import { mongoDatabaseName } from "../src/platform/history/mongodb.js";
import { deps, fakeAgent, fakeTracker, story, workspaceConfig } from "./helpers.js";

test("a history record keeps the account, profile, ticket, context, and changed files", () => {
  const events: RunEvent[] = [
    {
      seq: 1,
      at: "2026-10-20T00:00:00.000Z",
      type: "tool_start",
      id: "1",
      tool: "Edit",
      kind: "edit",
      title: "Editing price.ts",
      target: "core-api/src/price.ts",
    },
    {
      seq: 2,
      at: "2026-10-20T00:00:01.000Z",
      type: "report",
      summary: "Customers can export invoices",
      filesChanged: ["core-api/src/export.ts"],
      testsExecuted: ["npm test"],
      testsAdded: ["export.test.ts"],
      testResults: "12 passed",
      risks: [],
      integrationResults: [],
    },
  ];
  const record = buildRunHistory({
    state: {
      storyKey: "draft-export",
      applicationId: "acme",
      completedPhases: ["development"],
      mode: "code-only",
      branch: "draft-export",
      base: "master",
      subtasks: {},
      pullRequests: [],
      brief: { notes: "Reuse the export service", attachments: [], files: [{ repository: "core-api", path: "src/export.ts" }] },
      updatedAt: "2026-10-20T00:00:00.000Z",
    },
    stories: [
      {
        ...story("ACME-10", { summary: "Export invoices", description: "Customers download a CSV." }),
        local: true,
        storyId: "draft-export",
        requirement: "Customers can export invoices",
        acceptanceCriteria: ["A CSV downloads", "The file includes the invoice id"],
      },
    ],
    context: [story("ACME-1", { summary: "Invoice list", description: "The list page already exists." })],
    app: { id: "acme", name: "Acme" },
    account: { id: "official", email: "dev@example.com", engine: "cursor", profile: "API key" },
    execution: "local",
    attempt: 1,
    status: "completed",
    events,
    now: "2026-10-20T00:01:00.000Z",
  });

  assert.equal(record.account.id, "official");
  assert.equal(record.account.email, "dev@example.com");
  assert.equal(record.account.profile, "API key");
  assert.equal(record.startedAt, "2026-10-20T00:01:00.000Z");
  assert.equal(record.finishedAt, "2026-10-20T00:01:00.000Z");
  assert.equal(record.stories[0].requirement, "Customers can export invoices");
  assert.deepEqual(record.stories[0].acceptanceCriteria, ["A CSV downloads", "The file includes the invoice id"]);
  assert.equal(record.context[0].key, "ACME-1");
  assert.equal(record.brief?.notes, "Reuse the export service");
  assert.deepEqual(filesFromEvents(events), ["core-api/src/price.ts", "core-api/src/export.ts"]);
  assert.deepEqual(record.filesChanged, ["core-api/src/price.ts", "core-api/src/export.ts"]);
});

test("updating an attempt keeps the original start time", async () => {
  const store = new MemoryHistoryStore();
  const base = buildRunHistory({
    state: { storyKey: "ACME-10", applicationId: "acme", completedPhases: [], subtasks: {}, pullRequests: [], updatedAt: "" },
    stories: [story("ACME-10")],
    context: [],
    app: { id: "acme", name: "Acme" },
    account: { id: "personal", email: "me@example.com", engine: "claude", profile: "Claude subscription" },
    execution: "local",
    attempt: 2,
    status: "running",
    events: [],
    now: "2026-10-20T01:00:00.000Z",
  });
  await saveRunHistory(store, base);
  const finished = await saveRunHistory(store, { ...base, status: "completed", finishedAt: "2026-10-20T02:00:00.000Z", updatedAt: "2026-10-20T02:00:00.000Z" });
  assert.equal(finished.startedAt, "2026-10-20T01:00:00.000Z");
  assert.equal(finished.finishedAt, "2026-10-20T02:00:00.000Z");
  assert.equal((await store.list({ runKey: "ACME-10" })).length, 1);
});

test("the mongodb database name comes from the url, then the configured name", () => {
  assert.equal(mongoDatabaseName("mongodb://localhost:27017/runs", "engineering_agent"), "runs");
  assert.equal(mongoDatabaseName("mongodb://localhost:27017", "engineering_agent"), "engineering_agent");
});

test("a run writes its history when a store is configured", async () => {
  const { config, cleanup } = workspaceConfig();
  const store = new MemoryHistoryStore();
  const target = story("ACME-41763", { summary: "Show admin role", description: "Admins see their role on the profile." });
  const background = story("ACME-100", { summary: "Profile page", description: "The profile page exists." });
  const report = `Done.

\`\`\`json
{ "filesChanged": ["web-app/src/profile.tsx"], "implementationSummary": "The admin role is shown", "testsExecuted": ["npm test"], "testResults": "passed" }
\`\`\``;
  try {
    await runOrchestrator(parseArgs(["ACME-41763", "--context=ACME-100", "--only=code-only", "--notes=Keep the header"]), deps(config, {
      tracker: fakeTracker([target, background]),
      history: store,
      agent: fakeAgent({
        account: { id: "official", email: "dev@example.com" },
        auth: "API key",
        launch: async () => ({ agentId: "local-1", runId: "run-1" }),
        waitForRun: async () => ({ id: "run-1", status: "FINISHED", result: report }),
      }),
    }));
    const saved = await store.get("ACME-41763", 1);
    assert.ok(saved);
    assert.equal(saved.status, "completed");
    assert.equal(saved.account.id, "official");
    assert.equal(saved.account.email, "dev@example.com");
    assert.equal(saved.account.profile, "API key");
    assert.equal(saved.applicationId, "acme");
    assert.equal(saved.stories[0].description, "Admins see their role on the profile.");
    assert.equal(saved.context[0].key, "ACME-100");
    assert.equal(saved.brief?.notes, "Keep the header");
    assert.deepEqual(saved.filesChanged, ["web-app/src/profile.tsx"]);
    assert.equal(saved.implementationSummary, "The admin role is shown");
    assert.ok(saved.startedAt);
    assert.ok(saved.finishedAt);
  } finally {
    cleanup();
  }
});
