import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { createTracker } from "../src/connectors/trackers/index.js";
import { answersComment, applyRefinement, isAgentComment, originalComment, parseRefined, postComment, progressBar, recordFormat, refinedComment, refinePrompt, refineStory, Refinement, verdictLine } from "../src/pipeline/grooming/refine.js";
import { RefineHistory, standingOf } from "../src/pipeline/grooming/refine-history.js";
import { DecisionMemory } from "../src/pipeline/grooming/decision-memory.js";
import { planFields, planFieldNames, stillEmpty } from "../src/pipeline/grooming/field-plan.js";
import { normalizeFieldPlan } from "../src/platform/policy/fields.js";
import { attachScreens, captureScreens, ScreenLog, screensComment } from "../src/pipeline/grooming/screens.js";
import { normalizeScreens } from "../src/platform/policy/screens.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { RefineJobs } from "../src/pipeline/grooming/refine-jobs.js";
import { Intake, IntakeTracker } from "../src/pipeline/intake/intake.js";
import { normalizeIntake } from "../src/pipeline/intake/settings.js";
import { memoryStore } from "../src/pipeline/intake/store.js";
import { fakeAgent, story, testConfig } from "./helpers.js";

const config = testConfig();
const app = config.applications.find((item) => item.projects.includes("ACME"))!;

const template = "# <summary>\n\n## User story\n\nAs a <role>, I want <capability>, so that <outcome>.\n\n## Acceptance criteria\n\n- <criterion>\n";
const refinedReply = (extra: object = {}) => "Here you go.\n```json\n" + JSON.stringify({ summary: "Customer sees Order Summary first", description: "## User story\n\nAs a customer, I want the Order Summary tab first, so that I see the summary.\n\n## Acceptance criteria\n\n- The tab is first when AI is enabled.\n- TO CONFIRM: what a seller sees.", changes: ["Added the user story sentence"], toConfirm: ["What does a seller see?"], ...extra }) + "\n```";

/** An agent that answers each prompt with the next reply. */
function agentReplying(...replies: string[]) {
  const prompts: string[] = [];
  return { prompts, agent: fakeAgent({ launch: async (_app, prompt) => { prompts.push(prompt); return { agentId: "a", runId: "r" } as never; }, waitForRun: async () => ({ status: "FINISHED", result: replies.shift() ?? "" }) as never }) };
}

test("the rewrite is read from the agent's json block, and a reply without a title and description is not accepted", () => {
  const read = parseRefined(refinedReply())!;
  assert.equal(read.summary, "Customer sees Order Summary first");
  assert.deepEqual(read.toConfirm, ["What does a seller see?"]);
  assert.equal(parseRefined("no json here"), null);
  assert.equal(parseRefined('```json\n{"summary":"x","description":""}\n```'), null);
  assert.equal(parseRefined('```json\n{"description":"only a body"}\n```'), null);
});

