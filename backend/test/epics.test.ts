import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { newDraft } from "../src/features/epics/drafts.js";
import { epicPrompt, inBuildOrder, parseEpicPlan, withReadiness } from "../src/features/epics/plan.js";
import { labelsFor, publishDraft } from "../src/features/epics/publish.js";
import { documentForAgent } from "../src/features/epics/service.js";
import { failStalePlanning, FileDraftStore, stalePlanningMs } from "../src/features/epics/store.js";
import { normalizeEpics } from "../src/platform/policy/epics.js";
import { readApplicationPolicy } from "../src/platform/policy/index.js";
import { createTracker } from "../src/connectors/trackers/index.js";
import { selectEpicType } from "../src/connectors/trackers/jira/client.js";
import type { IssueTracker } from "../src/connectors/trackers/types.js";
import { jiraSite } from "./helpers.js";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "epics-"));
const source = { name: "Overview.html" };
const options = { maxStories: 5, source };

const storyText = "As a buyer, I want the Overview tab so that I see supplier risk first.\n\nAcceptance criteria\n- The Overview tab is the first tab on every supplier profile\n- It shows the AI risk score";
const reply = (body: unknown) => `Here is the plan.\n\n\`\`\`json\n${JSON.stringify(body)}\n\`\`\``;

test("policy.yaml epics: labels, branch and cap are read, and a mistake is an error", () => {
  const policy = normalizeEpics({ labels: ["ai-pilot", "ai-pilot", "no-deploy"], target_branch: "PROJ-40906-ai-thermo", max_stories: 8 });
  assert.deepEqual(policy.labels, ["ai-pilot", "no-deploy"]);
  assert.equal(policy.targetBranch, "PROJ-40906-ai-thermo");
  assert.equal(policy.maxStories, 8);
  assert.throws(() => normalizeEpics({ labels: ["has space"] }), /contains a space/);
  assert.throws(() => normalizeEpics({ max_stories: 0 }), /max_stories/);
  assert.equal(normalizeEpics(undefined).maxStories, 12);
  const dir = temp();
  fs.writeFileSync(path.join(dir, "policy.yaml"), "epics:\n  labels: [pilot]\n");
  assert.deepEqual(readApplicationPolicy(dir)!.epics.labels, ["pilot"]);
  fs.writeFileSync(path.join(dir, "policy.yaml"), "tickets: {}\n");
  assert.deepEqual(readApplicationPolicy(dir)!.epics.labels, []);
});

test("the planning prompt gives the document path, the cap, the format, and asks for honest flags", () => {
  const prompt = epicPrompt({ applicationName: "Sample", productName: "Acme", template: "FORMAT-HERE", documentPath: "/x/doc.txt", documentName: "Overview.html", maxStories: 7, existing: ["PROJ-1: Old story"], epicSummary: "Pilot" });
  assert.match(prompt, /\/x\/doc\.txt/);
  assert.match(prompt, /At most 7 stories/);
  assert.match(prompt, /FORMAT-HERE/);
  assert.match(prompt, /cannot_show/);
  assert.match(prompt, /PROJ-1: Old story/);
  assert.match(prompt, /under the epic "Pilot"/);
});

