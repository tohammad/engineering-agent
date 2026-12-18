import assert from "node:assert/strict";
import test from "node:test";
import { defaultTexts, issueText, planComments, postComments, postedItems, selectionFrom } from "../src/features/pr-report/post.js";
import { PrReport, PrReviewRecord, ratePullRequest } from "../src/features/pr-report/report.js";
import { memoryReviewStore } from "../src/features/pr-report/store.js";
import { createBitbucket } from "../src/connectors/scm/bitbucket.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";

const scores = { correctness: 4, tests: 3, security: 4, performance: 4, scalability: 4, maintainability: 4, clarity: 4, risk: 4 };
const report: PrReport = {
  summary: "Adds the admin role to the profile.",
  functionality: [],
  impact: { areas: [], breakingChanges: [], migrationsOrConfig: [] },
  issues: [
    { severity: "major", category: "correctness", file: "src/a.ts", line: 12, title: "Empty role crashes", detail: "A user with no role makes this throw.", suggestion: "Default to viewer." },
    { severity: "minor", category: "style", file: "src/b.ts", title: "Name is unclear", detail: "x is not a name." },
    { severity: "nit", category: "style", title: "Trailing space", detail: "" },
    { severity: "blocker", category: "security", file: "src/c.ts", line: 3, title: "Secret in code", detail: "A key is hard-coded." },
  ],
  tests: { assessment: "", gaps: [] },
  risks: [],
  questions: ["Why a new field?", "Is the migration safe?"],
  scores,
  scoreNotes: {},
  verdict: "approve_with_comments",
  reviewFocus: [],
};
const record = (): PrReviewRecord => ({ id: "r1", status: "done", stage: "Done", createdAt: "", input: "", pr: { title: "", author: "Sam", mention: "@{sam-id}", state: "open", source: "", destination: "", files: 0, additions: 0, deletions: 0, comments: 0, omitted: [] }, target: { provider: "bitbucket", providerLabel: "Bitbucket", namespace: "ws", repository: "api", id: "42", url: "https://bitbucket.org/ws/api/pull-requests/42" }, report, rating: ratePullRequest(report) }) as PrReviewRecord;