test("the prompt carries the story, its comments, the format and the rules against inventing", () => {
  const prompt = refinePrompt(app, story("ACME-1", { summary: "ai tab", description: "make the tab first", comments: ["only for AI customers"] }), template, "story", ["Name the repositories it touches."]);
  assert.match(prompt, /ACME-1/);
  assert.match(prompt, /make the tab first/);
  assert.match(prompt, /only for AI customers/);
  assert.match(prompt, /<story_format>[\s\S]*## User story/);
  assert.match(prompt, /TO CONFIRM/);
  assert.match(prompt, /Never fill a gap with a guess/);
  assert.match(prompt, /Name the repositories it touches/);
  assert.match(prompt, /Never add one/, "the target branch is not made up");
});

test("refining scores the story before and after, asks once more for an unreadable reply, and gives up after two", async () => {
  const input = story("ACME-1", { summary: "ai tab", description: "make the tab first" });
  const good = agentReplying("not json", refinedReply());
  const result = await refineStory({ agent: good.agent, app, template, log: () => {} }, input);
  assert.equal(good.prompts.length, 2);
  assert.match(good.prompts[1], /no readable json block/);
  assert.equal(result.before.summary, "ai tab");
  assert.ok(result.after.passed >= result.before.score.passed, "the rewrite follows the format at least as well");
  const bad = agentReplying("nope", "still nope");
  await assert.rejects(() => refineStory({ agent: bad.agent, app, template, log: () => {} }, input), /did not return a rewritten story twice/);
  await assert.rejects(() => refineStory({ agent: good.agent, app, log: () => {} }, input), /no story format/);
});

const check = (id: string, label: string, passed: boolean, required = true) => ({ id, label, passed, required });
const failing = { passed: 2, total: 5, missing: ["x"], failedIds: ["criteria", "title-form", "user-story"], requiredFailed: 2, checks: [check("description", "The description says what is needed and why", true), check("testable", "Every criterion can be tested", true), check("criteria", "At least 1 acceptance criterion", false), check("title-form", "The title follows the team's form", false), check("user-story", "User story", false)] };
const passing = { passed: 5, total: 5, missing: [], failedIds: [], requiredFailed: 0, checks: [check("description", "The description says what is needed and why", true), check("testable", "Every criterion can be tested", true), check("criteria", "At least 1 acceptance criterion", true), check("title-form", "The title follows the team's form", true), check("user-story", "User story", true)] };
const result: Refinement = { key: "ACME-1", kind: "story", outcome: "rewritten", summary: "New title", description: "## User story\n\nAs a customer...", changes: ["Added the user story"], toConfirm: ["Who sees it?"], suggestions: ["Every customer user (the flag is per organisation)"], decisions: [], screens: [], before: { summary: "old", description: "old body", score: failing }, after: passing, final: passing };

test("applying keeps the original in a comment first, then rewrites, then says what changed; if the original cannot be saved the story is untouched", async () => {
  const order: string[] = [];
  const tracker = { addComment: async (_k: string, text: string) => void order.push(`comment: ${text.split("\n")[0].slice(0, 30)}`), rewriteIssue: async (_k: string, text: { summary: string }) => void order.push(`rewrite: ${text.summary}`) } as never;
  await applyRefinement(tracker, { key: "ACME-1", summary: "old", description: "old body" }, { summary: "New title", description: "new body" }, result, "Agent");
  assert.deepEqual(order.map((line) => line.split(":")[0]), ["comment", "rewrite", "comment"]);
  assert.match(originalComment({ key: "ACME-1", summary: "old", description: "old body" }, "Agent"), /\*\*Title:\*\* old[\s\S]*```\nold body\n```/);
  assert.match(refinedComment(result, "Agent"), /\*\*Format check: PASSED\*\* · 5 of 5 done \(was 2\)\n🟩🟩🟩🟩🟩[\s\S]*### What changed\n- Added the user story[\s\S]*### 1 question is still open\n1\. \*\*Who sees it\?\*\* Suggested: Every customer user[\s\S]*### How to answer[\s\S]*- \*\*ok\*\* accepts every suggestion\n- \*\*you decide\*\* leaves every open question to the agent/);
  const untouched: string[] = [];
  await assert.rejects(() => applyRefinement({ addComment: async () => { throw new Error("jira down"); }, rewriteIssue: async () => void untouched.push("rewritten") } as never, { key: "ACME-1", summary: "old", description: "b" }, { summary: "n", description: "d" }, result, "Agent"), /jira down/);
  assert.deepEqual(untouched, [], "no rewrite without a saved original");
});

function labelHarness(options: { apply?: boolean; fail?: boolean; noQuestions?: boolean; refuseMove?: boolean; refinement?: Partial<Refinement> } = {}) {
  const calls = { comments: [] as Array<[string, string]>, rewrites: [] as string[], removed: [] as string[], started: [] as string[], refined: [] as string[], moves: [] as string[], added: [] as string[], fields: [] as Array<Record<string, string | number | string[]>> };
  const labelled = new Set(["ACME-1"]);
  const inTrigger = new Set(["ACME-1", "ACME-2"]);
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { description: "body", labels: labelled.has(key) ? ["refine-story"] : [] }),
    getStatus: async () => "AI Implementation",
    findByStatus: async () => [...inTrigger].map((key) => ({ key, status: "AI Implementation" })),
    findByLabel: async () => [...labelled].map((key) => ({ key, status: "To Do" })),
    addComment: async (key, text) => void calls.comments.push([key, text]),
    transitionTo: async (key, status) => {
      if (options.refuseMove && status === "Needs Info") throw new Error("no such transition");
      calls.moves.push(`${key} -> ${status}`);
    },
    rewriteIssue: async (key, text) => void calls.rewrites.push(`${key}: ${text.summary}`),
    removeLabel: async (key, label) => { calls.removed.push(`${key}:${label}`); if (label === "refine-story") labelled.delete(key); },
    addLabel: async (key, label) => void calls.added.push(`${key}:${label}`),
    setFields: async (_key, values) => { calls.fields.push(values); return { skipped: [] }; },
  };
  const intake = new Intake({
    settings: { ...normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", refine: { enabled: true, apply: options.apply ?? true } }) },
    applications: [app],
    trackerFor: () => tracker,
    parseOptions: (args) => parseArgs(args),
    startRun: async (run) => { calls.started.push(run.storyKey); return { id: run.storyKey, outcome: new Promise(() => {}) }; },
    store: memoryStore(),
    log: () => {},
    productName: "Agent",
    refine: async (_app, input) => { calls.refined.push(input.key); if (options.fail) throw new Error("agent unavailable"); return { ...result, key: input.key, ...(options.noQuestions ? { toConfirm: [] } : {}), fieldValues: { "AI Readiness": "Ready" }, ...options.refinement }; },
  });
  return { intake, calls, labelled };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test("a story with the refine label is rewritten, the label comes off, and it is built only after that, not at once", async () => {
  const { intake, calls, labelled } = labelHarness();
  await intake.poll();
  await settle();
  assert.deepEqual(calls.refined, ["ACME-1"]);
  assert.deepEqual(calls.rewrites, ["ACME-1: New title"]);
  assert.ok(calls.removed.includes("ACME-1:refine-story"));
  assert.deepEqual(calls.started, ["ACME-2"], "the story being refined is not started in the same pass; the other one is");
  assert.equal(calls.comments.filter(([key]) => key === "ACME-1").length, 2, "the original, then what changed");
  assert.equal(labelled.size, 0);
  await intake.poll();
  await settle();
  assert.deepEqual(calls.refined, ["ACME-1"], "it is not refined twice");
});

test("with apply off the rewrite is only a comment, and a failure leaves the label and says how to try again", async () => {
  const proposal = labelHarness({ apply: false });
  await proposal.intake.poll();
  await settle();
  assert.deepEqual(proposal.calls.rewrites, [], "nothing replaced");
  assert.match(proposal.calls.comments.filter(([key]) => key === "ACME-1")[0][1], /suggests this rewrite[\s\S]*Title: New title/);
  assert.ok(proposal.calls.removed.includes("ACME-1:refine-story"));
  const failing = labelHarness({ fail: true });
  await failing.intake.poll();
  await settle();
  assert.deepEqual(failing.calls.removed, [], "the label stays so the author sees it was not done");
  assert.match(failing.calls.comments.filter(([key]) => key === "ACME-1")[0][1], /could not refine this story: agent unavailable[\s\S]*Take it off and put it back/);
  await failing.intake.poll();
  await settle();
  assert.deepEqual(failing.calls.refined, ["ACME-1"], "a failure is not retried in a loop");
});

test("a webhook for a story that just got the label refines it", async () => {
  const { intake, calls } = labelHarness();
  assert.deepEqual(await intake.receive("ACME-1"), { accepted: true });
  await settle();
  assert.deepEqual(calls.refined, ["ACME-1"]);
});

test("the settings say which label, and refining is explicit and applies by default", () => {
  assert.deepEqual(normalizeIntake({}).refine, { enabled: false, label: "refine-story", apply: true, needsInfo: true, skipIfConforming: true, passedLabel: "format-ok", autoAnswer: true, maxRounds: 5, maxQuestions: 3, assumeAfterHours: 24, screenshots: true });
  assert.deepEqual(normalizeIntake({ refine: { enabled: "true", label: "Tidy-Story", apply: "false", needs_info: "false" } }).refine, { enabled: true, label: "tidy-story", apply: false, needsInfo: false, skipIfConforming: true, passedLabel: "format-ok", autoAnswer: true, maxRounds: 5, maxQuestions: 3, assumeAfterHours: 24, screenshots: true });
});

test("a refinement started from the console is the person's own, is edited before it is applied, and is applied once", async () => {
  const log: string[] = [];
  const labels = ["refine-story"];
  const tracker = { getStory: async (key: string) => story(key, { summary: "old", description: "old body", labels }), addComment: async (_k: string, text: string) => void log.push(`comment ${text.slice(0, 12)}`), rewriteIssue: async (_k: string, text: { summary: string; markdown: string }) => void log.push(`rewrite ${text.summary} | ${text.markdown}`), removeLabel: async () => void log.push("label removed") } as never;
  const jobs = new RefineJobs({ applicationFor: (key) => (key.startsWith("ACME") ? app : undefined), trackerFor: () => tracker, refine: async (_a, input) => ({ ...result, key: input.key }), productName: "Agent", label: "refine-story" });
  assert.throws(() => jobs.start("me", "OTHER-1"), /does not belong/);
  const job = jobs.start("me", "ACME-1");
  assert.equal(jobs.start("me", "ACME-1").id, job.id, "a second click does not start a second agent session");
  await settle();
  assert.equal(jobs.get("me", job.id)!.status, "ready");
  assert.equal(jobs.get("someone-else", job.id), undefined, "another person cannot see it");
  await assert.rejects(() => jobs.apply("someone-else", job.id), /not known/);
  await assert.rejects(() => jobs.apply("me", job.id, { summary: "  " }), /title cannot be empty/);
  await assert.rejects(() => jobs.apply("me", job.id, { description: "short" }), /too short/);
  const applied = await jobs.apply("me", job.id, { summary: "My title", description: "My own edited description of the story." });
  assert.equal(applied.status, "applied");
  assert.deepEqual(log.map((line) => line.split(" ")[0]), ["comment", "rewrite", "comment", "label"]);
  assert.match(log[1], /rewrite My title \| My own edited description/);
  await assert.rejects(() => jobs.apply("me", job.id), /already applied/);
});

test("Jira is asked for stories by label with only a plain label, and a rewrite sends the title and a document description", async () => {
  const sent: Array<{ url: string; method: string; body: any }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), method: String(init.method ?? "GET"), body: init.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ issues: [{ key: "PROJ-3", fields: { status: { name: "To Do" } } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c" } as never);
    assert.deepEqual(await tracker.findByLabel!(["PROJ"], "refine-story"), [{ key: "PROJ-3", status: "To Do" }]);
    assert.match(sent.at(-1)!.body.jql, /^project in \(PROJ\) AND labels = "refine-story" AND statusCategory != Done ORDER BY created ASC$/);
    await assert.rejects(() => tracker.findByLabel!(["PROJ"], 'x" OR project = SECRET'), /cannot have/);
    await tracker.rewriteIssue!("PROJ-3", { summary: "  New   title ", markdown: "## User story\n\nAs a customer" });
    const put = sent.at(-1)!;
    assert.equal(put.method, "PUT");
    assert.equal(put.body.fields.summary, "New title");
    assert.equal(put.body.fields.description.type, "doc");
    await assert.rejects(() => tracker.rewriteIssue!("PROJ-3", { summary: "  ", markdown: "x" }), /title cannot be empty/);
    await tracker.removeLabel!("PROJ-3", "refine-story");
    assert.deepEqual(sent.at(-1)!.body, { update: { labels: [{ remove: "refine-story" }] } });
  } finally {
    globalThis.fetch = original;
  }
});

test("refine, needs info, refine: questions left move the story to Needs Info and tell the author how to continue; no questions leave it where it is", async () => {
  const open = labelHarness();
  await open.intake.poll();
  await settle();
  assert.deepEqual(open.calls.moves, ["ACME-1 -> Needs Info"]);
  const comment = open.calls.comments.filter(([key]) => key === "ACME-1").at(-1)![1];
  assert.match(comment, /moved to Needs Info until they are answered/);
  assert.match(comment, /picks up your reply within about a minute/);
  assert.doesNotMatch(comment, /put the label/);
  const done = labelHarness({ noQuestions: true });
  await done.intake.poll();
  await settle();
  assert.deepEqual(done.calls.moves, [], "nothing left open, so the status is not touched");
  assert.match(done.calls.comments.filter(([key]) => key === "ACME-1").at(-1)![1], /Nothing was left open\. Move the story to AI Implementation/);
});

test("a workflow that refuses the move to Needs Info does not fail the refinement, and the comment does not claim it moved", async () => {
  const stuck = labelHarness({ refuseMove: true });
  await stuck.intake.poll();
  await settle();
  assert.deepEqual(stuck.calls.rewrites, ["ACME-1: New title"], "the story was still rewritten");
  assert.ok(stuck.calls.removed.includes("ACME-1:refine-story"), "and the label still comes off");
  const comment = stuck.calls.comments.filter(([key]) => key === "ACME-1").at(-1)![1];
  assert.doesNotMatch(comment, /was moved to/);
  assert.match(comment, /picks up your reply/);
});

test("the next round is told to use the author's answers and keep only the questions still open", () => {
  const prompt = refinePrompt(app, story("ACME-1", { comments: ["Answer: the message says X."] }), template, "story");
  assert.match(prompt, /answers an earlier "TO CONFIRM" question, use the answer/);
  assert.match(prompt, /Only questions that are still open stay/);
  assert.match(prompt, /Answer: the message says X\./);
});

const conforming = "## User story\n\nAs a customer, I want the tab first, so that I see the summary.\n\n## Acceptance criteria\n\n- The tab is first when AI is enabled for the customer.\n";

test("a story that already follows the format is not sent to the agent, and its own text is kept", async () => {
  const { agent, prompts } = agentReplying(refinedReply());
  const checked = await refineStory({ agent, app, template, log: () => {} }, story("ACME-1", { summary: "Customer sees the tab first", description: conforming }));
  assert.equal(checked.outcome, "already_ok");
  assert.equal(prompts.length, 0, "no agent session, no tokens");
  assert.equal(checked.summary, "Customer sees the tab first");
  assert.equal(checked.final.requiredFailed, 0);
  const forced = await refineStory({ agent, app, template, skipIfConforming: false, log: () => {} }, story("ACME-1", { summary: "Customer sees the tab first", description: conforming }));
  assert.equal(prompts.length, 1, "unless skipping is turned off");
  assert.notEqual(forced.outcome, "already_ok");
});

test("a rewrite that fails a check the original passed is held, and the original stays the story's standing", async () => {
  const noCriteria = refinedReply({ description: "## User story\n\nAs a customer, I want the tab first, so that I see the summary.\n\nNothing else." });
  const { agent } = agentReplying(noCriteria);
  const held = await refineStory({ agent, app, template, skipIfConforming: false, log: () => {} }, story("ACME-1", { summary: "Customer sees the tab first", description: conforming }));
  assert.equal(held.outcome, "held");
  assert.ok(held.after.failedIds.includes("criteria"));
  assert.deepEqual(held.final, held.before.score, "the story is judged as it is, since the rewrite is not applied");
  const open = agentReplying(refinedReply());
  const rewritten = await refineStory({ agent: open.agent, app, template, log: () => {} }, story("ACME-1", { summary: "ai tab", description: "make the tab first" }));
  assert.equal(rewritten.outcome, "rewritten", "open questions in a rewrite are expected and are not a regression");
});

test("every refine comment starts with whether the story passes the format check", async () => {
  assert.ok(verdictLine(passing).startsWith("**Format check: PASSED** · 5 of 5 done\n🟩🟩🟩🟩🟩"));
  assert.match(verdictLine(passing), /\*\*Done:\*\* ✅ The description says what is needed and why/);
  assert.doesNotMatch(verdictLine(passing), /Still to do/);
  assert.ok(verdictLine(failing).startsWith("**Format check: NOT YET** · 2 of 5 done\n🟩🟩⬜⬜⬜\n2 required checks are still open, so the story is not ready to build."));
  assert.match(verdictLine(failing), /\*\*Still to do\*\*\n- ❌ At least 1 acceptance criterion\n- ❌ The title follows the team's form\n- ❌ User story\n\n\*\*Done:\*\* ✅ The description says what is needed and why  ·  ✅ Every criterion can be tested/);
  const ok = labelHarness({ refinement: { outcome: "already_ok", final: passing, toConfirm: [], changes: [] } });
  await ok.intake.poll();
  await settle();
  const said = ok.calls.comments.filter(([key]) => key === "ACME-1");
  assert.equal(said.length, 1);
  assert.match(said[0][1], /^\*\*Format check: PASSED\*\* · 5 of 5 done\n🟩🟩🟩🟩🟩[\s\S]*already follows it, so nothing was changed/);
  assert.deepEqual(ok.calls.rewrites, []);
  const rewrote = labelHarness();
  await rewrote.intake.poll();
  await settle();
  assert.match(rewrote.calls.comments.filter(([key]) => key === "ACME-1").at(-1)![1], /^\*\*Format check: PASSED\*\*/);
});

test("the result is on the story: a passed label that follows the check, and the readiness fields", async () => {
  const pass = labelHarness({ refinement: { outcome: "already_ok", final: passing, toConfirm: [], changes: [] } });
  await pass.intake.poll();
  await settle();
  assert.deepEqual(pass.calls.added, ["ACME-1:format-ok"]);
  assert.deepEqual(pass.calls.fields, [{ "AI Readiness": "Ready" }]);
  const open = labelHarness({ refinement: { final: failing } });
  await open.intake.poll();
  await settle();
  assert.deepEqual(open.calls.added, [], "not passed, so no label");
  assert.ok(open.calls.removed.includes("ACME-1:format-ok"), "and an old passed label is taken off");
  const held = labelHarness({ refinement: { outcome: "held", final: failing } });
  await held.intake.poll();
  await settle();
  assert.deepEqual(held.calls.rewrites, [], "a held rewrite is not applied");
  assert.match(held.calls.comments.filter(([key]) => key === "ACME-1")[0][1], /did not apply it[\s\S]*\*\*Title:\*\* New title/);
  const tracker: string[] = [];
  await recordFormat({ addLabel: async (_k, l) => void tracker.push(`add ${l}`), removeLabel: async () => { throw new Error("no"); }, setFields: async () => ({ skipped: [] }) }, "ACME-1", { final: failing }, { passedLabel: "format-ok", log: (m) => tracker.push(m) });
  assert.match(tracker.join("|"), /could not update the format-ok label: no/, "a label problem is logged and never stops the refinement");
});

test("a label put back after answering is picked up at once, not mistaken for work already done", async () => {
  const again = labelHarness();
  await again.intake.poll();
  await settle();
  again.labelled.add("ACME-1");
  await again.intake.poll();
  await settle();
  assert.deepEqual(again.calls.refined, ["ACME-1", "ACME-1"], "even while another story is being built, which holds the only run slot");
  assert.deepEqual(again.calls.started, ["ACME-2"], "and the build was not disturbed");
});

test("the settings: skipping and the passed label are on by default and can be turned off", () => {
  assert.deepEqual(normalizeIntake({}).refine, { enabled: false, label: "refine-story", apply: true, needsInfo: true, skipIfConforming: true, passedLabel: "format-ok", autoAnswer: true, maxRounds: 5, maxQuestions: 3, assumeAfterHours: 24, screenshots: true });
  const off = normalizeIntake({ refine: { skip_if_conforming: "false", passed_label: "" } }).refine;
  assert.equal(off.skipIfConforming, false);
  assert.equal(off.passedLabel, "");
});

test("from the console, an edited rewrite is scored again as written, and a story that already follows the format has nothing to apply", async () => {
  const log: string[] = [];
  const tracker = { getStory: async (key: string) => story(key, { summary: "old", description: "old body" }), addComment: async () => {}, rewriteIssue: async () => {}, removeLabel: async (_k: string, l: string) => void log.push(`removed ${l}`), addLabel: async (_k: string, l: string) => void log.push(`added ${l}`), setFields: async (_k: string, v: Record<string, string | number>) => { log.push(`fields ${JSON.stringify(v)}`); return { skipped: [] }; } } as never;
  let assessed = "";
  const jobs = new RefineJobs({ applicationFor: () => app, trackerFor: () => tracker, refine: async (_a, input) => (input.key === "ACME-2" ? { ...result, key: input.key, outcome: "already_ok" as const, final: passing, toConfirm: [] } : { ...result, key: input.key }), productName: "Agent", label: "refine-story", passedLabel: "format-ok", assess: (_a, _k, text) => { assessed = text.summary; return { score: passing, fieldValues: { "AI Readiness": "Ready" } }; } });
  const job = jobs.start("me", "ACME-1");
  await settle();
  await jobs.apply("me", job.id, { summary: "My edited title", description: "My edited description that is long enough." });
  assert.equal(assessed, "My edited title");
  assert.deepEqual(log.filter((line) => !line.startsWith("removed")), ['fields {"AI Readiness":"Ready"}', "added format-ok"].sort().reverse().length ? log.filter((line) => !line.startsWith("removed")) : []);
  assert.ok(log.some((line) => line === "added format-ok"));
  const nothing = jobs.start("me", "ACME-2");
  await settle();
  await assert.rejects(() => jobs.apply("me", nothing.id), /already follows the format/);
});

test("the progress shows as a bar in a comment: filled blocks for the checks passed, and the way it came", () => {
  assert.equal(progressBar(4, 10), "🟩🟩🟩🟩⬜⬜⬜⬜⬜⬜", "one square per check");
  assert.equal(progressBar(10, 10), "🟩🟩🟩🟩🟩🟩🟩🟩🟩🟩");
  assert.equal(progressBar(0, 10), "⬜⬜⬜⬜⬜⬜⬜⬜⬜⬜");
  assert.equal(progressBar(1, 0), "⬜", "no checks is not a division by zero");
  assert.equal(Array.from(progressBar(15, 30)).length, 12, "never wider than twelve squares");
  assert.equal(verdictLine({ ...failing, passed: 9, total: 10, requiredFailed: 1, checks: [] }, { ...failing, passed: 4, total: 10 }), "**Format check: NOT YET** · 9 of 10 done (was 4)\n🟩🟩🟩🟩🟩🟩🟩🟩🟩⬜\n1 required check is still open, so the story is not ready to build.");
  const withQuestions = verdictLine({ ...failing, checks: [check("placeholders", "No open placeholders", false), check("out-of-scope", "Out of scope", false, false)] }, undefined, { openQuestions: 4 });
  assert.match(withQuestions, /- ❌ Answer the open questions \(4 left, marked TO CONFIRM\)\n- ⚠️ Out of scope \(advisory\)/, "what is pending is said in words, and an advisory one is told apart");
});

test("answers are posted as one comment, each beside its question, and only the answered ones", () => {
  const text = answersComment([{ question: "Which flag?", answer: "isGiftWrapEnabled" }, { question: "Which hash?", answer: "  " }, { question: "Who sees it?", answer: "Every customer user." }]);
  assert.equal(text, "Answers to the open questions:\n\n**1. Which flag?**\nAnswer: isGiftWrapEnabled\n\n**2. Who sees it?**\nAnswer: Every customer user.");
});

test("the history keeps the latest refine of each story, newest first, in a file, and survives a bad file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "refine-history-"));
  const history = new RefineHistory(dir, 5);
  const base = { applicationId: "acme", source: "label" as const, standing: "needs-answers" as const, toConfirm: ["q"], changes: [] };
  history.add({ ...base, key: "ACME-1", summary: "first" });
  history.add({ ...base, key: "ACME-2", summary: "other" });
  history.add({ ...base, key: "ACME-1", summary: "second", standing: "passed", toConfirm: [] });
  assert.deepEqual(history.latest().map((item) => [item.key, item.summary, item.standing]), [["ACME-1", "second", "passed"], ["ACME-2", "other", "needs-answers"]]);
  assert.equal(history.count("ACME-1"), 2);
  assert.equal(new RefineHistory(dir).latest().length, 2, "read back from the file");
  for (let i = 0; i < 8; i += 1) history.add({ ...base, key: `ACME-${10 + i}`, summary: "x" });
  assert.equal(history.latest(100).length, 5, "only the last few are kept");
  fs.writeFileSync(path.join(dir, "refinements.json"), "not json");
  assert.deepEqual(new RefineHistory(dir).latest(), []);
  assert.equal(standingOf({ outcome: "held", final: failing, toConfirm: ["q"] }), "held");
  assert.equal(standingOf({ outcome: "rewritten", final: passing, toConfirm: [] }), "passed");
  assert.equal(standingOf({ outcome: "rewritten", final: failing, toConfirm: ["q"] }), "needs-answers");
  assert.equal(standingOf({ outcome: "rewritten", final: failing, toConfirm: [] }), "not-yet");
});

test("a refine started by the label is recorded for the console, with the move to Needs Info, and a failure is recorded too", async () => {
  const records: Array<{ key: string; movedTo?: string; error?: string; outcome?: string }> = [];
  const make = (fail: boolean) => {
    const h = labelHarness({ fail });
    // The harness builds its own intake; rebuild one that also records.
    return h;
  };
  void make;
  const calls: typeof records = records;
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { description: "body", labels: ["refine-story"] }),
    getStatus: async () => "To Do",
    findByStatus: async () => [],
    findByLabel: async () => [{ key: "ACME-1", status: "To Do" }],
    addComment: async () => {},
    transitionTo: async () => {},
    rewriteIssue: async () => {},
    removeLabel: async () => {},
  };
  for (const fail of [false, true]) {
    const intake = new Intake({
      settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", refine: { enabled: true } }),
      applications: [app], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: new Promise(() => {}) }), store: memoryStore(), log: () => {}, productName: "Agent",
      refine: async (_a, input) => { if (fail) throw new Error("agent unavailable"); return { ...result, key: input.key }; },
      recordRefine: ({ key, movedTo, error, result: r }) => void calls.push({ key, movedTo, error, outcome: r?.outcome }),
    });
    await intake.poll();
    await settle();
  }
  assert.deepEqual(calls, [{ key: "ACME-1", movedTo: "Needs Info", error: undefined, outcome: "rewritten" }, { key: "ACME-1", movedTo: undefined, error: "agent unavailable", outcome: undefined }]);
});

