import assert from "node:assert/strict";
import test from "node:test";
import { AdhocJira, readAdhocTask } from "../src/features/adhoc/jira.js";

const app: any = { id: "acme", name: "Acme", projects: ["ACME"], delivery: { adhoc: { pushBranches: ["sandbox"], deployEnvironment: "sandbox" } }, repositories: [{ name: "web" }, { name: "api" }] };

test("the task names the repository and the branch, and the rest is the request", () => {
  const wanted = readAdhocTask({ summary: "Add the AI Overview tab back", description: "Repository: web\nTarget branch: sandbox\nIt was removed in the last merge." }, app, "");
  assert.deepEqual(wanted, { repository: "web", branch: "sandbox", request: "Add the AI Overview tab back\n\nIt was removed in the last merge." });
  assert.match((readAdhocTask({ summary: "x", description: "Target branch: sandbox" }, app, "") as { problem: string }).problem, /which repository/);
  assert.match((readAdhocTask({ summary: "x", description: "Repository: web" }, app, "") as { problem: string }).problem, /which branch/);
  assert.match((readAdhocTask({ summary: "x", description: "Repository: nope\nTarget branch: sandbox" }, app, "") as { problem: string }).problem, /not a repository/);
  assert.equal((readAdhocTask({ summary: "x", description: "Target branch: sandbox" }, { repositories: [{ name: "web" }] } as any, "") as { repository: string }).repository, "web", "one repository needs no line");
  assert.equal((readAdhocTask({ summary: "x", description: "Repository: web", fields: { "target branch": "origin/sandbox" } }, app, "Target branch") as { branch: string }).branch, "sandbox", "the field wins");
});

/** A fake record store and tracker: what the agent did is set by the test, what Jira got is read back. */
function harness(options: { labelled?: string[]; approvers?: string[] } = {}) {
  const records = new Map<string, any>();
  const said: Array<[string, string]> = [];
  const removed: string[] = [];
  const calls: string[] = [];
  const comments: any[] = [];
  const tracker: any = {
    findByLabel: async () => (options.labelled ?? []).map((key) => ({ key, status: "To Do" })),
    removeLabel: async (key: string, label: string) => void removed.push(`${key}:${label}`),
    getStory: async (key: string) => ({ key, summary: "Add the tab", description: "Repository: web\nTarget branch: sandbox", commentInfo: comments }),
    addComment: async (key: string, text: string) => void said.push([key, text]),
  };
  const adhoc: any = {
    list: () => [...records.values()],
    get: (id: string) => records.get(id) ?? null,
    patch: (id: string, fields: object) => Object.assign(records.get(id), fields),
    start: async (by: string, input: any) => {
      calls.push(`start ${by} ${input.repository} ${input.branch} ${input.issueKey}`);
      const record = { id: "aaaaaaaaaaaa", applicationId: "acme", status: "running", ...input };
      records.set(record.id, record);
      return record;
    },
    approve: async (id: string, by: string) => {
      calls.push(`approve ${by}`);
      Object.assign(records.get(id), { status: "pushed", commit: "abcdef0123456789", deployment: { environment: "sandbox", state: "running", lines: [] } });
      return records.get(id);
    },
    discard: async (id: string) => {
      calls.push("discard");
      records.get(id).status = "discarded";
      return records.get(id);
    },
  };
  const jira = new AdhocJira({ adhoc, trackerFor: () => tracker, settings: { enabled: true, label: "adhoc-change", approvers: options.approvers ?? [], branchField: "" }, productName: "Engineering Agent", log: () => {} });
  return { jira, records, said, removed, calls, comments };
}

test("a labelled task is taken: the label comes off first, the change starts, and a comment says so", async () => {
  const { jira, said, removed, calls } = harness({ labelled: ["ACME-9"] });
  await jira.sweep(app);
  assert.deepEqual(removed, ["ACME-9:adhoc-change"]);
  assert.deepEqual(calls, ["start jira web sandbox ACME-9"]);
  assert.match(said[0][1], /^Engineering Agent: making this change in web on sandbox/);
});

