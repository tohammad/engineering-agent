import assert from "node:assert/strict";
import test from "node:test";
import type { RoadmapIssue } from "../src/connectors/trackers/types.js";
import { markdownToAdf } from "../src/connectors/trackers/jira/markdown.js";
import { Roadmaps } from "../src/features/roadmap/index.js";
import { placeBlock, replaceBelowBlock } from "../src/connectors/trackers/jira/block.js";
import { buildRoadmap } from "../src/features/roadmap/model.js";
import { bar, gantt, roadmapComment, roadmapSummary, summaryMarker } from "../src/features/roadmap/report.js";

const now = new Date("2026-11-10T09:00:00Z");
const epic = { key: "E-1", summary: "AI overview", status: "BA To Do" };
const issue = (key: string, status: string, category: RoadmapIssue["statusCategory"], extra: Partial<RoadmapIssue> = {}): RoadmapIssue => ({ key, summary: `Story ${key}`, type: "Story", status, statusCategory: category, parentKey: "E-1", labels: [], created: "2026-11-01T09:00:00Z", blockedBy: [], ...extra });
const sub = (key: string, parent: string, category: RoadmapIssue["statusCategory"]): RoadmapIssue => ({ ...issue(key, category === "done" ? "Done" : "To Do", category), type: "Sub-task", parentKey: parent });

const issues: RoadmapIssue[] = [
  issue("E-2", "Done", "done", { startedAt: "2026-11-02T09:00:00Z", doneAt: "2026-11-04T09:00:00Z" }),
  issue("E-3", "AI Implementation", "indeterminate", { startedAt: "2026-11-09T09:00:00Z", blockedBy: ["E-2"] }),
  sub("E-31", "E-3", "done"),
  sub("E-32", "E-3", "new"),
  issue("E-4", "To Do", "new", { blockedBy: ["E-3"] }),
  issue("E-5", "Needs Info", "new", { created: "2026-11-05T09:00:00Z" }),
  issue("E-6", "To Do", "new", { blockedBy: ["E-4", "E-5"] }),
];

test("a roadmap puts each story in a wave behind what blocks it and counts where everything stands", () => {
  const roadmap = buildRoadmap({ epic, issues, now });
  const byKey = Object.fromEntries(roadmap.items.map((item) => [item.key, item]));
  assert.deepEqual([byKey["E-2"].wave, byKey["E-3"].wave, byKey["E-4"].wave, byKey["E-5"].wave, byKey["E-6"].wave], [0, 1, 2, 0, 3]);
  assert.deepEqual(roadmap.counts, { done: 1, active: 1, "needs-info": 1, blocked: 2, todo: 0 });
  assert.equal(byKey["E-3"].progress, 50, "half of its sub-tasks are done");
  assert.deepEqual(byKey["E-3"].subtasks, { done: 1, total: 2 });
  assert.equal(roadmap.total, 5, "sub-tasks are not stories");
  assert.equal(roadmap.waves, 4);
});

test("progress is the average of the stories, and the estimate comes from the stories that finished", () => {
  const roadmap = buildRoadmap({ epic, issues, now });
  assert.equal(roadmap.progress, Math.round((100 + 50 + 0 + 0 + 0) / 5));
  assert.equal(roadmap.daysPerStory, 2, "the one finished story took two days");
  assert.ok(roadmap.eta && roadmap.eta > now.toISOString());
  const byKey = Object.fromEntries(roadmap.items.map((item) => [item.key, item]));
  assert.ok(byKey["E-4"].start >= byKey["E-3"].end, "a blocked story starts after what blocks it");
  assert.ok(byKey["E-6"].start >= byKey["E-4"].end && byKey["E-6"].start >= byKey["E-5"].end);
  assert.equal(byKey["E-2"].start, "2026-11-02T09:00:00.000Z");
  assert.equal(byKey["E-2"].end, "2026-11-04T09:00:00.000Z");
});