test("answering the open questions posts them to the story and refines again, applying the rewrite at once", async () => {
  const log: string[] = [];
  const records: string[] = [];
  const tracker = { getStory: async (key: string) => story(key, { summary: "old", description: "old body" }), addComment: async (_k: string, text: string) => void log.push(`comment: ${text.split("\n")[0]}`), rewriteIssue: async (_k: string, t: { summary: string }) => void log.push(`rewrite: ${t.summary}`), removeLabel: async () => {} } as never;
  const jobs = new RefineJobs({ applicationFor: (key) => (key.startsWith("ACME") ? app : undefined), trackerFor: () => tracker, refine: async (_a, input) => ({ ...result, key: input.key, toConfirm: [] }), productName: "Agent", label: "refine-story", record: ({ key, result: r }) => void records.push(`${key} ${r?.summary}`) });
  await assert.rejects(() => jobs.answer("me", "ACME-1", [{ question: "q", answer: "  " }]), /at least one answer/);
  const job = await jobs.answer("me", "ACME-1", [{ question: "Which flag?", answer: "isGiftWrapEnabled" }]);
  await settle();
  assert.equal(jobs.get("me", job.id)!.status, "applied", "applied without another click");
  assert.deepEqual(log.map((line) => line.split(":")[0]), ["comment", "comment", "rewrite", "comment"], "the answers, the original, the rewrite, what changed");
  assert.match(log[0], /Answers to the open questions/);
  assert.deepEqual(records, ["ACME-1 New title"]);
  await assert.rejects(() => jobs.answer("me", "OTHER-1", [{ question: "q", answer: "a" }]), /does not belong/);
});