test("a plan is read from the reply and cleaned: refs, dependencies, flags, branch, and source line", () => {
  const plan = parseEpicPlan(
    reply({
      epic: { summary: "Supplier Overview", description: "The tab." },
      stories: [
        { ref: "S1", section: "Header", summary: "Overview tab shell", description: storyText, dependsOn: ["S1", "S9"], flags: [{ kind: "cannot_show", text: "No score API" }, { kind: "nonsense", text: "dropped" }, { kind: "question", text: "" }] },
        { ref: "S1", section: "Score", summary: "AI risk score", description: `${storyText}\n\nTarget branch: other`, dependsOn: ["S1"] },
        { ref: "S3", summary: "", description: "no summary: dropped" },
      ],
      notes: ["The document has no loading state."],
    }),
    { ...options, targetBranch: "PROJ-40906-ai-thermo" }
  )!;
  assert.equal(plan.epic.summary, "Supplier Overview");
  assert.equal(plan.stories.length, 2, "a story with no summary is dropped");
  assert.deepEqual(plan.stories.map((story) => story.ref), ["S1", "S2"], "a repeated ref is replaced");
  assert.deepEqual(plan.stories[0].dependsOn, [], "a dependency on itself or on nothing is dropped");
  assert.deepEqual(plan.stories[1].dependsOn, ["S1"]);
  assert.deepEqual(plan.stories[0].flags, [{ kind: "cannot_show", text: "No score API" }], "only readable flags are kept");
  assert.match(plan.stories[0].description, /Target branch: PROJ-40906-ai-thermo/);
  assert.equal((plan.stories[1].description.match(/Target branch:/g) ?? []).length, 1, "a branch the story names is not repeated");
  assert.match(plan.stories[0].description, /Source: Overview\.html, Header\./);
  assert.deepEqual(plan.notes, ["The document has no loading state."]);
});

test("a reply with no readable plan gives null, and the cap is applied", () => {
  assert.equal(parseEpicPlan("I could not do it.", options), null);
  assert.equal(parseEpicPlan(reply({ stories: [] }), options), null);
  assert.equal(parseEpicPlan("```json\n{broken\n```", options), null);
  const many = Array.from({ length: 9 }, (_, index) => ({ ref: `S${index + 1}`, summary: `Story ${index + 1}`, description: storyText }));
  assert.equal(parseEpicPlan(reply({ stories: many }), options)!.stories.length, 5);
});

test("stories are ordered so each comes after what it depends on, and a loop does not hang", () => {
  const story = (ref: string, dependsOn: string[] = []) => ({ ref, section: "", summary: ref, description: "d", dependsOn, flags: [] });
  assert.deepEqual(inBuildOrder([story("S3", ["S2"]), story("S2", ["S1"]), story("S1")]).map((item) => item.ref), ["S1", "S2", "S3"]);
  assert.deepEqual(inBuildOrder([story("A", ["B"]), story("B", ["A"])]).map((item) => item.ref).sort(), ["A", "B"]);
});

test("each planned story gets the checklist verdict, so weak ones are seen before they are created", () => {
  const plan = withReadiness(
    { epic: { summary: "e", description: "" }, notes: [], stories: [{ ref: "S1", section: "", summary: "Overview tab", description: storyText, dependsOn: [], flags: [] }, { ref: "S2", section: "", summary: "Thin", description: "Do it.", dependsOn: [], flags: [] }] },
    { minScore: 70, minCriteria: 1, minDescriptionChars: 40 }
  );
  assert.equal(plan.stories[0].readiness!.ready, true);
  assert.equal(plan.stories[1].readiness!.ready, false);
  assert.ok(plan.stories[1].readiness!.questions.length > 0);
});

test("drafts are saved whole, listed newest first, and an id is never a path", async () => {
  const dir = temp();
  const store = new FileDraftStore(dir);
  const older = await store.save(newDraft({ applicationId: "a", projectKey: "PROJ", source, guidance: "" }, "2026-01-01T00:00:00.000Z"));
  const newer = await store.save(newDraft({ applicationId: "a", projectKey: "PROJ", source, guidance: "" }, "2026-02-01T00:00:00.000Z"));
  assert.deepEqual((await store.list()).map((draft) => draft.id), [newer.id, older.id]);
  assert.equal((await store.get(newer.id))!.status, "planning");
  assert.equal(await store.get("../../etc/passwd"), undefined);
});

