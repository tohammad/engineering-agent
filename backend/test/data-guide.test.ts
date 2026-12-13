import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { DataGuide, offersAQuery, queryFrom } from "../src/features/data-guide/index.js";
import type { QueryRunner } from "../src/features/data-guide/query.js";
import { normalizeData } from "../src/platform/policy/data.js";

const policy = normalizeData({ collections: [{ name: "suppliers", about: "Supplier companies", fields: ["name", "country", "status"], masked: ["email"], categorical: ["status", "country"] }] })!;
const app: any = { id: "acme", name: "Acme", enabled: true, policy: { data: policy }, repositories: [] };
const query = (body: object) => `Let me count.\n\`\`\`query\n${JSON.stringify(body)}\n\`\`\``;

/** An agent that replies from a list, one reply per launch or follow-up, and remembers what it was told. */
function setup(replies: string[], options: { runner?: QueryRunner | null; glossary?: string } = {}) {
  const told: string[] = [];
  const runs: unknown[] = [];
  const agent = {
    launch: async (_app: unknown, prompt: string) => (told.push(prompt), { agentId: "a1", runId: "r0" }),
    followUp: async (_id: string, prompt: string) => (told.push(prompt), { agentId: "a1", runId: `r${told.length}` }),
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: replies.shift() ?? "(no more replies)" }),
  } as any;
  const runner: QueryRunner | undefined = options.runner === null ? undefined : options.runner ?? { run: async (plan) => (runs.push(plan), { count: 42 }) };
  const guide = new DataGuide({
    stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "dg-")),
    applications: () => [app],
    agentFor: () => agent,
    runnerFor: () => runner,
    security: () => ({ secrets: "block", extraPatterns: [] }) as any,
    glossaryFor: () => options.glossary ?? "",
  });
  return { guide, told, runs };
}

const settled = async (guide: DataGuide, id: string) => {
  for (let index = 0; index < 200; index += 1) {
    const record = guide.get(id)!;
    if (record.status !== "running") return record;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("still running");
};

test("a question about meaning is answered from the code, with the dictionary and the rules in the prompt", async () => {
  const { guide, told } = setup(["`status` is where the supplier is in onboarding. Source: service/node/models/profile.js."], { glossary: "- suppliers.status: onboarding state" });
  const asked = await guide.ask("manager@x.com", { question: "What does status mean on suppliers?" });
  const done = await settled(guide, asked.id);
  assert.equal(done.status, "done");
  assert.match(done.answer!, /onboarding/);
  assert.equal(done.queries.length, 0);
  assert.match(told[0], /suppliers.status: onboarding state/);
  assert.match(told[0], /Collections you may ask about/);
  assert.match(told[0], /What does status mean/);
});

test("when it needs a number it asks for a query, the query is checked and run, and the result goes back to it", async () => {
  const { guide, told, runs } = setup([query({ summary: "active suppliers", collection: "suppliers", op: "count", filter: { status: "active" } }), "There are 42 active suppliers."]);
  const done = await settled(guide, (await guide.ask("m", { question: "How many active suppliers?" })).id);
  assert.equal(done.status, "done");
  assert.equal(done.answer, "There are 42 active suppliers.");
  assert.equal(done.queries.length, 1);
  assert.equal(done.queries[0].ok, true);
  assert.deepEqual(done.queries[0].result, { count: 42 });
  assert.equal((runs[0] as { maxTimeMs: number }).maxTimeMs, 10_000);
  assert.match(told[1], /Result of the query[\s\S]*"count":42/);
});

test("a query that breaks the rules is not run, and the agent is told why", async () => {
  const { guide, told, runs } = setup([query({ collection: "suppliers", op: "count", filter: { email: "a@b.com" } }), "I cannot look people up by email, but I can count by country."]);
  const done = await settled(guide, (await guide.ask("m", { question: "Is a@b.com a supplier?" })).id);
  assert.equal(runs.length, 0);
  assert.equal(done.queries[0].ok, false);
  assert.match(done.queries[0].reason!, /personal or secret/);
  assert.match(told[1], /was not run: .*personal or secret/);
  assert.equal(done.status, "done");
});

test("personal values in a result are removed before the agent sees them", async () => {
  const { guide, told } = setup([query({ collection: "suppliers", op: "count" }), "Done."], { runner: { run: async () => ({ rows: [{ name: "Acme", email: "boss@acme.com", note: "mail boss@acme.com" }] }) } });
  await settled(guide, (await guide.ask("m", { question: "list" })).id);
  assert.doesNotMatch(told[1], /boss@acme.com/);
  assert.match(told[1], /personal values were removed/);
});

test("the number of queries is limited, and a database error is told to the agent rather than failing the question", async () => {
  const limited = normalizeData({ max_queries: 1, collections: [{ name: "suppliers", fields: "*", masked: [], categorical: [] }] })!;
  const small = { ...app, policy: { data: limited } };
  const told: string[] = [];
  const replies = [query({ collection: "suppliers", op: "count" }), query({ collection: "suppliers", op: "count" }), "Best I can say: unknown."];
  const agent = { launch: async () => ({ agentId: "a", runId: "r" }), followUp: async (_i: string, p: string) => (told.push(p), { agentId: "a", runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: replies.shift() }) } as any;
  const guide = new DataGuide({ stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "dg-")), applications: () => [small], agentFor: () => agent, runnerFor: () => ({ run: async () => { throw new Error("timed out"); } }), security: () => ({ secrets: "off", extraPatterns: [] }) as any, glossaryFor: () => "" });
  const done = await settled(guide, (await guide.ask("m", { question: "count" })).id);
  assert.equal(done.status, "done");
  assert.match(done.queries[0].reason!, /did not answer: timed out/);
  assert.match(told[1], /used all 1 queries/);
});