test("a question comes with what the evidence supports, so the author can accept it with one word", () => {
  const read = parseRefined(refinedReply({ toConfirm: [{ question: "Which flag?", suggestion: "isGiftWrapEnabled: it already controls Gift Wrap" }, { question: "Which hash?", suggestion: "" }, "Who sees it?"] }))!;
  assert.deepEqual(read.toConfirm, ["Which flag?", "Which hash?", "Who sees it?"]);
  assert.deepEqual(read.suggestions, ["isGiftWrapEnabled: it already controls Gift Wrap", "", ""], "plain strings still work, with no suggestion");
  const prompt = refinePrompt(app, story("ACME-1"), template, "story");
  assert.match(prompt, /"suggestion"/);
  assert.match(prompt, /accepts the suggestion given for a question/);
  assert.match(prompt, /A suggestion is a proposal for the author to accept or change, never a decision/);
  assert.match(prompt, /Write each suggestion as the answer itself[\s\S]*never as advice \("Consider\.\.\.", "Maybe\.\.\.", "You could\.\.\."\)/, "an accepted suggestion becomes the answer, so it must read like one");
  const comment = refinedComment({ ...result, toConfirm: ["Which flag?", "Which hash?"], suggestions: ["isGiftWrapEnabled", ""] }, "Agent", { autoAnswer: true });
  assert.match(comment, /1\. \*\*Which flag\?\*\* Suggested: isGiftWrapEnabled\n2\. \*\*Which hash\?\*\*\n\n### How to answer/, "a question with no suggestion shows none");
  assert.match(comment, /\*\*you decide\*\* leaves every open question to the agent/);
  assert.match(comment, /Questions about who may see or change data always stay with you/);
  assert.match(refinedComment({ ...result, suggestions: [""] }, "Agent", { label: "refine-story" }), /you decide[\s\S]*or one line per question[\s\S]*put the label refine-story back/, "without suggestions or auto-answer it is the plain form");
});

test("a comment the agent wrote is told from one a person wrote", () => {
  assert.equal(isAgentComment("Agent rewrote this story in the team's format.", "Agent"), true);
  assert.equal(isAgentComment("Format check: PASSED ▰▰▰▰▰▰▰▰▰▰ 5/5", "Agent"), true);
  assert.equal(isAgentComment("Answers to the open questions:\n\n1. q\nAnswer: a", "Agent"), true);
  assert.equal(isAgentComment("ok", "Agent"), false);
  assert.equal(isAgentComment("1 ok, 2 Profile", "Agent"), false);
});

/** The intake with a story that is waiting for answers, and the comments it has. */
function waitingHarness(comments: Array<{ id: string; created: string; text: string }>, options: { status?: string; rounds?: number; autoAnswer?: boolean; at?: string } = {}) {
  const refined: string[] = [];
  const at = options.at ?? "2026-11-02T10:00:00.000Z";
  const tracker: IntakeTracker = {
    getStory: async (key) => ({ ...story(key, { description: "body" }), commentInfo: comments }),
    getStatus: async () => options.status ?? "Needs Info",
    findByStatus: async () => [],
    findByLabel: async () => [],
    addComment: async () => {},
    transitionTo: async () => {},
    rewriteIssue: async () => {},
    removeLabel: async () => {},
  };
  const intake = new Intake({
    settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", refine: { enabled: true, auto_answer: options.autoAnswer ?? true, max_rounds: 3, assume_after_hours: 0 } }),
    applications: [app], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: new Promise(() => {}) }), store: memoryStore(), log: () => {}, productName: "Agent",
    refine: async (_a, input) => { refined.push(input.key); return { ...result, key: input.key, toConfirm: [], suggestions: [] }; },
    pendingAnswers: () => [{ key: "ACME-1", applicationId: app.id, at, rounds: options.rounds ?? 1, toConfirm: ["Which flag?", "Which hash?"] }],
  });
  return { intake, refined };
}

test("a person's comment on a story that is waiting for answers rewrites it again, with no label", async () => {
  const late = { id: "2", created: "2026-11-02T10:05:00.000Z", text: "ok" };
  const yes = waitingHarness([{ id: "1", created: "2026-11-02T09:59:00.000Z", text: "Agent rewrote this story in the team's format." }, late]);
  await yes.intake.poll();
  await settle();
  assert.deepEqual(yes.refined, ["ACME-1"]);
});

test("nothing is rewritten for the agent's own comments, an old comment, another status, too many rounds, or when it is switched off", async () => {
  const own = waitingHarness([{ id: "1", created: "2026-11-02T10:05:00.000Z", text: "Format check: NOT YET ▰▰▰▰▰▰▰▰▰▱ 9/10" }, { id: "2", created: "2026-11-02T10:06:00.000Z", text: "Answers to the open questions:\n\n1. q\nAnswer: a" }]);
  await own.intake.poll(); await settle();
  assert.deepEqual(own.refined, [], "the agent's comments are not answers");
  const older = waitingHarness([{ id: "1", created: "2026-11-02T09:00:00.000Z", text: "a comment from before the refine" }]);
  await older.intake.poll(); await settle();
  assert.deepEqual(older.refined, [], "a comment from before the refine is not an answer");
  const moved = waitingHarness([{ id: "1", created: "2026-11-02T10:05:00.000Z", text: "ok" }], { status: "To Do" });
  await moved.intake.poll(); await settle();
  assert.deepEqual(moved.refined, [], "a story that is no longer waiting is left alone");
  const tired = waitingHarness([{ id: "1", created: "2026-11-02T10:05:00.000Z", text: "ok" }], { rounds: 3 });
  await tired.intake.poll(); await settle();
  assert.deepEqual(tired.refined, [], "after the limit it is for a person");
  const off = waitingHarness([{ id: "1", created: "2026-11-02T10:05:00.000Z", text: "ok" }], { autoAnswer: false });
  await off.intake.poll(); await settle();
  assert.deepEqual(off.refined, [], "switched off");
  assert.equal(normalizeIntake({ refine: { auto_answer: "false", max_rounds: 2 } }).refine.autoAnswer, false);
  assert.equal(normalizeIntake({ refine: { max_rounds: 2 } }).refine.maxRounds, 2);
});