test("a story waiting for an answer is flagged, and the longest chain is found", () => {
  const roadmap = buildRoadmap({ epic, issues, now });
  assert.equal(roadmap.items.find((item) => item.key === "E-5")!.rag, "red", "waiting for days");
  assert.ok(roadmap.attention.some((item) => item.key === "E-5"));
  assert.deepEqual(roadmap.criticalPath.slice(-2), ["E-4", "E-6"]);
  assert.ok(roadmap.criticalPath.includes("E-3"));
});

test("only as many stories as the limit are planned at once", () => {
  const many = ["A", "B", "C", "D"].map((name, index) => issue(`E-1${index}`, "To Do", "new", { summary: name }));
  const one = buildRoadmap({ epic, issues: many, now, concurrency: 1 });
  const starts = one.items.map((item) => item.start).sort();
  assert.equal(new Set(starts).size, 4, "one at a time: four different starts");
  const three = buildRoadmap({ epic, issues: many, now, concurrency: 3 });
  assert.equal(new Set(three.items.map((item) => item.start)).size, 2, "three at once, then the fourth");
});

test("an epic with nothing, with everything done, and with a blocker cycle does not break", () => {
  assert.equal(buildRoadmap({ epic, issues: [], now }).total, 0);
  const finished = buildRoadmap({ epic, issues: [issue("E-2", "Done", "done", { startedAt: "2026-11-02T09:00:00Z", doneAt: "2026-11-03T09:00:00Z" })], now });
  assert.equal(finished.progress, 100);
  assert.equal(finished.eta, undefined);
  const cycle = buildRoadmap({ epic, issues: [issue("E-7", "To Do", "new", { blockedBy: ["E-8"] }), issue("E-8", "To Do", "new", { blockedBy: ["E-7"] })], now });
  assert.equal(cycle.total, 2);
});