test("a plan nobody has touched for a few minutes is failed, and one with a heartbeat is left alone", async () => {
  const store = new FileDraftStore(temp());
  const old = new Date(Date.now() - stalePlanningMs - 60_000).toISOString();
  const quiet = await store.save({ ...newDraft({ applicationId: "a", projectKey: "PROJ", source, guidance: "" }), heartbeatAt: old });
  const alive = await store.save(newDraft({ applicationId: "a", projectKey: "PROJ", source, guidance: "" }));
  await store.heartbeat(alive.id);
  const done = await store.save({ ...newDraft({ applicationId: "a", projectKey: "PROJ", source, guidance: "" }), status: "ready", heartbeatAt: old });
  await failStalePlanning(store);
  assert.equal((await store.get(quiet.id))!.status, "failed", "no sign of life for too long");
  assert.match((await store.get(quiet.id))!.error!, /Plan again/);
  assert.equal((await store.get(alive.id))!.status, "planning", "a recent heartbeat keeps it");
  assert.equal((await store.get(done.id))!.status, "ready", "only plans in progress are judged");
});

test("only one holder can publish a draft at a time, and a stale claim can be taken", async () => {
  const store = new FileDraftStore(temp());
  assert.equal(await store.claim("a1", "me", 60_000), true);
  assert.equal(await store.claim("a1", "you", 60_000), false, "taken");
  await store.release("a1", "you");
  assert.equal(await store.claim("a1", "you", 60_000), false, "only the holder can release it");
  await store.release("a1", "me");
  assert.equal(await store.claim("a1", "you", 60_000), true);
  assert.equal(await store.claim("a1", "me", 0), true, "a claim older than the limit is free to take");
});

test("the document is read as text, a page is converted, and a picture is refused", () => {
  const dir = temp();
  const markdown = path.join(dir, "req.md");
  fs.writeFileSync(markdown, "# Requirement\nShow the tab.");
  assert.equal(documentForAgent(markdown, path.join(dir, "out")).path, markdown);
  const page = path.join(dir, "page.html");
  fs.writeFileSync(page, "<html><body><h1>Supplier Overview</h1><p>Shows the AI risk score.</p></body></html>");
  const converted = documentForAgent(page, path.join(dir, "out"));
  assert.match(fs.readFileSync(converted.path, "utf8"), /AI risk score/);
  const picture = path.join(dir, "shot.png");
  fs.writeFileSync(picture, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]));
  assert.throws(() => documentForAgent(picture, path.join(dir, "out")), /cannot be read as text/);
});

// A tracker that records what it is asked to create.
function fakeTracker(options: { failOn?: string[]; epicType?: string; projectKey?: string } = {}) {
  const calls: Array<{ summary: string; type: string; parentKey?: string; labels?: string[]; markdown?: boolean; epic?: boolean }> = [];
  const links: string[] = [];
  const fields: Array<[string, Record<string, string | number>]> = [];
  let next = 100;
  const tracker = {
    type: "jira",
    label: "Jira",
    requiredEnv: [],
    browseUrl: (key: string) => `${jiraSite}/browse/${key}`,
    getStory: async (key: string) => ({ key, summary: "Existing", description: "", projectKey: options.projectKey ?? "PROJ", issueType: options.epicType ?? "Epic", comments: [], subtasks: [] }),
    createIssue: async (_project: string, summary: string, _description: string, type: string | string[], extra: { parentKey?: string; labels?: string[]; markdown?: boolean; epic?: boolean } = {}) => {
      if (options.failOn?.includes(summary)) throw new Error("Jira 400: boom");
      calls.push({ summary, type: String(Array.isArray(type) ? type[0] : type), ...extra });
      return { key: `PROJ-${next++}` };
    },
    linkIssues: async (type: string, inward: string, outward: string) => void links.push(`${inward} ${type} ${outward}`),
    setFields: async (key: string, values: Record<string, string | number>) => {
      fields.push([key, values]);
      return { skipped: [] };
    },
  } as unknown as IssueTracker;
  return { tracker, calls, links, fields };
}