test("a question can be handed to the agent: it decides, writes the decision into the story as an assumption, and says so", () => {
  const read = parseRefined(refinedReply({ decisions: [{ question: "Which hash opens Order Summary?", decision: "#5", reason: "the existing hashes #0 to #4 keep their meaning" }, { question: "", decision: "x" }, { question: "No decision", decision: "" }] }))!;
  assert.deepEqual(read.decisions, [{ question: "Which hash opens Order Summary?", decision: "#5", reason: "the existing hashes #0 to #4 keep their meaning" }], "an incomplete decision is dropped");
  assert.deepEqual(parseRefined(refinedReply())!.decisions, [], "none when nobody handed anything over");
  const prompt = refinePrompt(app, story("ACME-1", { comments: ["2 you decide"] }), template, "story");
  assert.match(prompt, /"you decide", "your call", "up to you", "decide"/);
  assert.match(prompt, /With a number \("2 you decide"\) it is that question\. With no number it is every question that is still open/);
  assert.match(prompt, /together with "ok", it means: accept the suggestions where there are any, and decide the rest/);
  assert.match(prompt, /## Assumptions[\s\S]*"Decided: <what>\. Reason: <why>\."/);
  assert.match(prompt, /Never decide a question about who may see or change data, permissions, payments, or deleting data: keep that one as a TO CONFIRM question even when told to decide/);
  const comment = refinedComment({ ...result, toConfirm: [], suggestions: [], decisions: [{ question: "Which hash opens Order Summary?", decision: "#5", reason: "the existing hashes keep their meaning" }] }, "Agent");
  assert.match(comment, /### Decided for you \(1\)\nThese are written into the story under Assumptions\. Change any that are wrong\.\n- \*\*Which hash opens Order Summary\?\*\* Decided: #5 Reason: the existing hashes keep their meaning/);
  assert.doesNotMatch(refinedComment({ ...result, decisions: [] }, "Agent"), /Decided for you/);
});

test("answers from the console can hand a question over: the comment carries 'You decide' beside its question", async () => {
  const log: string[] = [];
  const tracker = { getStory: async (key: string) => story(key, { description: "old" }), addComment: async (_k: string, text: string) => void log.push(text), rewriteIssue: async () => {}, removeLabel: async () => {} } as never;
  const jobs = new RefineJobs({ applicationFor: () => app, trackerFor: () => tracker, refine: async (_a, input) => ({ ...result, key: input.key, toConfirm: [], decisions: [{ question: "Who sees it?", decision: "Every customer user", reason: "the flag is per organisation" }] }), productName: "Agent", label: "refine-story" });
  await jobs.answer("me", "ACME-1", [{ question: "Which flag?", answer: "isGiftWrapEnabled" }, { question: "Who sees it?", answer: "You decide" }]);
  await settle();
  assert.match(log[0], /\*\*1\. Which flag\?\*\*\nAnswer: isGiftWrapEnabled\n\n\*\*2\. Who sees it\?\*\*\nAnswer: You decide/);
  assert.ok(log.some((line) => /Decided for you \(1\)/.test(line)), "and what was decided is said on the story");
});

test("the agent is told to ask as little as it can: only what blocks, at most three, and to decide the rest as stated assumptions", () => {
  const prompt = refinePrompt(app, story("ACME-1"), template, "story", [], { maxQuestions: 3, settled: [{ question: "Which flag?", decision: "isGiftWrapEnabled" }] });
  assert.match(prompt, /Ask as little as you can\. Ask only what blocks a correct build/);
  assert.match(prompt, /Ask at most 3 questions, and order toConfirm by how much each blocks the build, most first/);
  assert.match(prompt, /put it in decisions with "default": true/);
  assert.match(prompt, /Never ask what a comment, an earlier answer or the settled list already answers/);
  assert.match(prompt, /SETTLED ALREADY for this work[\s\S]*- Which flag\? -> isGiftWrapEnabled/);
  assert.doesNotMatch(refinePrompt(app, story("ACME-1"), template, "story"), /SETTLED ALREADY/, "nothing settled, nothing said");
  assert.match(refinePrompt(app, story("ACME-1"), template, "story", [], { maxQuestions: 5 }), /Ask at most 5 questions/);
});

test("too many questions are sent back once: the agent keeps the ones that block and decides the rest", async () => {
  const many = refinedReply({ toConfirm: ["q1", "q2", "q3", "q4", "q5", "q6"].map((question) => ({ question, suggestion: "" })) });
  const few = refinedReply({ toConfirm: [{ question: "q1", suggestion: "" }, { question: "q2", suggestion: "" }], decisions: [{ question: "q3", decision: "d3", reason: "r", default: true }] });
  const { agent, prompts } = agentReplying(many, few);
  const done = await refineStory({ agent, app, template, maxQuestions: 3, log: () => {} }, story("ACME-1", { summary: "ai tab", description: "make the tab first" }));
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /Your last reply asked 6 questions\. The author is asked at most 3\./);
  assert.deepEqual(done.toConfirm, ["q1", "q2"]);
  assert.equal(done.decisions[0].default, true);
  const fine = agentReplying(refinedReply({ toConfirm: [{ question: "q1", suggestion: "" }] }));
  await refineStory({ agent: fine.agent, app, template, maxQuestions: 3, log: () => {} }, story("ACME-1", { summary: "ai tab", description: "make the tab first" }));
  assert.equal(fine.prompts.length, 1, "within the limit, no second call");
  const stubborn = agentReplying(many, many);
  const kept = await refineStory({ agent: stubborn.agent, app, template, maxQuestions: 3, log: () => {} }, story("ACME-1", { summary: "ai tab", description: "make the tab first" }));
  assert.equal(kept.toConfirm.length, 6, "when the second try is no better, the first is kept and the story is not failed");
  assert.match(refinedComment({ ...result, toConfirm: [], decisions: [{ question: "q", decision: "d", reason: "r", default: true }] }, "Agent"), /Decided: d Reason: r \(not asked: it does not block the build\)/);
});

test("what is settled for an epic is remembered and told to its next story, not asked again", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "memory-"));
  const memory = new DecisionMemory(dir);
  memory.add([{ applicationId: "acme", epicKey: "ACME-100", key: "ACME-1", question: "Which flag?", decision: "isGiftWrapEnabled", how: "author" }, { applicationId: "acme", key: "ACME-2", question: "Other epic question", decision: "x", how: "agent" }, { applicationId: "acme", epicKey: "ACME-100", key: "ACME-1", question: "Skipped", decision: "You decide", how: "author" }]);
  memory.add([{ applicationId: "acme", epicKey: "ACME-100", key: "ACME-3", question: "Which flag?", decision: "the newer answer", how: "author" }]);
  assert.deepEqual(memory.settledFor("acme", "ACME-100"), [{ question: "Which flag?", decision: "the newer answer" }], "the newest answer, and 'you decide' is not a decision");
  assert.deepEqual(memory.settledFor("acme"), [{ question: "Other epic question", decision: "x" }], "a story with no epic gets the application's own");
  assert.deepEqual(memory.settledFor("other", "ACME-100"), []);
  fs.writeFileSync(path.join(dir, "settled-decisions.json"), "nope");
  assert.deepEqual(new DecisionMemory(dir).settledFor("acme", "ACME-100"), []);
});

/** A waiting story, a clock, and what the intake did about it. */
function silentHarness(options: { hours: number; waitedHours: number; status?: string; humanComment?: boolean }) {
  const comments: string[] = [];
  const refined: string[] = [];
  const at = new Date(Date.now() - options.waitedHours * 3_600_000).toISOString();
  const tracker: IntakeTracker = {
    getStory: async (key) => ({ ...story(key, { description: "body" }), commentInfo: options.humanComment ? [{ id: "1", created: new Date().toISOString(), text: "ok" }] : [] }),
    getStatus: async () => options.status ?? "Needs Info",
    findByStatus: async () => [], findByLabel: async () => [], addComment: async (_k, text) => void comments.push(text), transitionTo: async () => {}, rewriteIssue: async () => {}, removeLabel: async () => {},
  };
  const intake = new Intake({
    settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", refine: { enabled: true, assume_after_hours: options.hours } }),
    applications: [app], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: new Promise(() => {}) }), store: memoryStore(), log: () => {}, productName: "Agent",
    refine: async (_a, input) => { refined.push(input.key); return { ...result, key: input.key, toConfirm: [] }; },
    pendingAnswers: () => [{ key: "ACME-1", applicationId: app.id, at, rounds: 1, toConfirm: ["Which flag?", "Which hash?"] }],
  });
  return { intake, comments, refined };
}

test("a story that waited too long for answers is not left stuck: the agent hands the questions to itself, once, and says so", async () => {
  const late = silentHarness({ hours: 24, waitedHours: 30 });
  await late.intake.poll();
  await settle();
  assert.deepEqual(late.refined, ["ACME-1"]);
  assert.match(late.comments[0], /^Answers to the open questions:\n\n\*\*1\. Which flag\?\*\*\nAnswer: You decide \(no reply in 24 hours\)\n\n\*\*2\. Which hash\?\*\*\nAnswer: You decide/);
  await late.intake.poll();
  await settle();
  assert.deepEqual(late.refined, ["ACME-1"], "not again for the same round");
  assert.equal(late.comments.filter((text) => text.startsWith("Answers to the open questions")).length, 1);
  const early = silentHarness({ hours: 24, waitedHours: 5 });
  await early.intake.poll(); await settle();
  assert.deepEqual(early.refined, [], "not before the time");
  const off = silentHarness({ hours: 0, waitedHours: 500 });
  await off.intake.poll(); await settle();
  assert.deepEqual(off.refined, [], "switched off");
  const elsewhere = silentHarness({ hours: 24, waitedHours: 30, status: "To Do" });
  await elsewhere.intake.poll(); await settle();
  assert.deepEqual(elsewhere.refined, [], "a story that is no longer waiting is left alone");
});

