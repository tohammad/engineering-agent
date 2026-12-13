import assert from "node:assert/strict";
import test from "node:test";
import { DataGuideJira, questionIn } from "../src/features/data-guide/jira.js";

const app: any = { id: "acme", name: "Acme", projects: ["PROJ"] };

test("a comment that starts with the phrase is a question; anything else is not", () => {
  assert.equal(questionIn("ask data: where is the risk score stored?", "ask data"), "where is the risk score stored?");
  assert.equal(questionIn("Ask Data - how many suppliers?", "ask data"), "how many suppliers?");
  assert.equal(questionIn("ask data", "ask data"), null, "no question after it");
  assert.equal(questionIn("please ask data: x", "ask data"), null);
  assert.equal(questionIn("ask database stuff", "ask data"), null);
});

function harness(options: { askers?: string[]; comments?: any[] } = {}) {
  const records = new Map<string, any>();
  const said: string[] = [];
  const asked: any[] = [];
  const comments = options.comments ?? [];
  const guide: any = {
    list: () => [...records.values()].reverse(),
    ask: async (by: string, input: any) => {
      const record = { id: `r${records.size}`, threadId: input.threadId ?? `t${records.size}`, applicationId: "acme", status: "running", queries: [], live: true, createdBy: by, question: input.question, issueKey: input.issueKey, commentId: input.commentId };
      asked.push({ by, ...input });
      records.set(record.id, record);
      return record;
    },
    refuse: (by: string, input: any, reason: string) => records.set(`x${records.size}`, { id: `x${records.size}`, status: "failed", reported: true, error: reason, ...input }),
    markReported: (id: string) => Object.assign(records.get(id), { reported: true }),
  };
  const tracker: any = {
    findByComment: async () => [{ key: "PROJ-9", status: "Done" }],
    getStory: async () => ({ commentInfo: comments }),
    addComment: async (_key: string, text: string) => void said.push(text),
  };
  const jira = new DataGuideJira({ guide, trackerFor: () => tracker, settings: { enabled: true, phrase: "ask data", askers: options.askers ?? [] }, productName: "Engineering Agent", log: () => {} });
  return { jira, records, said, asked, comments };
}

test("a question is taken once, acknowledged, and answered in a comment on the same issue", async () => {
  const { jira, records, said, asked } = harness({ comments: [{ id: "1", created: "2026-11-03T09:00:00Z", text: "ask data: what is relationships.status?", author: "Manager", authorId: "m1" }] });
  await jira.sweep(app);
  await jira.sweep(app);
  assert.equal(asked.length, 1, "the same comment is not taken twice");
  assert.deepEqual([asked[0].by, asked[0].issueKey, asked[0].commentId, asked[0].question], ["jira:Manager", "PROJ-9", "1", "what is relationships.status?"]);
  assert.match(said[0], /^Engineering Agent: looking into this data question/);
  Object.assign(records.get("r0"), { status: "done", answer: "It is the link's stage.", queries: [{ summary: "count by status", ok: true, result: { count: 3 } }] });
  await jira.sweep(app);
  assert.match(said.at(-1)!, /answer to what is relationships\.status\?[\s\S]*It is the link's stage[\s\S]*count by status: \{"count":3\}/);
  const count = said.length;
  await jira.sweep(app);
  assert.equal(said.length, count, "an answer is posted once");
});

test("a follow-up on the same issue joins the same thread", async () => {
  const { jira, records, asked, comments } = harness({ comments: [{ id: "1", created: "x", text: "ask data: first?", author: "M" }] });
  await jira.sweep(app);
  Object.assign(records.get("r0"), { status: "done", answer: "a", reported: true });
  comments.push({ id: "2", created: "y", text: "ask data: and second?", author: "M" });
  await jira.sweep(app);
  assert.equal(asked.length, 2);
  assert.equal(asked[1].threadId, "t0");
});

test("the agent's own comments, and people not on the list, are not questions", async () => {
  const { jira, asked, said } = harness({ askers: ["Manager"], comments: [{ id: "1", text: "Engineering Agent: ask data: example", author: "Bot" }, { id: "2", text: "ask data: who are you?", author: "Intruder" }, { id: "3", text: "ask data: ok?", author: "Manager" }] });
  await jira.sweep(app);
  assert.deepEqual(asked.map((item) => item.commentId), ["3"]);
  assert.ok(said.some((line) => /not on the list/.test(line)));
  const before = said.length;
  await jira.sweep(app);
  assert.equal(said.filter((line) => /not on the list/.test(line)).length, 1, "the refusal is said once");
  void before;
});

test("a failed answer is said, with how to retry", async () => {
  const { jira, records } = harness({ comments: [{ id: "1", text: "ask data: q?", author: "M" }] });
  const said: string[] = [];
  jira["deps"].trackerFor = () => ({ findByComment: async () => [{ key: "PROJ-9" }], getStory: async () => ({ commentInfo: [{ id: "1", text: "ask data: q?", author: "M" }] }), addComment: async (_k: string, t: string) => void said.push(t) }) as any;
  await jira.sweep(app);
  Object.assign(records.get("r0"), { status: "failed", error: "agent down" });
  await jira.sweep(app);
  assert.match(said.at(-1)!, /could not be answered[\s\S]*agent down[\s\S]*retry/);
});