test("the Jira comment shows the progress, the waves and a timeline, and turns into a document Jira accepts", () => {
  const roadmap = buildRoadmap({ epic, issues, now });
  const text = roadmapComment(roadmap, "Engineering Agent", "http://console");
  assert.match(text, /Roadmap · kept up to date by Engineering Agent/);
  assert.match(text, /▰/);
  assert.match(text, /\*\*1 of 5 stories done\.\*\*/);
  assert.match(text, /### 🌊 Wave 2 · after wave 1/);
  assert.match(text, /### 📅 Timeline/);
  assert.match(text, /### 🚨 Needs attention/);
  assert.match(text, /\{status:red\|NEEDS INFO\}/);
  const doc: any = markdownToAdf(text);
  assert.ok(doc.content.some((node: any) => node.type === "panel"));
  assert.ok(doc.content.some((node: any) => node.type === "table"));
  assert.ok(doc.content.some((node: any) => node.type === "codeBlock"));
  assert.equal(bar(50, 10), "▰▰▰▰▰▱▱▱▱▱");
  assert.match(gantt(roadmap), /E-3 +[·░▓█]+/);
});

test("only stories are drawn unless tasks and bugs are asked for, and a story whose steps have started is in progress", () => {
  const mixed = [...issues, { ...issue("E-9", "To Do", "new"), type: "Task" }, { ...issue("E-10", "To Do", "new"), type: "Bug" }];
  assert.equal(buildRoadmap({ epic, issues: mixed, now }).total, 5);
  assert.equal(buildRoadmap({ epic, issues: mixed, now, includeAll: true }).total, 7);
  const onlyTasks = [{ ...issue("E-9", "To Do", "new"), type: "Task" }];
  assert.equal(buildRoadmap({ epic, issues: onlyTasks, now }).total, 1, "an epic with no stories shows its tasks");
  const started = [issue("E-20", "To Do", "new"), sub("E-21", "E-20", "done"), sub("E-22", "E-20", "new")];
  assert.equal(buildRoadmap({ epic, issues: started, now }).items[0].state, "active");
});

test("a status lozenge inside a table cell stays in its cell", () => {
  const doc: any = markdownToAdf(":::table\n| Story | Status |\n|---|---|\n| A | {status:red|NEEDS INFO} |\n:::");
  const row = doc.content[0].content[1];
  assert.equal(row.content.length, 2, "two cells, not three");
  assert.equal(row.content[1].content[0].content[0].type, "status");
});

test("a roadmap is made on its own for an epic with the label, in a development status, or with work started, and edited afterwards, never added twice", async () => {
  const posted: Array<{ key: string; id?: string }> = [];
  const comments = new Map<string, string>();
  const described: Array<{ key: string; marker: string; markdown: string }> = [];
  const tracker: any = {
    label: "Fake",
    getStory: async (key: string) => ({ key, summary: `Epic ${key}`, description: "", projectKey: "E", comments: [] }),
    getStatus: async () => "In Development",
    listRoadmap: async (key: string) => (key === "E-15" ? [] : [{ ...issue("S-1", "To Do", "new"), parentKey: key }]),
    findByLabel: async () => [{ key: "E-11", status: "x" }],
    findEpics: async () => [{ key: "E-12", summary: "s", status: "In Development" }, { key: "E-16", summary: "old", status: "In Development" }, { key: "E-17", summary: "old with a roadmap", status: "In Development" }, { key: "E-14", summary: "o", status: "BA To Do" }, { key: "E-15", summary: "e", status: "In Development" }],
    epicsWithActiveWork: async () => ["E-13", "E-11", "E-16"],
    createdDates: async (keys: string[]) => Object.fromEntries(keys.map((key) => [key, key === "E-12" || key === "E-13" ? new Date(Date.now() + 3_600_000).toISOString() : "2020-01-01T00:00:00.000Z"])),
    findComment: async (key: string) => comments.get(key) ?? (key === "E-17" ? "old-comment" : undefined),
    upsertDescriptionBlock: async (key: string, markdown: string, marker: string) => { described.push({ key, marker, markdown }); return true; },
    upsertRichComment: async (key: string, _markdown: string, id?: string) => { posted.push({ key, id }); const made = id ?? `c-${key}`; comments.set(key, made); return made; },
  };
  const dir = (await import("node:fs")).mkdtempSync((await import("node:path")).join((await import("node:os")).tmpdir(), "roadmap-"));
  const roadmaps = new Roadmaps({ stateDir: dir, applications: () => [{ id: "a", name: "A", enabled: true, projects: ["E"] } as any], trackerFor: () => tracker, productName: "Agent", consoleUrl: "", concurrency: () => 3, settings: { enabled: true, label: "roadmap", intervalMinutes: 30, statuses: ["in development"], auto: true, description: true }, log: () => {} });
  await roadmaps.sweep();
  assert.deepEqual(posted.map((item) => item.key).sort(), ["E-11", "E-12", "E-13", "E-17"], "labelled, new ones in a development status or with work started, and an old one that already has a roadmap; an old epic without one (E-16) is left alone, and so are the empty epic and the other status");
  assert.ok(posted.every((item) => (item.key === "E-17" ? item.id === "old-comment" : item.id === undefined)), "new ones are made; the old roadmap is edited, not added to");
  assert.deepEqual(described.map((item) => item.key).sort(), ["E-11", "E-12", "E-13", "E-17"], "the summary goes on the same epics as the comment");
  assert.ok(described.every((item) => item.marker === summaryMarker && item.markdown.includes(summaryMarker)));
  posted.length = 0;
  await roadmaps.sweep();
  assert.equal(posted.length, 0, "nothing changed and the interval has not passed: nothing is written");
  // A person asks for it again with force: the comment made before is edited, not added to.
  await roadmaps.publish("a", "E-12", { force: true });
  assert.deepEqual(posted, [{ key: "E-12", id: "c-E-12" }]);
  // Turned off: nothing happens.
  const off = new Roadmaps({ stateDir: dir + "-off", applications: () => [{ id: "a", name: "A", enabled: true, projects: ["E"] } as any], trackerFor: () => tracker, productName: "Agent", consoleUrl: "", concurrency: () => 3, settings: { enabled: false, label: "roadmap", intervalMinutes: 30, statuses: [], auto: false, description: false }, log: () => {} });
  posted.length = 0;
  await off.sweep();
  assert.equal(posted.length, 0);
});

test("links in a line become real links, and an address inside code stays code", () => {
  const doc: any = markdownToAdf("Open [the roadmap](https://x.test/#roadmap/E-1) or https://y.test/a?b=1, and `https://z.test` stays.");
  const nodes = doc.content[0].content;
  assert.deepEqual(nodes.find((node: any) => node.text === "the roadmap").marks, [{ type: "link", attrs: { href: "https://x.test/#roadmap/E-1" } }]);
  assert.equal(nodes.find((node: any) => node.text === "https://y.test/a?b=1").marks[0].type, "link");
  assert.equal(nodes.find((node: any) => node.text === "https://z.test").marks[0].type, "code");
});

test("the summary block goes at the top of the description, replaces itself, and leaves every other node as it was", () => {
  const mine = (stamp: string) => [{ type: "panel", attrs: { panelType: "info" }, content: [{ type: "paragraph", content: [{ type: "text", text: `${summaryMarker} Agent` }, { type: "text", text: `Updated ${stamp} UTC.` }] }] }];
  const original = { type: "doc", version: 1, content: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Goal" }] }, { type: "paragraph", content: [{ type: "text", text: "Keep **me**." }] }] };
  const first = placeBlock(original, mine("2026-11-04 09:00"), summaryMarker);
  assert.equal(first.changed, true);
  assert.deepEqual((first.doc.content as unknown[]).slice(1), original.content, "the rest is the same nodes, in the same order");
  assert.equal((first.doc.content as any[])[0].type, "panel");
  const again = placeBlock(first.doc as any, mine("2026-11-04 09:30"), summaryMarker);
  assert.equal(again.changed, false, "only the time changed");
  assert.equal((again.doc.content as unknown[]).length, 3, "replaced, not added");
  const edited = placeBlock(first.doc as any, [{ ...mine("2026-11-04 10:00")[0], attrs: { panelType: "warning" } }], summaryMarker);
  assert.equal(edited.changed, true);
  assert.equal((edited.doc.content as any[])[0].attrs.panelType, "warning");
  assert.equal((placeBlock(null, mine("2026-11-04 09:00"), summaryMarker).doc.content as unknown[]).length, 1, "an empty description gets just the block");
  // And what the agent writes is one panel with the link.
  const text = roadmapSummary(buildRoadmap({ epic, issues, now }), "Agent", "http://console");
  const doc: any = markdownToAdf(text);
  assert.equal(doc.content.length, 1);
  assert.equal(doc.content[0].type, "panel");
  assert.match(text, /\(http:\/\/console\/#roadmap\/E-1\)/);
});

test("the person's text under the agent's block is replaced and the block is kept", () => {
  const doc = {
    type: "doc",
    version: 1,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Roadmap summary kept up to date" }] },
      { type: "paragraph", content: [{ type: "text", text: "Updated 2026-11-20 07:18 UTC. This panel updates itself." }] },
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Goal" }] },
      { type: "paragraph", content: [{ type: "text", text: "old text" }] },
    ],
  };
  const rest = [{ type: "paragraph", content: [{ type: "text", text: "new text" }] }];
  const result = replaceBelowBlock(doc as any, rest, "Roadmap summary") as { content: any[] };
  assert.equal(result.content.length, 3);
  assert.match(JSON.stringify(result.content[1]), /Updated 2026-11-20/);
  assert.match(JSON.stringify(result.content[2]), /new text/);
  assert.doesNotMatch(JSON.stringify(result), /old text/);
  // Without the marker nothing is kept.
  assert.equal((replaceBelowBlock(doc as any, rest, "missing") as { content: any[] }).content.length, 1);
});