test("a task that does not say where gets a comment and nothing starts", async () => {
  const h = harness({ labelled: ["ACME-9"] });
  h.jira["deps"].trackerFor = () => ({ findByLabel: async () => [{ key: "ACME-9" }], removeLabel: async () => {}, getStory: async () => ({ summary: "x", description: "nothing here" }), addComment: async (k: string, t: string) => void h.said.push([k, t]) }) as any;
  await h.jira.sweep(app);
  assert.deepEqual(h.calls, []);
  assert.match(h.said[0][1], /not started[\s\S]*Repository/);
});

test("a ready change is described once, then waits; approve by a listed person pushes it and the deploy is reported", async () => {
  const { jira, records, said, calls, comments } = harness({ approvers: ["Hammad"] });
  records.set("bbbbbbbbbbbb", { id: "bbbbbbbbbbbb", applicationId: "acme", issueKey: "ACME-9", repository: "web", branch: "sandbox", status: "ready", summary: "Add the tab\nRan nothing.", diffStat: " tab.txt | 1 +", readyAt: "2026-11-02T10:00:00.000Z", updatedAt: "2026-11-02T10:00:00.000Z" });
  await jira.sweep(app);
  await jira.sweep(app);
  assert.equal(said.length, 1, "said once");
  assert.match(said[0][1], /ready in web on sandbox[\s\S]*tab\.txt[\s\S]*approve[\s\S]*deploy it to sandbox/);

  comments.push({ id: "1", created: "2026-11-02T10:05:00.000Z", text: "approve", author: "Someone Else", authorId: "x1" });
  await jira.sweep(app);
  assert.deepEqual(calls, [], "not on the list: nothing done");
  assert.match(said.at(-1)![1], /not on the list/);

  comments.push({ id: "2", created: "2026-11-02T10:06:00.000Z", text: "Approve, thanks", author: "Hammad", authorId: "x2" });
  await jira.sweep(app);
  assert.deepEqual(calls, ["approve jira:Hammad"]);
  assert.match(said.at(-1)![1], /pushed to sandbox of web \(abcdef0123\)[\s\S]*Deploying sandbox to sandbox/);

  records.get("bbbbbbbbbbbb").deployment = { environment: "sandbox", state: "done", lines: ["acme-pentest #12: SUCCESS https://jenkins/12"] };
  await jira.sweep(app);
  assert.match(said.at(-1)![1], /deployed to sandbox[\s\S]*#12: SUCCESS/);
  const count = said.length;
  await jira.sweep(app);
  assert.equal(said.length, count, "each step once");
});

test("discard throws it away, and the agent's own comments and old comments are not answers", async () => {
  const { jira, records, said, calls, comments } = harness();
  records.set("cccccccccccc", { id: "cccccccccccc", applicationId: "acme", issueKey: "ACME-9", repository: "web", branch: "sandbox", status: "ready", reported: "ready", readyAt: "2026-11-02T10:00:00.000Z", updatedAt: "2026-11-02T10:00:00.000Z" });
  comments.push({ id: "1", created: "2026-11-02T09:00:00.000Z", text: "approve", author: "Old" });
  comments.push({ id: "2", created: "2026-11-02T10:01:00.000Z", text: "Engineering Agent: comment approve to push", author: "Agent" });
  await jira.sweep(app);
  assert.deepEqual(calls, []);
  comments.push({ id: "3", created: "2026-11-02T10:02:00.000Z", text: "discard", author: "Hammad" });
  await jira.sweep(app);
  assert.deepEqual(calls, ["discard"]);
  assert.match(said.at(-1)![1], /discarded/);
});

test("a failed or empty change is reported once", async () => {
  const { jira, records, said } = harness();
  records.set("dddddddddddd", { id: "dddddddddddd", applicationId: "acme", issueKey: "ACME-9", status: "failed", error: "branch moved", updatedAt: "2026-11-02T10:00:00.000Z" });
  await jira.sweep(app);
  await jira.sweep(app);
  assert.equal(said.length, 1);
  assert.match(said[0][1], /failed[\s\S]*branch moved/);
});
