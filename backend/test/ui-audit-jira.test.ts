import assert from "node:assert/strict";
import test from "node:test";
import { readUiAuditTask, UiAuditJira } from "../src/features/ui-audit/jira.js";
import { normalizeUiAudit } from "../src/platform/policy/ui-audit.js";

const policy = normalizeUiAudit({ repository: "service", ui_root: "ui", base_branches: ["feature/ui-modernization-carbon"] })!;

test("the task names the branch, the scope and the options in its description", () => {
  const full = readUiAuditTask({ description: "Audit the customer screens.\nBase branch: feature/ui-modernization-carbon\nScope: ui/src/components/customer/ApprovalRequests, ui/src/components/customer/ManageTasks\nMode: report\nAllow: markup\nRelax: functional" } as any, policy, "");
  assert.deepEqual(full, { base: "feature/ui-modernization-carbon", scope: ["ui/src/components/customer/ApprovalRequests", "ui/src/components/customer/ManageTasks"], mode: "report", markup: true, relax: ["functional"] });
  const lines = readUiAuditTask({ description: "Target branch: feature/ui-modernization-carbon\nScope:\n- ui/src/components/common/Dashboard\n- ui/src/elements\n\nMore text." } as any, policy, "");
  assert.deepEqual(lines, { base: "feature/ui-modernization-carbon", scope: ["ui/src/components/common/Dashboard", "ui/src/elements"], mode: "fix", markup: false, relax: [] });
  assert.match((readUiAuditTask({ description: "Scope: ui/src/x" } as any, policy, "") as { problem: string }).problem, /which branch/);
  assert.match((readUiAuditTask({ description: "Base branch: feature/ui-modernization-carbon" } as any, policy, "") as { problem: string }).problem, /what to audit/);
  assert.equal((readUiAuditTask({ description: "Scope: ui/src/x", fields: { "target branch": "origin/feature/ui-modernization-carbon" } } as any, policy, "Target branch") as { base: string }).base, "feature/ui-modernization-carbon");
});

function harness(comments: any[] = []) {
  const records = new Map<string, any>();
  const said: string[] = [];
  const removed: string[] = [];
  const calls: string[] = [];
  let labelled = true;
  const tracker: any = {
    // The label is on the task once: the agent takes it off, so a later look finds nothing.
    findByLabel: async () => {
      const found = labelled ? [{ key: "PROJ-7" }] : [];
      labelled = false;
      return found;
    },
    removeLabel: async (key: string, label: string) => void removed.push(`${key}:${label}`),
    getStory: async () => ({ description: "Base branch: feature/ui-modernization-carbon\nScope: ui/src/components/customer/ManageTasks", commentInfo: comments }),
    addComment: async (_key: string, text: string) => void said.push(text),
  };
  const facts = { findingsBefore: { "raw-color": 4 }, findingsAfter: { "raw-color": 1 }, files: [{ path: "ui/src/a.scss", status: "M", added: 3, removed: 3 }], reverted: [], gates: [{ id: "scope", title: "Only the files it may change", proves: "p", enabled: true, passed: true, checked: 1, violations: [] }], baseline: [], after: [], pictures: [], open: [], scripted: 3, guardrails: {}, applicationName: "Acme", repository: "service", base: "feature/ui-modernization-carbon", branch: "ui-design-audit/abc", scope: ["ui/src/components/customer/ManageTasks"], mode: "fix", filesScanned: 4, id: "a", designName: "d" };
  const audits: any = {
    list: () => [...records.values()],
    get: (id: string) => records.get(id) ?? null,
    patch: (id: string, fields: object) => Object.assign(records.get(id), fields),
    start: async (by: string, input: any) => {
      calls.push(`start ${by} ${input.base} ${input.scope.join("+")} ${input.mode} ${input.issueKey}`);
      const record = { id: "aaaaaaaaaaaa", applicationId: "acme", status: "running", branch: "ui-design-audit/aaaaaaaaaaaa", base: input.base, issueKey: input.issueKey, facts };
      records.set(record.id, record);
      return record;
    },
    approve: async (id: string, by: string) => {
      calls.push(`approve ${by}`);
      Object.assign(records.get(id), { status: "pushed", commit: "abcdef0123", pullRequest: { url: "https://git/pr/1" } });
    },
    discard: async (id: string) => {
      calls.push("discard");
      records.get(id).status = "discarded";
    },
  };
  const app: any = { id: "acme", name: "Acme", projects: ["PROJ"], policy: { uiAudit: policy } };
  const jira = new UiAuditJira({ audits, trackerFor: () => tracker, settings: { enabled: true, label: "ui-audit", approvers: ["Dana"], branchField: "" }, productName: "Engineering Agent", consoleUrl: "http://c", log: () => {} });
  return { jira, records, said, removed, calls, app };
}

test("a labelled task is taken once, the label comes off first, and the report, the approval and the push are said once each", async () => {
  const comments: any[] = [];
  const { jira, records, said, removed, calls, app } = harness(comments);
  await jira.sweep(app);
  assert.deepEqual(removed, ["PROJ-7:ui-audit"]);
  assert.deepEqual(calls, ["start jira feature/ui-modernization-carbon ui/src/components/customer/ManageTasks fix PROJ-7"]);
  assert.match(said[0], /^Engineering Agent: auditing and fixing/);
  assert.match(said[0], /no library change, no functional change, no breaking change/);

  Object.assign(records.get("aaaaaaaaaaaa"), { status: "ready", readyAt: "2026-11-03T10:00:00Z" });
  await jira.sweep(app);
  await jira.sweep(app);
  assert.equal(said.length, 2, "the report once");
  assert.match(said[1], /^:::panel success\n\*\*Engineering Agent: UI design audit\*\*/);
  assert.match(said[1], /Only the files it may change \| ✅ 1 checked/);

  comments.push({ id: "1", created: "2026-11-03T10:05:00Z", text: "approve", author: "Someone Else" });
  await jira.sweep(app);
  assert.match(said.at(-1)!, /not on the list/);
  assert.equal(calls.length, 1);
  comments.push({ id: "2", created: "2026-11-03T10:06:00Z", text: "Approve it", author: "Dana", authorId: "x" });
  await jira.sweep(app);
  assert.equal(calls.at(-1), "approve jira:Dana");
  await jira.sweep(app);
  assert.match(said.at(-1)!, /pushed ui-design-audit\/aaaaaaaaaaaa and opened one pull request into feature\/ui-modernization-carbon\.\nPull request: https:\/\/git\/pr\/1/);
  const count = said.length;
  await jira.sweep(app);
  assert.equal(said.length, count, "each step once");
});

test("a task that does not say what to audit gets a comment and nothing starts, and a discard drops it", async () => {
  const h = harness();
  h.jira["deps"].trackerFor = () => ({ findByLabel: async () => [{ key: "PROJ-8" }], removeLabel: async () => {}, getStory: async () => ({ description: "do the UI", commentInfo: [] }), addComment: async (_k: string, t: string) => void h.said.push(t) }) as any;
  await h.jira.sweep(h.app);
  assert.deepEqual(h.calls, []);
  assert.match(h.said[0], /not started[\s\S]*Base branch/);
  const d = harness([{ id: "9", created: "2026-11-03T11:00:00Z", text: "discard", author: "Dana" }]);
  await d.jira.sweep(d.app);
  Object.assign(d.records.get("aaaaaaaaaaaa"), { status: "ready", reported: "ready", readyAt: "2026-11-03T10:00:00Z" });
  await d.jira.sweep(d.app);
  assert.equal(d.calls.at(-1), "discard");
});