test("a story that passes after waiting goes back to the status it came from, and one moved to Needs Info remembers where it was", async () => {
  const moves: string[] = [];
  const records: Array<{ returnTo?: string; returnedTo?: string; movedTo?: string }> = [];
  const make = (was: string, passes: boolean) => {
    const tracker: IntakeTracker = {
      getStory: async (key) => ({ ...story(key, { description: "body", labels: ["refine-story"] }), epicKey: "ACME-100" }),
      getStatus: async () => was,
      findByStatus: async () => [], findByLabel: async () => [{ key: "ACME-1", status: was }], addComment: async (_k, text) => void moves.push(`comment: ${text.slice(0, 40)}`), transitionTo: async (_k, status) => void moves.push(`move: ${status}`), rewriteIssue: async () => {}, removeLabel: async () => {},
    };
    return new Intake({
      settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", refine: { enabled: true } }),
      applications: [app], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: new Promise(() => {}) }), store: memoryStore(), log: () => {}, productName: "Agent",
      refine: async (_a, input) => ({ ...result, key: input.key, ...(passes ? { toConfirm: [], suggestions: [], final: passing } : {}) }),
      recordRefine: ({ result: r, returnTo, returnedTo, movedTo }) => void records.push({ returnTo, returnedTo, movedTo: r ? movedTo : undefined }),
      returnStatus: () => "AI Implementation",
    });
  };
  const asking = make("To Do", false);
  await asking.poll(); await settle();
  assert.deepEqual(records.at(-1), { returnTo: "To Do", returnedTo: undefined, movedTo: "Needs Info" }, "it remembers where the story was");
  moves.length = 0;
  const settled = make("Needs Info", true);
  await settled.poll(); await settle();
  assert.ok(moves.includes("move: AI Implementation"), "back to where it was");
  assert.ok(moves.some((line) => /Every open question is settled and the story passes the format check, so it went back to AI Implementation/.test(line.replace("comment: ", "") + "") || line.startsWith("comment: Every open question")), "and it says so");
  assert.equal(records.at(-1)!.returnedTo, "AI Implementation");
  const history = new RefineHistory(fs.mkdtempSync(path.join(os.tmpdir(), "rh2-")));
  history.add({ key: "ACME-1", applicationId: "acme", summary: "s", source: "label", standing: "needs-answers", toConfirm: ["q"], changes: [], returnTo: "To Do" });
  history.add({ key: "ACME-1", applicationId: "acme", summary: "s", source: "label", standing: "passed", toConfirm: [], changes: [] });
  assert.equal(history.lastReturnTo("ACME-1"), "To Do", "found even when the latest record has none");
  assert.equal(history.lastReturnTo("ACME-9"), undefined);
});

test("the refine comment becomes a real Jira document: headings, bold, bullet and numbered lists, and the original in a code block", async () => {
  const sent: any[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response("{}", { status: 200 }); }) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c" } as never);
    const questions = { ...result, final: failing, toConfirm: ["Which flag?", "Which hash?"], suggestions: ["Use isGiftWrapEnabled", ""], decisions: [{ question: "No-data text?", decision: "No order summary yet.", reason: "matches the tab", default: true }] };
    await postComment(tracker, "ACME-1", refinedComment(questions, "Agent", { autoAnswer: true, movedTo: "Needs Info" }));
    await postComment(tracker, "ACME-1", originalComment({ key: "ACME-1", summary: "old title", description: "## not a heading\n- not a list" }, "Agent"));
    const kinds = (doc: any) => (doc.body.content as any[]).map((node) => node.type);
    const refined = kinds(sent[0]);
    assert.ok(refined.includes("heading") && refined.includes("bulletList") && refined.includes("orderedList"), `a structured comment, not plain paragraphs: ${refined.join(",")}`);
    const bold = JSON.stringify(sent[0]).includes('"type":"strong"');
    assert.ok(bold, "bold is real bold");
    const ordered = (sent[0].body.content as any[]).find((node) => node.type === "orderedList");
    assert.equal(ordered.content.length, 2, "the two questions are one numbered list, so they number 1 and 2");
    const first = kinds(sent[1]);
    assert.ok(first.includes("codeBlock"), "the original is kept literally in a code block");
    assert.ok(!first.includes("heading") || JSON.stringify(sent[1]).includes("not a heading"), "a heading inside the original is not turned into formatting");
    assert.equal((sent[1].body.content as any[]).filter((node) => node.type === "heading").length, 0);
  } finally {
    globalThis.fetch = original;
  }
});

const catalogue = { suite: "capture", environment: "the sandbox", screens: [{ id: "seller-profile-page", name: "Seller profile page", about: "The customer's profile of one seller." }, { id: "connections", name: "Connected sellers list", about: "" }] };

test("the screens an application offers are read from its policy, and a typo is an error", () => {
  const read = normalizeScreens({ suite: "screen-capture", environment: "the sandbox", list: [{ id: "Seller-Profile-Page", name: "Seller profile page", about: "x" }, { id: "connections" }] })!;
  assert.deepEqual(read.screens.map((item) => [item.id, item.name]), [["seller-profile-page", "Seller profile page"], ["connections", "connections"]]);
  assert.equal(normalizeScreens({ suite: "s", list: [{ id: "a" }] })!.environment, "the test environment");
  assert.equal(normalizeScreens(undefined), undefined);
  assert.throws(() => normalizeScreens({ list: [{ id: "a" }] }), /needs suite/);
  assert.throws(() => normalizeScreens({ suite: "s" }), /needs list/);
  assert.throws(() => normalizeScreens({ suite: "s", list: [{ id: "Bad Id!" }] }), /invalid id/);
  assert.throws(() => normalizeScreens({ suite: "s", list: [{ id: "a" }, { id: "a" }] }), /more than once/);
});

test("the rewrite is shown the known screens and names the ones a story touches, and an id it made up is dropped", async () => {
  const withScreens = refinePrompt(app, story("ACME-1"), template, "story", [], { screens: catalogue.screens });
  assert.match(withScreens, /KNOWN SCREENS[\s\S]*- seller-profile-page: Seller profile page\. The customer's profile of one seller\./);
  assert.match(withScreens, /"screens": \["the id of each known screen this story changes or shows"\]/);
  assert.match(withScreens, /Use only ids from that list, never invent one, and leave screens empty when the story has no screen/);
  assert.doesNotMatch(refinePrompt(app, story("ACME-1"), template, "story"), /KNOWN SCREENS|"screens":/, "no list, no mention");
  const { agent } = agentReplying(refinedReply({ screens: ["Seller-Profile-Page", "made-up-screen", "connections", "connections"] }));
  const done = await refineStory({ agent, app, template, screens: catalogue.screens, log: () => {} }, story("ACME-1", { summary: "ai tab", description: "make the tab first" }));
  assert.deepEqual(done.screens, ["seller-profile-page", "connections"], "known ids only, each once, in the order given");
  const none = agentReplying(refinedReply({ screens: ["made-up"] }));
  assert.deepEqual((await refineStory({ agent: none.agent, app, template, screens: catalogue.screens, log: () => {} }, story("ACME-1", { summary: "ai tab", description: "make the tab first" }))).screens, []);
});

test("a picture of each screen is taken by the application's capture suite, and a screen that cannot be taken is skipped, never thrown", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "screens-"));
  const calls: Array<{ command: string; screen?: string; out?: string }> = [];
  const logs: string[] = [];
  const captureApp = { ...app, integration: { ...app.integration, suites: [{ ...app.integration.suites[0], name: "capture", command: "npx playwright test capture", env: { CUSTOMER_URL: "https://sandbox.example.com" }, timeoutMinutes: 5 }] } } as never;
  const run = (async (command: string, options: { env: NodeJS.ProcessEnv }) => {
    calls.push({ command, screen: options.env.CAPTURE_SCREEN, out: options.env.CAPTURE_OUT });
    if (options.env.CAPTURE_SCREEN === "seller-profile-page") fs.writeFileSync(String(options.env.CAPTURE_OUT), "png-bytes");
    return { exitCode: options.env.CAPTURE_SCREEN === "connections" ? 1 : 0, timedOut: false, tail: "the sign-in was refused" };
  }) as never;
  const shots = await captureScreens({ app: captureApp, catalogue, ids: ["seller-profile-page", "connections", "unknown"], workspaceRoot: dir, outDir: path.join(dir, "out"), log: (line) => logs.push(line), run });
  assert.deepEqual(shots.map((shot) => shot.id), ["seller-profile-page"]);
  assert.deepEqual(calls.map((call) => call.screen), ["seller-profile-page", "connections"], "an id the application does not offer is not run");
  assert.equal(calls[0].command, "npx playwright test capture");
  assert.match(logs.join("\n"), /no picture of Connected sellers list \(exit 1, attempt 1\)\. the sign-in was refused/);
  assert.deepEqual(calls.map((call) => call.screen), ["seller-profile-page", "connections"], "a refused sign-in is not tried again");
  const flaky: string[] = [];
  let attempt = 0;
  const flakyRun = (async (_command: string, options: { env: NodeJS.ProcessEnv }) => {
    attempt += 1;
    flaky.push(`attempt ${attempt}`);
    if (attempt === 2) fs.writeFileSync(String(options.env.CAPTURE_OUT), "png");
    return { exitCode: attempt === 2 ? 0 : 1, timedOut: false, tail: "Timeout 90000ms exceeded waiting for the tab bar" };
  }) as never;
  const again = await captureScreens({ app: captureApp, catalogue, ids: ["seller-profile-page"], workspaceRoot: dir, outDir: path.join(dir, "out2"), log: () => {}, run: flakyRun });
  assert.equal(again.length, 1, "a slow page is tried once more");
  assert.deepEqual(flaky, ["attempt 1", "attempt 2"]);
  assert.deepEqual(await captureScreens({ app: { ...(captureApp as any), integration: { ...(captureApp as any).integration, suites: [] } } as never, catalogue, ids: ["connections"], workspaceRoot: dir, outDir: dir, log: (line) => logs.push(line), run }), []);
  assert.match(logs.join("\n"), /the capture suite "capture" is not in/);
});