async function readyDraft(dir: string) {
  const plan = parseEpicPlan(
    reply({
      epic: { summary: "Supplier Overview pilot", description: "Pilot." },
      stories: [
        { ref: "S2", summary: "Score block", description: storyText, dependsOn: ["S1"] },
        { ref: "S1", summary: "Tab shell", description: storyText },
        { ref: "S3", summary: "Trend chart", description: storyText, dependsOn: ["S2"] },
      ],
    }),
    options
  )!;
  return new FileDraftStore(dir).save({ ...newDraft({ applicationId: "acme", projectKey: "PROJ", source, guidance: "" }), status: "ready", plan });
}

test("publishing makes a new epic, then the stories under it in dependency order, with labels and links", async () => {
  const dir = temp();
  const { tracker, calls, links, fields } = fakeTracker();
  const draft = await readyDraft(dir);
  const result = await publishDraft({ tracker, policy: { labels: ["ai-pilot"], targetBranch: "PROJ-40906-ai-thermo", maxStories: 12 }, store: new FileDraftStore(dir) }, draft, { newEpic: { summary: "Supplier Overview pilot" }, labels: ["demo"] });
  assert.equal(result.epic.created, true);
  assert.equal(calls[0].type, "Epic");
  assert.equal(calls[0].epic, true);
  assert.deepEqual(calls.slice(1).map((call) => call.summary), ["Tab shell", "Score block", "Trend chart"], "ordered so each follows what it needs");
  for (const call of calls.slice(1)) {
    assert.equal(call.parentKey, result.epic.key, "every story is under the epic");
    assert.deepEqual(call.labels, ["ai-pilot", "demo"]);
    assert.equal(call.markdown, true);
  }
  assert.deepEqual(links, ["PROJ-101 Blocks PROJ-102", "PROJ-102 Blocks PROJ-103"]);
  assert.equal(fields.length, 3, "the Target branch field is set on each story");
  assert.deepEqual(fields[0][1], { "Target branch": "PROJ-40906-ai-thermo" });
  assert.equal((await new FileDraftStore(dir).get(draft.id))!.status, "published");
});

test("a publish that stops halfway can be run again: no second epic, no repeated story", async () => {
  const dir = temp();
  const policy = { labels: [], maxStories: 12 };
  const first = fakeTracker({ failOn: ["Score block"] });
  const draft = await readyDraft(dir);
  const partial = await publishDraft({ tracker: first.tracker, policy, store: new FileDraftStore(dir) }, draft, { newEpic: { summary: "Pilot" } });
  assert.equal(partial.failed.length, 1);
  assert.match(partial.failed[0].error, /boom/);
  assert.deepEqual(partial.created.map((item) => item.summary), ["Tab shell", "Trend chart"], "the others are still made");
  assert.deepEqual(first.links, [], "no link yet: the story it needs is missing");
  assert.equal((await new FileDraftStore(dir).get(draft.id))!.status, "ready", "not published while a story is missing");
  assert.equal(first.calls.filter((call) => call.type === "Epic").length, 1);

  const second = fakeTracker();
  const again = await publishDraft({ tracker: second.tracker, policy, store: new FileDraftStore(dir) }, (await new FileDraftStore(dir).get(draft.id))!, { newEpic: { summary: "Pilot" } });
  assert.equal(second.calls.some((call) => call.type === "Epic"), false, "the epic made the first time is reused");
  assert.deepEqual(again.created.map((item) => item.summary), ["Score block"]);
  assert.deepEqual(again.kept.map((item) => item.ref).sort(), ["S1", "S3"]);
  assert.equal(second.links.length, 2, "both links are made now, including the one to the story made earlier");
  assert.equal((await new FileDraftStore(dir).get(draft.id))!.status, "published");
});

