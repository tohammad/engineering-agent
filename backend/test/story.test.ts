import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import {
  loadWrittenStory,
  parseStoryDraft,
  renderStoryMarkdown,
  saveWrittenStory,
  storyJsonPath,
  storyMarkdownPath,
} from "../src/pipeline/core/story-doc.js";
import { deps, fakeAgent, fakeTracker, story, workspaceConfig } from "./helpers.js";

const requirement = "Users can export their invoices as a CSV file.";
const drafted = {
  summary: "Customers export invoices",
  description: `## User story

As a customer, I want to export invoices, so that I can reconcile them offline.

## Context

The invoice list in the customer app has no export. The API already returns the invoice rows.

## Acceptance criteria

- [ ] A customer can download a CSV of their own invoices.
- [ ] An empty list downloads a file that contains only the header row.

## Technical notes

Follow the existing list endpoint in core-api. Do not add a new service.

## Out of scope

PDF export.`,
  acceptanceCriteria: [
    "A customer can download a CSV of their own invoices.",
    "An empty list downloads a file that contains only the header row.",
  ],
};

const storyReply = `Draft.\n\n\`\`\`json\n${JSON.stringify(drafted)}\n\`\`\``;

const codeReport = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "CSV export", "testsExecuted": ["npm test"], "pullRequests": [], "pullRequestBodies": [] }
\`\`\``;

test("a story draft is saved as markdown and can be read back", () => {
  const { config, cleanup } = workspaceConfig();
  try {
    const parsed = parseStoryDraft(storyReply);
    assert.equal(parsed.summary, "Customers export invoices");
    assert.equal(parsed.acceptanceCriteria.length, 2);
    const saved = saveWrittenStory(config.paths, {
      id: "draft-export-invoices",
      applicationId: "acme",
      projectKey: "ACME",
      ...parsed,
      requirement,
      createdAt: "2026-10-20T00:00:00.000Z",
      updatedAt: "2026-10-20T00:00:00.000Z",
    });
    assert.equal(loadWrittenStory(config.paths, "draft-export-invoices").summary, saved.summary);
    assert.match(renderStoryMarkdown(saved), /Acceptance criteria/);
    assert.ok(storyJsonPath(config.paths, saved.id).endsWith("story.json"));
  } finally {
    cleanup();
  }
});

test("plan mode for a new story does not call the agent or the tracker", async () => {
  const { config, cleanup } = workspaceConfig();
  try {
    const result = await runOrchestrator(
      parseArgs(["--write-story", "--app=acme", `--requirement=${requirement}`, "--plan-only", "--publish"]),
      deps(config, {
        tracker: fakeTracker(story("ACME-1"), {
          getStory: async () => {
            throw new Error("tracker was used");
          },
          createIssue: async () => {
            throw new Error("publish was not expected");
          },
        }),
      })
    );
    assert.equal(result.state, null);
    assert.deepEqual(result.phases, ["story_writing"]);
  } finally {
    cleanup();
  }
});

test("a story is written locally and then implemented without a tracker issue", async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  const prompts: string[] = [];
  let calls = 0;
  const agent = fakeAgent({
    launch: async (_app, prompt) => {
      prompts.push(prompt);
      calls += 1;
      return { agentId: "local-1", runId: `run-${calls}` };
    },
    followUp: async (agentId, prompt) => {
      prompts.push(prompt);
      return { agentId, runId: `run-${++calls}` };
    },
    waitForRun: async (_agentId, runId) => ({ id: runId, status: "FINISHED", result: calls === 1 ? storyReply : codeReport }),
  });
  const tracker = fakeTracker(story("ACME-1"), {
    getStory: async () => {
      throw new Error("tracker was used");
    },
    createIssue: async () => {
      throw new Error("publish was not expected");
    },
    createSubtask: async () => {
      throw new Error("subtask was not expected");
    },
  });
  try {
    const wrote = await runOrchestrator(
      parseArgs(["--write-story", "--app=acme", `--requirement=${requirement}`]),
      deps(config, { tracker, agent })
    );
    assert.equal(wrote.state?.storyKey, "draft-users-can-export-their-invoices-as-a-csv-file");
    assert.equal(wrote.story.local, true);
    const file = storyMarkdownPath(config.paths, wrote.state!.storyKey);
    assert.ok(file.startsWith(workspace));
    assert.match(loadWrittenStory(config.paths, wrote.state!.storyKey).description, /CSV/);

    prompts.length = 0;
    const implemented = await runOrchestrator(
      parseArgs(["--from-story=draft-users-can-export-their-invoices-as-a-csv-file", "--only=code-only"]),
      deps(config, { tracker, agent })
    );
    assert.equal(implemented.state?.storyKey, "draft-users-can-export-their-invoices-as-a-csv-file");
    assert.equal(implemented.state?.branch, "draft-users-can-export-their-invoices-as-a-csv-file");
    assert.match(prompts[0], /Customers export invoices/);
    assert.match(prompts[0], /download a CSV/);
    assert.equal(implemented.story.local, true);
  } finally {
    cleanup();
  }
});

test("publishing creates the tracker issue and implementation uses that key", async () => {
  const { config, cleanup } = workspaceConfig();
  let calls = 0;
  let created: { project?: string; summary?: string } = {};
  const agent = fakeAgent({
    launch: async () => ({ agentId: "local-1", runId: `run-${++calls}` }),
    followUp: async (agentId) => ({ agentId, runId: `run-${++calls}` }),
    waitForRun: async (_agentId, runId) => ({ id: runId, status: "FINISHED", result: calls === 1 ? storyReply : codeReport }),
  });
  try {
    const result = await runOrchestrator(
      parseArgs(["--write-story", "--app=acme", `--requirement=${requirement}`, "--publish", "--only=code-only"]),
      deps(config, {
        agent,
        tracker: fakeTracker(story("ACME-50", { summary: "Customers export invoices", description: drafted.description }), {
          createIssue: async (projectKey, summary) => {
            created = { project: projectKey, summary };
            return { key: "ACME-50" };
          },
        }),
      })
    );
    assert.equal(created.project, "ACME");
    assert.equal(created.summary, "Customers export invoices");
    assert.equal(result.story.key, "ACME-50");
    assert.equal(result.story.local, false);
    assert.equal(loadWrittenStory(config.paths, result.state!.storyKey).publishedKey, "ACME-50");
    assert.equal(result.state?.branch, "ACME-50");
    assert.equal(result.state?.storyKey.startsWith("draft-"), true);
  } finally {
    cleanup();
  }
});