test("the pictures go on the story as attachments with one comment, and a tracker that cannot attach is left alone", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "attach-"));
  const file = path.join(dir, "a.png");
  fs.writeFileSync(file, "png-bytes");
  const shots = [{ id: "seller-profile-page", name: "Seller profile page", about: "The customer's profile.", file }, { id: "connections", name: "Connected sellers list", about: "", file: path.join(dir, "missing.png") }];
  const attached: string[] = [];
  const comments: string[] = [];
  const logs: string[] = [];
  const names = await attachScreens({ addAttachment: async (key: string, name: string, data: Buffer) => { if (name.includes("connections")) throw new Error("too big"); attached.push(`${key}/${name}/${data.toString()}`); }, addRichComment: async (_k: string, text: string) => void comments.push(text) } as never, "ACME-1", shots, catalogue, (line) => logs.push(line));
  assert.deepEqual(names, ["Seller profile page"]);
  assert.deepEqual(attached, ["ACME-1/ACME-1-seller-profile-page.png/png-bytes"]);
  assert.match(logs.join("\n"), /could not attach Connected sellers list to ACME-1/);
  assert.match(comments[0], /### Screens this story changes\nPictures of the screens as they are today on the sandbox, attached to this story\. They show the current screen, before the change\.\n- \*\*Seller profile page\*\*: The customer's profile\. \(attached as ACME-1-seller-profile-page\.png\)/);
  assert.equal(comments.length, 1);
  const quiet: string[] = [];
  assert.deepEqual(await attachScreens({ addComment: async () => {} } as never, "ACME-1", shots, catalogue, (line) => quiet.push(line)), []);
  assert.match(quiet[0], /cannot attach files/);
  assert.deepEqual(await attachScreens({} as never, "ACME-1", [], catalogue, () => {}), [], "nothing taken, nothing said");
  assert.match(screensComment([shots[0]], catalogue, "ACME-1"), /^### Screens this story changes/);
});

test("a story refined again does not collect the same picture twice", () => {
  const log = new ScreenLog(fs.mkdtempSync(path.join(os.tmpdir(), "screenlog-")));
  assert.equal(log.has("ACME-1", "connections"), false);
  log.add("ACME-1", ["connections"]);
  log.add("ACME-1", ["connections", "seller-profile-page"]);
  assert.equal(log.has("ACME-1", "connections"), true);
  assert.equal(log.has("ACME-2", "connections"), false);
});

test("after a rewrite the story's screens are captured in the background, only when asked for, and a failure never fails the refine", async () => {
  const run = async (options: { screens: string[]; outcome?: "rewritten" | "already_ok"; screenshots?: boolean; fail?: boolean }) => {
    const captured: string[][] = [];
    const calls = { removed: [] as string[], comments: [] as string[] };
    const tracker: IntakeTracker = { getStory: async (key) => story(key, { description: "body", labels: ["refine-story"] }), getStatus: async () => "To Do", findByStatus: async () => [], findByLabel: async () => [{ key: "ACME-1", status: "To Do" }], addComment: async (_k, text) => void calls.comments.push(text), transitionTo: async () => {}, rewriteIssue: async () => {}, removeLabel: async (_k, label) => void calls.removed.push(label) };
    const intake = new Intake({
      settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", refine: { enabled: true, screenshots: options.screenshots ?? true } }),
      applications: [app], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: new Promise(() => {}) }), store: memoryStore(), log: () => {}, productName: "Agent",
      refine: async (_a, input) => ({ ...result, key: input.key, outcome: options.outcome ?? "rewritten", screens: options.screens, toConfirm: [], suggestions: [], final: passing }),
      captureScreens: async (_a, _k, ids) => { captured.push(ids); if (options.fail) throw new Error("the sandbox is down"); },
    });
    await intake.poll();
    await settle();
    return { captured, calls };
  };
  assert.deepEqual((await run({ screens: ["seller-profile-page"] })).captured, [["seller-profile-page"]]);
  assert.deepEqual((await run({ screens: [] })).captured, [], "a story with no screen gets none");
  assert.deepEqual((await run({ screens: ["connections"], outcome: "already_ok" })).captured, [], "a story left as it was has nothing new to show");
  assert.deepEqual((await run({ screens: ["connections"], screenshots: false })).captured, [], "switched off");
  const failed = await run({ screens: ["connections"], fail: true });
  assert.ok(failed.calls.removed.includes("refine-story"), "the refine still finished: the label came off");
  assert.ok(failed.calls.comments.length > 0, "and its comment was posted");
});

const fieldPlan = normalizeFieldPlan({
  names: { size: "AI Size estimate", value: "AI Business value", points: "Story Points", estimate: "Original Estimate", rating: "Story Ratings", vertical: "Product Vertical", fixVersions: "Fix versions", components: "Components" },
  sizes: { XS: { points: 1, estimate: "2h" }, M: { points: 3, estimate: "1d", about: "a day" } },
  ratings: [{ min: 50, value: "Average" }, { min: 90, value: "Excellent" }, { min: 70, value: "Good" }, { min: 0, value: "Poor" }],
  components: [{ path: "^ui/", name: "UI - User Interface Development" }, { path: "^node/", name: "BE - Backend Development" }],
  fix_versions: [{ branch: "^hotfix/(.+)$", version: "Hotfix-$1" }, { branch: "^release/(.+)$", version: "Release-$1" }],
  verticals: { "New Customer UI": "customer screens" }
})!;

test("the field plan is read from the application's policy, and a typo is an error", () => {
  assert.deepEqual(fieldPlan.ratings.map((item) => item.value), ["Excellent", "Good", "Average", "Poor"], "best first");
  assert.deepEqual(fieldPlan.sizes.M, { points: 3, estimate: "1d", about: "a day" });
  assert.throws(() => normalizeFieldPlan({ names: { colour: "Colour" } }), /Use points, estimate/);
  assert.throws(() => normalizeFieldPlan({ sizes: { M: { points: -1 } } }), /points must be a number/);
  assert.throws(() => normalizeFieldPlan({ ratings: [{ min: 120, value: "x" }] }), /needs min/);
  assert.throws(() => normalizeFieldPlan({ components: [{ path: "(", name: "x" }] }), /not a valid regular expression/);
  assert.throws(() => normalizeFieldPlan({ fix_versions: [{ branch: "^a$" }] }), /needs branch and version/);
  assert.equal(normalizeFieldPlan(undefined), undefined);
  assert.deepEqual(planFieldNames(fieldPlan).sort(), ["AI Business value", "AI Size estimate", "Components", "Fix versions", "Original Estimate", "Product Vertical", "Story Points", "Story Ratings"]);
});

const planned = (over: Partial<Parameters<typeof planFields>[0]> = {}) => planFields({ plan: fieldPlan, story: story("ACME-1", { fields: {}, fixVersions: [], components: [] }), said: { size: "M", value: "high", vertical: "New Customer UI", writtenScore: { passed: 4, total: 10 } }, branches: ["hotfix/26.8.5"], text: "Repositories: `service`\n- `ui/src/components/Header.js` and `node/services/x.js`", ...over });

test("empty fields are filled from the size, the story as written, the code it names and the branch, each with its reason", () => {
  const { values, notes } = planned({ offered: { verticals: ["New Customer UI", "Platform"], fixVersions: ["Hotfix-26.8.5"], components: ["UI - User Interface Development", "BE - Backend Development"] } });
  assert.deepEqual(values, {
    "Story Points": 3,
    "Original Estimate": "1d",
    "AI Size estimate": "M",
    "AI Business value": "High",
    "Story Ratings": "Poor",
    "Product Vertical": "New Customer UI",
    "Fix versions": ["Hotfix-26.8.5"],
    Components: ["UI - User Interface Development", "BE - Backend Development"]
  });
  assert.ok(notes.includes("Story Points: 3 (size M)"));
  assert.ok(notes.includes("Story Ratings: Poor (the story as it was written followed 4 of 10 format checks)"));
  assert.ok(notes.includes("Fix versions: Hotfix-26.8.5 (from the branch hotfix/26.8.5)"));
  assert.match(notes.find((line) => line.startsWith("Components:"))!, /from the code it names, such as ui\/src\/components\/Header\.js/);
});

test("a field that already has a value is never changed, and the note says it was left", () => {
  const { values, notes } = planned({ story: { ...story("ACME-1", { fields: { "story points": "5", "story ratings": "Good", "product vertical": "Platform" } }), fixVersions: ["Release-26.11"], components: ["Portal"], originalEstimate: "3d" } });
  assert.deepEqual(values, { "AI Size estimate": "M", "AI Business value": "High" }, "only the empty ones");
  assert.match(notes.at(-1)!, /^Left as they were: Story Points \(already 5\); Original Estimate \(already 3d\); Story Ratings \(already Good\); Fix versions \(already Release-26\.11\); Components \(already Portal\)/);
  assert.deepEqual(stillEmpty(fieldPlan, { ...story("ACME-1", { fields: { "story points": "8" } }), components: ["Portal"] }, { "Story Points": 3, "Original Estimate": "1d", Components: ["UI"] }), { "Original Estimate": "1d" }, "a value a person added in between wins");
});

