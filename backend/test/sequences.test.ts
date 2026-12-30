import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { Sequences, type Sequence, type SequenceDeps, type StoryRun } from "../src/features/sequences/index.js";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { sequenceRoutes } from "../src/interfaces/server/routes/sequences.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { loadState } from "../src/pipeline/core/state.js";
import type { ScmProvider } from "../src/connectors/scm/types.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

/** Runs that end when the test says so. */
function world(stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "sequences-"))) {
  const runs = new Map<string, StoryRun>();
  const active = new Map<string, (reason?: string) => void>();
  const starts: Array<[string, string]> = [];
  const merged = new Set<string>();
  const stamp = (offset = 0) => new Date(Date.now() + offset).toISOString();
  const given: SequenceDeps = {
    stateDir,
    start: async (_sequence, key, from) => {
      starts.push([key, from]);
      return { ended: new Promise((resolve) => active.set(key, resolve)) };
    },
    isActive: (key) => active.has(key),
    runOf: (key) => runs.get(key),
    merged: async (_sequence, key) => merged.has(key),
    log: () => {},
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const end = async (key: string, run: Partial<StoryRun> = {}, reason?: string) => {
    const done = active.get(key)!;
    active.delete(key);
    runs.set(key, { finished: !reason && !run.stoppedFor, branch: key, pullRequests: [`pr/${key}`], updatedAt: stamp(reason ? -1000 : 0), ...run });
    done(reason);
    await settle();
  };
  return { stateDir, given, sequences: new Sequences(given), runs, active, starts, merged, stamp, settle, end };
}
const ask = (keys: string[], more: Partial<Sequence> = {}) => ({ keys, stack: true, body: {}, ...more });

test("stories run one at a time in the order given, each from the branch of the one before", async () => {
  const w = world();
  const { id } = w.sequences.add(ask(["S-3", "S-1", "S-2"]));
  await w.settle();
  assert.deepEqual(w.starts, [["S-3", ""]]);
  await w.sequences.tick();
  assert.equal(w.starts.length, 1, "nothing else starts while one is running");
  await w.end("S-3");
  assert.deepEqual(w.starts.at(-1), ["S-1", "S-3"]);
  w.merged.add("S-1");
  await w.end("S-1");
  assert.deepEqual(w.starts.at(-1), ["S-2", ""], "a merged story is already in the base");
  await w.end("S-2");
  assert.equal(w.sequences.get(id)!.state, "finished");
});

test("without stacking each story starts from the base, and a story with no pull request is not built on", async () => {
  const w = world();
  w.sequences.add(ask(["S-1", "S-2"], { stack: false }));
  await w.settle();
  await w.end("S-1");
  assert.deepEqual(w.starts, [["S-1", ""], ["S-2", ""]]);

  const other = world();
  other.sequences.add(ask(["S-1", "S-2", "S-3"]));
  await other.settle();
  await other.end("S-1");
  await other.end("S-2", { pullRequests: [] });
  assert.deepEqual(other.starts.at(-1), ["S-3", "S-1"]);
});

test("a story that fails or waits holds the rest back until it is finished or skipped", async () => {
  const w = world();
  const sequence = w.sequences.add(ask(["S-1", "S-2", "S-3"]));
  await w.settle();
  await w.end("S-1", {}, "no such issue");
  assert.deepEqual(w.sequences.steps(sequence).map((step) => [step.status, step.reason]), [["stuck", "no such issue"], ["waiting", undefined], ["waiting", undefined]]);
  await w.sequences.tick();
  assert.equal(w.starts.length, 1, "a failed story is not started over and over");

  // A person resumes the run from its own page, and it finishes.
  w.runs.set("S-1", { finished: true, branch: "S-1", pullRequests: ["pr/S-1"], updatedAt: w.stamp(1000) });
  await w.sequences.tick();
  assert.deepEqual(w.starts.at(-1), ["S-2", "S-1"]);
  await w.end("S-2", { stoppedFor: "waiting for approval to open the pull request", pullRequests: [] });
  await w.sequences.tick();
  assert.equal(w.starts.length, 2);
  w.sequences.act(sequence.id, "skip", "S-2");
  await w.settle();
  assert.deepEqual(w.starts.at(-1), ["S-3", "S-1"], "built on the last story that was finished");
  assert.throws(() => w.sequences.act(sequence.id, "skip", "S-3"), /cannot be skipped/);
});

test("a sequence waits for its time, and can be paused and stopped", async () => {
  const w = world();
  const later = w.sequences.add(ask(["S-1", "S-2"], { startAt: w.stamp(3_600_000) }));
  await w.settle();
  assert.equal(w.starts.length, 0);
  assert.throws(() => w.sequences.add(ask(["S-2"])), /S-2 is already in a sequence/);
  await w.sequences.tick(new Date(Date.now() + 3_700_000));
  assert.equal(w.starts.length, 1);
  w.sequences.act(later.id, "pause");
  await w.end("S-1");
  assert.equal(w.starts.length, 1);
  w.sequences.act(later.id, "stop");
  assert.throws(() => w.sequences.act(later.id, "resume"), /stopped/);
});

test("a restart continues the story it interrupted, once, and keeps its place", async () => {
  const w = world();
  w.sequences.add(ask(["S-1", "S-2"]));
  await w.settle();
  await w.end("S-1");
  assert.equal(w.starts.length, 2);
  // The process ends while S-2 is running: its run is saved, unfinished, with no error.
  const next = world(w.stateDir);
  next.runs.set("S-1", w.runs.get("S-1")!);
  next.runs.set("S-2", { finished: false, branch: "S-2", pullRequests: [], updatedAt: w.stamp() });
  await next.sequences.tick();
  assert.deepEqual(next.starts, [["S-2", "S-1"]]);
  await next.end("S-2", { finished: false, pullRequests: [] });
  await next.sequences.tick();
  assert.equal(next.starts.length, 1);
});

test("the console sees only a person's own sequences, and a bad request is refused when it is made", async () => {
  const w = world();
  let answer: any;
  const call = async (method: string, pathname: string, body: object = {}, id = "ada@acme.test") => {
    const ctx = { send: (_: unknown, status: number, payload: object) => void (answer = { status, ...payload }), readBody: async () => body, principalOf: () => ({ id, admin: false }), sequences: w.sequences, checkRun: (run: any) => parseArgs(String(run.stories).split(",").concat(run.planOnly ? ["--plan-only"] : [])) } as never;
    assert.equal(await sequenceRoutes(ctx, { method } as never, {} as never, new URL(`http://x${pathname}`)), true);
    return answer;
  };
  const made = await call("POST", "/api/sequences", { stories: "ACME-1,ACME-2", only: "pr-only", notes: "private", order: "parallel" });
  assert.equal(made.status, 201);
  assert.equal(made.only, "pr-only");
  assert.ok(!JSON.stringify(made).includes("private"));
  assert.equal(w.sequences.get(made.id)!.body.order, "sequence");
  assert.equal((await call("GET", "/api/sequences")).sequences.length, 1);
  assert.equal((await call("GET", "/api/sequences", {}, "bob@acme.test")).sequences.length, 0);
  await assert.rejects(call("POST", `/api/sequences/${made.id}/stop`, {}, "bob@acme.test"), /No such sequence/);
  await assert.rejects(call("POST", "/api/sequences", { stories: "ACME-5", planOnly: true }), /already in the tracker/);
  assert.equal((await call("POST", `/api/sequences/${made.id}/pause`)).state, "paused");
});

const developed = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "filesChanged": ["src/role.ts"], "implementationSummary": "Show the admin role",
  "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-1" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nAdmin role is shown." }] }
\`\`\``;

test("a pull-request-only run opens the pull request and writes nothing to the tracker; leaving out only comments keeps the rest", async () => {
  const scm = {
    id: "bitbucket", label: "Bitbucket", location: "", requestNoun: "pull request", credentialHint: "",
    canOpenPullRequests: () => true, newPullRequestUrl: () => "",
    openPullRequest: async () => ({ url: "https://bitbucket.org/acme-team/core-api/pull-requests/7", existing: false }),
  } as unknown as ScmProvider;
  const run = async (flags: string[]) => {
    const { config, cleanup } = workspaceConfig();
    const writes: string[] = [];
    const base = fakeTracker(story("ACME-1", { summary: "Show roles", description: "Acceptance criteria\n- Admin role is shown", subtasks: stageSubtasks() }));
    const note = (name: string) => async () => void writes.push(name);
    const tracker = { ...base, addComment: note("comment"), addRichComment: note("comment"), transitionTo: note("status"), createSubtask: async () => { writes.push("subtask"); return { key: "ACME-9" }; }, updateDescription: note("description"), setFields: async () => { writes.push("fields"); return { skipped: [] }; }, upsertProgress: async () => { writes.push("comment"); return "1"; } } as never;
    const agent = fakeAgent({ launch: async () => ({ agentId: "a", runId: "r" }), followUp: async (agentId) => ({ agentId, runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: developed }) });
    const workflowConfig = { ...config.workflowConfig, tracker: { ...config.workflowConfig.tracker, add_comments: true, live_progress: true, update_status: true } };
    try {
      await runOrchestrator(parseArgs(["ACME-1", "--approve-all", ...flags]), deps({ ...config, workflowConfig } as never, { tracker, agent, scmFor: () => scm }));
      return { state: loadState(config.paths.stateDir, "ACME-1")!, writes: new Set(writes) };
    } finally {
      cleanup();
    }
  };
  const quick = await run(["--only=pr-only"]);
  assert.ok(quick.state.pullRequests[0].url);
  assert.deepEqual(quick.state.plannedPhases, ["development", "gate_pr", "pull_request"]);
  assert.deepEqual([...quick.writes], []);

  const skip = "--skip=impact-analysis,developer-testing,integration-testing";
  assert.ok((await run([skip])).writes.has("comment"));
  const quiet = await run([`${skip},tracker-comments`]);
  assert.ok(!quiet.writes.has("comment"));
  assert.ok(quiet.writes.has("status"));
});