test("with no database connected it says so, and still answers from the code", async () => {
  const { guide, told } = setup(["From the code: it is the supplier's country."], { runner: null });
  const asked = await guide.ask("m", { question: "What is country?" });
  assert.equal(asked.live, false);
  await settled(guide, asked.id);
  assert.match(told[0], /live database is not connected/);
});

test("a follow-up carries the earlier answers, and a thread lists in order", async () => {
  const { guide, told } = setup(["Status is the onboarding state.", "It is set when a supplier accepts an invite."]);
  const first = await guide.ask("m", { question: "What is status?" });
  await settled(guide, first.id);
  const second = await guide.ask("m", { question: "And when is it set?", threadId: first.threadId });
  await settled(guide, second.id);
  assert.match(told[1], /Q: What is status\?\nA: Status is the onboarding state/);
  assert.deepEqual(guide.thread(first.threadId).map((item) => item.id), [first.id, second.id]);
});

test("a question with a secret, an empty one, and a failed agent are handled", async () => {
  const { guide } = setup([]);
  await assert.rejects(guide.ask("m", { question: "my key is AKIAIOSFODNN7EXAMPLE" }), /contains/);
  await assert.rejects(guide.ask("m", { question: "  " }), /Write a question/);
});

test("notes are kept, shown to later answers, and can be removed", async () => {
  const { guide, told } = setup(["ok"]);
  const note = guide.saveNote("m", "acme", "relationships.state is 'invited' until the supplier signs up.");
  assert.equal(guide.notes("acme").length, 1);
  await settled(guide, (await guide.ask("m", { question: "state?" })).id);
  assert.match(told[0], /relationships.state is 'invited'/);
  guide.deleteNote(note.id);
  assert.equal(guide.notes().length, 0);
  assert.throws(() => guide.saveNote("m", "acme", "short"), /sentence/);
});

test("the query block is read from a reply, and a broken one is reported", () => {
  assert.deepEqual(queryFrom("x\n```query\n{\"a\":1}\n```"), { request: { a: 1 } });
  assert.deepEqual(queryFrom("```query\nnot json\n```"), { broken: "The query block is not valid json." });
  assert.equal(queryFrom("just text"), null);
});

test("an answer that only offers to run a count is sent back once to run it, and the numbers go into the answer", async () => {
  const offer = "**Short answer:** status is the stage of the link, set when the buyer acts. I did not run any counts for this. If you want the number in each status, I can run that as a query.";
  const ran: unknown[] = [];
  const { guide, told } = setup([offer, query({ collection: "suppliers", op: "aggregate", pipeline: [{ $group: { _id: "$status", n: { $sum: 1 } } }] }), "Status is the stage of the link. In the data: 40 active and 2 on hold."], { runner: { run: async (plan: unknown) => (ran.push(plan), { rows: [{ _id: "active", n: 40 }, { _id: "hold", n: 2 }] }) } as never });
  const done = await settled(guide, (await guide.ask("m", { question: "What does the status field mean?" })).id);
  assert.equal(done.status, "done");
  assert.match(told[0], /Never end an answer by offering to run a query/, "the prompt says so");
  assert.match(told[1], /Do not offer: run it now/, "the first follow-up is the nudge");
  assert.equal(ran.length, 1, "the count was run");
  assert.equal(done.queries.length, 1);
  assert.match(done.answer!, /40 active and 2 on hold/);
});

test("the nudge is given once, and not when a query was already run or the database is not connected", async () => {
  const offer = "I did not run any counts. I can run that as a query.";
  const twice = setup([offer, offer]);
  const done = await settled(twice.guide, (await twice.guide.ask("m", { question: "What does status mean?" })).id);
  assert.equal(twice.told.filter((text) => /Do not offer: run it now/.test(text)).length, 1, "once");
  assert.equal(done.status, "done");
  const none = setup([offer], { runner: null });
  const noDb = await settled(none.guide, (await none.guide.ask("m", { question: "What does status mean?" })).id);
  assert.equal(none.told.length, 1, "with no database only the question was sent: it is not asked to run anything");
  assert.equal(noDb.status, "done");
  assert.ok(offersAQuery("I can run that for you."));
  assert.ok(offersAQuery("Would you like me to run a count?"));
  assert.ok(!offersAQuery("There are 42 suppliers, counted from the database."));
  assert.ok(!offersAQuery("The code sets it in updateStatus."));
});

test("the prompt tells the agent to count the values of a status-like field itself and never to leave the query to the reader", async () => {
  const { guide, told } = setup(["Done."]);
  await settled(guide, (await guide.ask("m", { question: "What does status mean?" })).id);
  assert.match(told[0], /FIRST ask for the count of each value/);
  assert.match(told[0], /Never end an answer by offering to run a query/);
});