test("only what is chosen is planned, and one comment can hold it all", () => {
  const [comment, ...rest] = planComments(record(), { issues: [0, 3], questions: [1], mode: "single" });
  assert.equal(rest.length, 0);
  assert.deepEqual(comment.items, ["issue:0", "issue:3", "question:1"]);
  assert.match(comment.markdown, /### Findings \(2\)/);
  assert.match(comment.markdown, /^@\{sam-id\}\n\n/, "the author is tagged");
  assert.match(comment.markdown, /\*\*src\/a\.ts:12\*\*\nA user with no role makes this throw\.\n\nDefault to viewer\./);
  assert.match(comment.markdown, /\*\*src\/c\.ts:3\*\*\nA key is hard-coded\./);
  assert.match(comment.markdown, /### Questions\n\n- Is the migration safe\?/);
  assert.doesNotMatch(comment.markdown, /Name is unclear|Trailing space|Why a new field/, "what was not chosen is not posted");
  assert.doesNotMatch(comment.markdown, /Rating:/, "no rating unless asked for");
  assert.doesNotMatch(comment.markdown, /Engineering Agent|major|blocker/, "it reads as the reviewer's own comment");
});

test("a rating and summary go first, with the reviewer's own words, only when asked", () => {
  const [comment] = planComments(record(), { issues: [0], summary: true, note: "Please look at the first one.", mode: "single" });
  assert.match(comment.markdown, /^@\{sam-id\}\n\nPlease look at the first one\.\n\*\*Rating: \d+\/100/);
  assert.match(comment.markdown, /Adds the admin role to the profile\./);
  assert.deepEqual(comment.items, ["summary", "issue:0"]);
});

test("by default each finding is its own comment to the author, on its line when it has one, and the questions together", () => {
  const comments = planComments(record(), { issues: [0, 1, 2], questions: [0, 1] });
  assert.equal(comments.length, 4);
  assert.deepEqual(comments[0].anchor, { path: "src/a.ts", line: 12 });
  assert.equal(comments[0].markdown, "@{sam-id} A user with no role makes this throw.\n\nDefault to viewer.");
  assert.equal(comments[1].anchor, undefined, "a file with no line cannot be anchored");
  assert.match(comments[1].markdown, /^\*\*src\/b\.ts\*\*\n\n@\{sam-id\} x is not a name\./, "its place is in the words");
  assert.equal(comments[2].anchor, undefined);
  assert.equal(comments[2].markdown, "@{sam-id} Trailing space", "a finding without detail falls back to its title");
  assert.deepEqual(comments[3].items, ["question:0", "question:1"]);
});

test("a finding can be reworded before it is posted, and an empty edit keeps the original", () => {
  const [comment, second] = planComments(record(), { issues: [0, 1], edits: { "issue:0": "Please handle the no-role case.", "issue:1": "   " } });
  assert.equal(comment.markdown, "@{sam-id} Please handle the no-role case.");
  assert.match(second.markdown, /x is not a name/, "a blank edit keeps the default");
  const long = planComments(record(), { issues: [0], edits: { "issue:0": "x".repeat(9000) } })[0].markdown;
  assert.ok(long.length < 4500, "an edit is capped");
  assert.equal(defaultTexts(record())["issue:0"], issueText(report.issues[0]));
  assert.equal(defaultTexts(record())["question:1"], "Is the migration safe?");
});

test("a choice that makes no sense is an error, not a comment", () => {
  assert.throws(() => planComments(record(), {}), /Choose at least one/);
  assert.throws(() => planComments(record(), { issues: [9] }), /no issue number 10/);
  assert.throws(() => planComments(record(), { questions: [-1] }), /no question number 0/);
  assert.throws(() => planComments({ ...record(), report: undefined }, { issues: [0] }), /no report/);
  assert.doesNotThrow(() => planComments(record(), { note: "Looks good overall." }));
});

function fakeHost(behaviour: (markdown: string, anchor?: { path: string; line: number }) => { inline: boolean } | void, calls: Array<{ markdown: string; anchor?: { path: string; line: number } }> = []): ScmProvider {
  return { id: "bitbucket", label: "Bitbucket", commentOnPullRequest: async (_url: string, markdown: string, anchor?: { path: string; line: number }) => {
    calls.push({ markdown, anchor });
    return behaviour(markdown, anchor);
  } } as unknown as ScmProvider;
}

test("posting sends only the chosen comments, records who did it, and the same finding is not posted twice by accident", async () => {
  const store = memoryReviewStore();
  const rec = record();
  store.save(rec);
  const calls: Array<{ markdown: string; anchor?: { path: string; line: number } }> = [];
  const scm = fakeHost((_m, anchor) => ({ inline: Boolean(anchor) }), calls);
  const first = await postComments({ scm, store, by: "hammad@example.com" }, rec, { issues: [0, 3], mode: "separate" });
  assert.equal(first.ok, true);
  assert.equal(first.comments, 2);
  assert.equal(first.inline, 2);
  assert.match(first.message, /Posted 2 comments.*2 on a line of the diff/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map((call) => call.anchor), [{ path: "src/a.ts", line: 12 }, { path: "src/c.ts", line: 3 }]);
  assert.deepEqual(postedItems(rec).sort(), ["issue:0", "issue:3"]);
  assert.equal(store.get("r1")!.posts![0].by, "hammad@example.com", "saved with who posted");
  // The same finding again is refused, the others are not.
  await assert.rejects(postComments({ scm, store, by: "x" }, rec, { issues: [0, 1] }), /Already posted: issue 1/);
  assert.equal(calls.length, 2, "nothing more was sent");
  const second = await postComments({ scm, store, by: "x" }, rec, { issues: [1] });
  assert.equal(second.ok, true);
  assert.deepEqual(postedItems(rec).sort(), ["issue:0", "issue:1", "issue:3"]);
  // Unless it is asked for on purpose.
  await postComments({ scm, store, by: "x" }, rec, { issues: [0], repost: true });
  assert.equal(calls.length, 4);
});

test("a comment the host refuses does not stop the others, and only what went through counts as posted", async () => {
  const store = memoryReviewStore();
  const rec = record();
  store.save(rec);
  const scm = fakeHost((markdown) => {
    if (/x is not a name/.test(markdown)) throw new Error("Bitbucket did not accept the comment (500).");
    return { inline: false };
  });
  const post = await postComments({ scm, store, by: "x" }, rec, { issues: [0, 1, 3], mode: "separate" });
  assert.equal(post.comments, 2);
  assert.equal(post.failed, 1);
  assert.equal(post.ok, true, "something went through");
  assert.match(post.message, /2 of 3 posted\. Bitbucket did not accept/);
  assert.deepEqual(postedItems(rec).sort(), ["issue:0", "issue:3"], "the refused one can be tried again");
  const nothing = await postComments({ scm: fakeHost(() => { throw new Error("down"); }), store, by: "x" }, rec, { issues: [1] });
  assert.equal(nothing.ok, false);
  assert.deepEqual(postedItems(rec).sort(), ["issue:0", "issue:3"]);
  await assert.rejects(postComments({ scm: { label: "Host" } as ScmProvider, store, by: "x" }, rec, { issues: [1] }), /Commenting is not supported for Host/);
});

test("a selection in a request is checked for shape", () => {
  assert.deepEqual(selectionFrom({ issues: [0, 2], questions: [1], summary: true, note: "hi", mode: "separate", edits: { "issue:0": "t" }, repost: true }), { issues: [0, 2], questions: [1], summary: true, note: "hi", mode: "separate", edits: { "issue:0": "t" }, repost: true });
  assert.equal(selectionFrom({}).mode, "separate");
  assert.throws(() => selectionFrom({ issues: "all" }), /list of positions/);
  assert.throws(() => selectionFrom({ issues: [1.5] }), /list of positions/);
  assert.throws(() => selectionFrom({ mode: "all" }), /single.*separate/);
  assert.throws(() => selectionFrom({ edits: { summary: "x" } }), /not something that can be edited/);
  assert.throws(() => selectionFrom({ edits: ["x"] }), /must be an object/);
});

function stubFetch(answer: (url: string, init: RequestInit) => Response) {
  const original = globalThis.fetch;
  const seen: Array<{ url: string; body: any }> = [];
  globalThis.fetch = (async (input: string, init: RequestInit = {}) => {
    seen.push({ url: String(input), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return answer(String(input), init);
  }) as typeof fetch;
  return { seen, restore: () => void (globalThis.fetch = original) };
}

test("Bitbucket puts a comment on a line of the diff, and falls back to a general comment that names the place when it will not", async () => {
  const scm = createBitbucket({ provider: "bitbucket", namespace: "ws" }, { BITBUCKET_EMAIL: "a@b.c", BITBUCKET_API_TOKEN: "t" });
  const url = "https://bitbucket.org/ws/api/pull-requests/42";
  const accepted = stubFetch(() => new Response("{}", { status: 201 }));
  try {
    assert.deepEqual(await scm.commentOnPullRequest!(url, "Handle the empty role.", { path: "src/a.ts", line: 12 }), { inline: true });
    assert.deepEqual(accepted.seen[0].body, { content: { raw: "Handle the empty role." }, inline: { path: "src/a.ts", to: 12 } });
    assert.match(accepted.seen[0].url, /\/pullrequests\/42\/comments$/);
    assert.deepEqual(await scm.commentOnPullRequest!(url, "A general note."), { inline: false });
    assert.deepEqual(accepted.seen[1].body, { content: { raw: "A general note." } }, "no anchor, no inline");
  } finally {
    accepted.restore();
  }
  // The line is not in the diff: Bitbucket answers 400, and the comment is posted without a line, naming it.
  const refusing = stubFetch((_url, init) => (JSON.parse(String(init.body)).inline ? new Response("{}", { status: 400 }) : new Response("{}", { status: 201 })));
  try {
    assert.deepEqual(await scm.commentOnPullRequest!(url, "Handle the empty role.", { path: "src/a.ts", line: 99 }), { inline: false });
    assert.equal(refusing.seen.length, 2);
    assert.equal(refusing.seen[1].body.inline, undefined);
    assert.match(refusing.seen[1].body.content.raw, /^\*\*src\/a\.ts:99\*\*\n\nHandle the empty role\./);
  } finally {
    refusing.restore();
  }
  // Any other refusal is a failure, not something to retry around.
  const broken = stubFetch(() => new Response("{}", { status: 500 }));
  try {
    await assert.rejects(scm.commentOnPullRequest!(url, "x", { path: "a.ts", line: 1 }), /did not accept the comment.*500/);
    assert.equal(broken.seen.length, 1);
  } finally {
    broken.restore();
  }
});