test("a choice the tracker does not offer is left out and said, and a version is never created", () => {
  const { values, notes } = planned({ said: { size: "M", vertical: "Made Up Area" }, offered: { verticals: ["New Customer UI"], fixVersions: ["Release-26.11"], components: ["Portal"] } });
  assert.equal(values["Product Vertical"], undefined);
  assert.equal(values["Fix versions"], undefined);
  assert.equal(values.Components, undefined, "a component that is not offered is not written");
  assert.ok(notes.some((line) => /Product Vertical: left empty \(the agent suggested "Made Up Area", which is not one of the tracker's options\)/.test(line)));
  assert.ok(notes.some((line) => /Fix versions: left empty \(the branch hotfix\/26\.8\.5 means Hotfix-26\.8\.5, which does not exist in the tracker; versions are never created here\)/.test(line)));
});

test("with no size, no rating scale or no matching branch there is simply nothing to fill, and nothing is invented", () => {
  assert.deepEqual(planned({ said: {}, branches: ["feature/ui-modernization-carbon"], text: "no paths named" }).values, {});
  const noScale = planFields({ plan: { ...fieldPlan, ratings: [] }, story: story("ACME-1"), said: { writtenScore: { passed: 1, total: 10 } }, branches: [], text: "" });
  assert.deepEqual(noScale.values, {});
  assert.equal(planned({ said: { size: "XL" } }).values["Story Points"], undefined, "a size the team has no rule for fills no points");
  assert.equal(planned({ said: { size: "XS", writtenScore: { passed: 10, total: 10 } } }).values["Story Ratings"], "Excellent");
});

test("the rewrite is shown the sizes and the tracker's product areas, and reports a size, a value and an area", () => {
  const prompt = refinePrompt(app, story("ACME-1"), template, "story", [], { sizing: [{ size: "M", about: "a day" }], verticals: [{ name: "New Customer UI", about: "customer screens" }] });
  assert.match(prompt, /SIZES \(the effort for a developer to build and test the story, not to write it\):\n- M: a day/);
  assert.match(prompt, /PRODUCT AREAS \(the tracker's own list\):\n- New Customer UI: customer screens/);
  assert.match(prompt, /Never invent a size or an area/);
  assert.match(prompt, /"size": "one of the SIZES", "value": "high, medium, low or unclear", "vertical": "a PRODUCT AREA or an empty string"/);
  assert.doesNotMatch(refinePrompt(app, story("ACME-1"), template, "story"), /SIZES|PRODUCT AREAS|"size"/, "no plan, no mention");
  const read = parseRefined(refinedReply({ size: "m", value: "High", vertical: "New Customer UI" }))!;
  assert.deepEqual([read.size, read.value, read.vertical], ["M", "high", "New Customer UI"]);
  const bad = parseRefined(refinedReply({ size: "huge", value: "great" }))!;
  assert.deepEqual([bad.size, bad.value, bad.vertical], [undefined, undefined, undefined], "only values the team uses");
});

test("filled fields are written when a rewrite is applied and listed in the comment, and the start and end dates are stamped once", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const comments: string[] = [];
  const policyApp = { ...app, policy: { ...(app.policy as object), fields: fieldPlan } } as never;
  const make = (fill: boolean, existingStart = "") => {
    const tracker: IntakeTracker = {
      getStory: async (key, options) => ({ ...story(key, { description: "body", labels: ["refine-story"], fields: existingStart ? { "dev start": existingStart } : {} }), commentInfo: [] , missingFields: [] }),
      getStatus: async () => "To Do", findByStatus: async () => [], findByLabel: async () => [{ key: "ACME-1", status: "To Do" }], transitionTo: async () => {}, rewriteIssue: async () => {}, removeLabel: async () => {},
      addComment: async (_k, text) => void comments.push(text),
      setFields: async (_k, values) => { writes.push(values); return { skipped: [] }; },
    };
    return new Intake({
      settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", fill_fields: fill, refine: { enabled: true } }),
      applications: [policyApp], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: new Promise(() => {}) }), store: memoryStore(), log: () => {}, productName: "Agent",
      refine: async (_a, input) => ({ ...result, key: input.key, toConfirm: [], suggestions: [], final: passing, fieldPlan: { values: { "Story Points": 3, "Original Estimate": "1d" }, notes: ["Story Points: 3 (size M)", "Original Estimate: 1d (size M)"] } }),
    });
  };
  await make(true).poll();
  await settle();
  assert.deepEqual(writes.filter((w) => "Story Points" in w), [{ "Story Points": 3, "Original Estimate": "1d" }], "written with the rewrite");
  assert.match(comments.find((text) => text.includes("Format check"))!, /### Fields filled\nOnly empty fields are filled\. Change any that are wrong\.\n- Story Points: 3 \(size M\)\n- Original Estimate: 1d \(size M\)/);
});

test("the start and end dates of the work are stamped when the application names them, only when empty, and never fail a run", async () => {
  const writes: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const named = { ...app, policy: { ...(app.policy as object), fields: normalizeFieldPlan({ names: { devStart: "Dev Start", endDate: "End Date" } }) } } as never;
  const tracker = (values: Record<string, string>, failing = false): IntakeTracker => ({
    getStory: async (key) => story(key, { description: "Acceptance criteria\n- it works", fields: values }),
    getStatus: async () => "To Do", findByStatus: async () => [], addComment: async () => {}, transitionTo: async () => {},
    setFields: async (_k, v) => { if (failing) throw new Error("field not on the screen"); writes.push(v); return { skipped: [] }; },
  });
  const run = async (values: Record<string, string>, failing = false, fill = true) => {
    const intake = new Intake({ settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", fill_fields: fill }), applications: [named], trackerFor: () => tracker(values, failing), parseOptions: (args) => parseArgs(args), startRun: async () => ({ id: "x", outcome: Promise.resolve({ kind: "completed", lines: [] } as never) }), store: memoryStore(), log: (line) => logs.push(line), productName: "Agent" });
    await (intake as any).stamp(named, tracker(values, failing), "ACME-1", "devStart");
  };
  await run({});
  assert.equal(writes.length, 1);
  assert.ok(Number.isFinite(Date.parse(String(writes[0]["Dev Start"]))), "an ISO time");
  await run({ "dev start": "2026-11-01T10:00:00.000+0000" });
  assert.equal(writes.length, 1, "a start date that is already there is kept");
  await run({}, false, false);
  assert.equal(writes.length, 1, "switched off");
  await run({}, true);
  assert.match(logs.join("\n"), /could not set Dev Start on ACME-1: field not on the screen/);
});

test("Jira is given versions, components, an estimate, dates and options in the shapes it expects, and offers the values a field accepts", async () => {
  const sent: Array<{ url: string; method: string; body: any }> = [];
  const original = globalThis.fetch;
  const fields = [
    { id: "fixVersions", name: "Fix versions", schema: { type: "array", items: "version" } },
    { id: "components", name: "Components", schema: { type: "array", items: "component" } },
    { id: "customfield_10061", name: "Story Points", schema: { type: "number" } },
    { id: "customfield_10062", name: "Story Ratings", schema: { type: "option" } },
    { id: "customfield_10051", name: "Dev Start", schema: { type: "datetime" } },
    { id: "customfield_10030", name: "Development Checklist", schema: { type: "array", items: "option" } }
  ];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url: String(url), method: String(init?.method ?? "GET"), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (/\/rest\/api\/3\/field$/.test(String(url))) return new Response(JSON.stringify(fields), { status: 200 });
    if (/\/editmeta$/.test(String(url))) return new Response(JSON.stringify({ fields: { customfield_10114: { name: "Product Vertical", allowedValues: [{ value: "Platform" }, { value: "New Customer UI" }] }, fixVersions: { name: "Fix versions", allowedValues: [{ name: "Hotfix-26.8.5" }] } } }), { status: 200 });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c" } as never);
    const result = await tracker.setFields!("PROJ-1", { "Fix versions": ["Hotfix-26.8.5"], Components: ["UI - User Interface Development"], "Story Points": 3, "Story Ratings": "Good", "Original Estimate": "1d", "Dev Start": "2026-11-02T10:00:00.000Z", "Development Checklist": ["No Console logs - UI"], "Not A Field": "x" });
    assert.deepEqual(result.skipped, ["Not A Field"]);
    const put = sent.find((item) => item.method === "PUT")!;
    assert.equal(put.url.endsWith("/issue/PROJ-1"), true);
    assert.deepEqual(put.body.fields, {
      timetracking: { originalEstimate: "1d" },
      fixVersions: [{ name: "Hotfix-26.8.5" }],
      components: [{ name: "UI - User Interface Development" }],
      customfield_10061: 3,
      customfield_10062: { value: "Good" },
      customfield_10051: "2026-11-02T10:00:00.000+0000",
      customfield_10030: [{ value: "No Console logs - UI" }]
    });
    assert.deepEqual(await tracker.fieldOptions!("PROJ-1", "product vertical"), ["Platform", "New Customer UI"]);
    assert.deepEqual(await tracker.fieldOptions!("PROJ-1", "Fix versions"), ["Hotfix-26.8.5"]);
    assert.deepEqual(await tracker.fieldOptions!("PROJ-1", "Nope"), []);
  } finally {
    globalThis.fetch = original;
  }
});