test("only the chosen stories are created, and a chosen epic must be an epic in the same project", async () => {
  const dir = temp();
  const policy = { labels: [], maxStories: 12 };
  const draft = await readyDraft(dir);
  const chosen = fakeTracker();
  const result = await publishDraft({ tracker: chosen.tracker, policy, store: new FileDraftStore(dir) }, draft, { epicKey: "PROJ-5", refs: ["S1"] });
  assert.deepEqual(result.created.map((item) => item.summary), ["Tab shell"]);
  assert.equal(result.epic.created, false);
  assert.equal(chosen.calls[0].parentKey, "PROJ-5");
  assert.equal((await new FileDraftStore(dir).get(draft.id))!.status, "ready", "the others are still to publish");

  await assert.rejects(publishDraft({ tracker: fakeTracker({ epicType: "Story" }).tracker, policy, store: new FileDraftStore(dir) }, await readyDraft(dir), { epicKey: "PROJ-6" }), /not an epic/);
  await assert.rejects(publishDraft({ tracker: fakeTracker({ projectKey: "OTHER" }).tracker, policy, store: new FileDraftStore(dir) }, await readyDraft(dir), { epicKey: "PROJ-6" }), /belong in PROJ/);
  await assert.rejects(publishDraft({ tracker: fakeTracker().tracker, policy, store: new FileDraftStore(dir) }, await readyDraft(dir), { epicKey: "PROJ-6", refs: ["S9"] }), /no story "S9"/);
});

test("labels are the application's and the person's, and one with a space is refused", () => {
  assert.deepEqual(labelsFor({ labels: ["a", "b"], maxStories: 1 }, ["b", "c"]), ["a", "b", "c"]);
  assert.throws(() => labelsFor({ labels: [], maxStories: 1 }, ["two words"]), /space or a comma/);
});

test("the epic issue type is the project's epic-level type, and a project without one says so", () => {
  const types = [
    { id: "1", name: "Epic", hierarchyLevel: 1 },
    { id: "2", name: "Story", hierarchyLevel: 0 },
    { id: "3", name: "Sub-task", subtask: true, hierarchyLevel: -1 },
  ];
  assert.deepEqual(selectEpicType(types), { id: "1", name: "Epic" });
  assert.deepEqual(selectEpicType([{ id: "9", name: "Theme", hierarchyLevel: 1 }, ...types], "Theme"), { id: "9", name: "Theme" });
  assert.throws(() => selectEpicType(types.slice(1)), /no epic issue type/);
});

test("the Jira client sends the parent, the labels, the epic type and a rich description when it creates", async () => {
  const requests: Array<{ url: string; method: string; body: any }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ url, method: init?.method ?? "GET", body });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    if (url.endsWith("/rest/api/3/project/PROJ")) return json({ id: "10003" });
    if (url.includes("/issuetypes?")) return json({ total: 2, issueTypes: [{ id: "10000", name: "Epic", hierarchyLevel: 1 }, { id: "10003", name: "Story", hierarchyLevel: 0 }] });
    if (url.includes("/issuetypes/")) return json({ fields: [] });
    if (url.endsWith("/rest/api/3/issue") && init?.method === "POST") return json({ key: "PROJ-500" });
    return new Response("not stubbed", { status: 404 });
  }) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: jiraSite, keyPattern: "[A-Z][A-Z0-9]+-\\d+" }, { JIRA_EMAIL: "a@example.com", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "cloud-1" });
    await tracker.createIssue("PROJ", "Overview pilot", "## Goal\n\nShow it.", ["Epic"], { markdown: true, epic: true, labels: ["ai-pilot"] });
    await tracker.createIssue("PROJ", "Tab shell", "- one\n- two", ["Story"], { markdown: true, parentKey: "PROJ-500", labels: ["ai-pilot", "demo"] });
    const created = requests.filter((request) => request.method === "POST" && request.url.endsWith("/rest/api/3/issue")).map((request) => request.body.fields);
    assert.equal(created[0].issuetype.id, "10000", "an epic is made with the epic type");
    assert.equal(created[0].parent, undefined);
    assert.equal(created[1].issuetype.id, "10003");
    assert.deepEqual(created[1].parent, { key: "PROJ-500" });
    assert.deepEqual(created[1].labels, ["ai-pilot", "demo"]);
    assert.equal(created[1].description.content[0].type, "bulletList", "markdown becomes a real list, not text with dashes");
  } finally {
    globalThis.fetch = original;
  }
});
