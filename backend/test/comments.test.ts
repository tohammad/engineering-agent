import assert from "node:assert/strict";
import test from "node:test";
import { createTracker } from "../src/connectors/trackers/index.js";
import { markdownToAdf } from "../src/connectors/trackers/jira/markdown.js";
import { markTables, prepareComment } from "../src/features/comments/index.js";
import { jiraSite } from "./helpers.js";

test("an ordinary markdown table becomes a real table, and code blocks stay as they are", () => {
  const table = "| Check | Result |\n|---|---|\n| Login | Pass |";
  const nodes = (markdownToAdf(prepareComment(`Before\n\n${table}\n\nAfter`)) as { content: Array<{ type: string; content: unknown[] }> }).content;
  assert.deepEqual(nodes.map((node) => node.type), ["paragraph", "table", "paragraph"]);
  assert.equal(nodes[1].content.length, 2);
  const code = `\`\`\`\n${table}\n\`\`\``;
  assert.equal(markTables(code), code);
  const marked = `:::table\n${table}\n:::`;
  assert.equal(markTables(marked), marked);
  assert.equal(markTables("| one row |"), "| one row |");
});

test("a comment that is empty, too long or has a secret is refused without repeating the secret", () => {
  assert.throws(() => prepareComment(" \n"), /empty/);
  assert.throws(() => prepareComment("a".repeat(30001)), /limit/);
  const key = `AKIA${"ABCDEFGH23456789"}`;
  assert.throws(() => prepareComment(`first line\nkey ${key}`), (error: Error) => /line 2/.test(error.message) && !error.message.includes(key));
});

test("the tracker says which account a comment will come from", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ accountId: "a-1", displayName: "Dana" }))) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: jiraSite, keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@example.com", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c" });
    assert.deepEqual(await tracker.currentUser!(), { id: "a-1", name: "Dana" });
  } finally {
    globalThis.fetch = original;
  }
});

test("a tag becomes a mention, and an ordinary link or @ stays as it was", () => {
  const inline = (line: string) => (markdownToAdf(prepareComment(line)) as { content: Array<{ content: unknown[] }> }).content[0].content;
  assert.deepEqual(inline("Hi @[Dana Lee](accountid:712020:0a1b2c3d-aaaa-bbbb-cccc-0123456789ab), please decide."), [
    { type: "text", text: "Hi " },
    { type: "mention", attrs: { id: "712020:0a1b2c3d-aaaa-bbbb-cccc-0123456789ab", text: "@Dana Lee" } },
    { type: "text", text: ", please decide." },
  ]);
  assert.deepEqual(inline("@Dana"), [{ type: "text", text: "@Dana" }]);
  assert.ok(!JSON.stringify(inline("[Dana](https://example.com)")).includes("mention"));
});
