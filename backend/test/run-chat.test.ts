import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { addGuidance, buildChatPrompt, describeStatus, discussRun, noteFrom } from "../src/features/run-chat/chat.js";
import { fileRunChatStore, memoryRunChatStore } from "../src/features/run-chat/store.js";
import { impactAnalysisFile } from "../src/platform/config/paths.js";
import { emptyState } from "../src/pipeline/core/state.js";
import { fakeAgent, testConfig } from "./helpers.js";

const config = testConfig();
const app = config.applications[0];

const waitingAtGate = () => {
  const state = emptyState("ACME-1", app.id);
  state.plannedPhases = ["impact_analysis", "gate_implementation", "development", "pull_request"];
  state.completedPhases = ["impact_analysis"];
  state.pendingGate = "gate_implementation";
  state.branch = "ACME-1-feature";
  return state;
};

test("the status says where the run is, in words", () => {
  assert.match(describeStatus(waitingAtGate()), /Stages done: impact_analysis\. It is stopped at the implementation approval/);
  const going = waitingAtGate();
  going.pendingGate = undefined;
  going.activePhase = "development";
  assert.match(describeStatus(going), /working on development now/);
});

test("the agent is given the plan, the notes, the conversation and the files, and told to change nothing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-chat-"));
  try {
    const cfg = { ...config, paths: { ...config.paths, outputs: { ...config.paths.outputs, impactAnalysis: dir } } };
    fs.writeFileSync(impactAnalysisFile(cfg.paths, "ACME-1"), "PLAN: add a role column to the users table");
    const state = waitingAtGate();
    state.brief = { notes: "Use the existing audit helper", attachments: [], files: [] };
    const prompt = buildChatPrompt({ config: cfg, state, text: "Why a new column?", files: [{ name: "mock.png", path: "/x/mock.png" }], thread: [{ id: "1", at: "", by: "a", text: "Is it safe?", files: [], status: "done", answer: "Yes, it is additive." }], workspace: "/ws" });
    assert.match(prompt, /PLAN: add a role column/);
    assert.match(prompt, /Use the existing audit helper/);
    assert.match(prompt, /Person: Is it safe\?\nYou: Yes, it is additive\./);
    assert.match(prompt, /mock\.png: \/x\/mock\.png/);
    assert.match(prompt, /You change NOTHING/);
    assert.match(prompt, /waiting for a person/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a message is answered by a read-only agent that can see the attached files, and the answer is kept", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-chat-"));
  try {
    const shot = path.join(dir, "mock.png");
    fs.writeFileSync(shot, "png");
    const seen: Array<{ phase: string; prompt: string; readable: string[] }> = [];
    let readable: string[] = [];
    const agent = fakeAgent({
      launch: async (_app, prompt, phase) => { seen.push({ phase, prompt, readable }); return { agentId: "a", runId: "r" }; },
      waitForRun: async () => ({ id: "r", status: "FINISHED", result: "The plan covers it, but add an index." }),
      inWorkspace: (_root, extra) => { readable = extra ?? []; return agent; },
    });
    const store = memoryRunChatStore();
    const deps = { config, agent, store, filesDir: path.join(dir, "files"), log: () => {} };
    const state = waitingAtGate();
    const sent = discussRun(deps, state, { text: "Is the approach right?", files: [{ name: "mock.png", type: "image/png", size: 3, path: shot }], by: "ada" });
    assert.equal(store.get("ACME-1").messages[0].status, "running");
    assert.throws(() => discussRun(deps, state, { text: "again", files: [], by: "ada" }), /still being answered/);
    await sent.done;
    const message = store.get("ACME-1").messages[0];
    assert.equal(message.status, "done");
    assert.match(message.answer!, /add an index/);
    assert.equal(seen[0].phase, "pr_report", "the discussion uses the read-only phase");
    assert.ok(fs.existsSync(path.join(seen[0].readable[0], "mock.png")));
    assert.throws(() => discussRun(deps, state, { text: " ", files: [], by: "ada" }), /Write a message/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("applying a message turns it into a note for the stage that does the work, with the agreed approach only when asked", () => {
  const message = { id: "1", at: "", by: "a", text: "Use a join table instead", files: [], status: "done" as const, answer: "A join table avoids the nullable column." };
  assert.equal(noteFrom(message, "plan", false), "Revise the plan to this:\nUse a join table instead");
  assert.match(noteFrom(message, "development", true), /Change the implementation to this:\nUse a join table instead\n\nThe approach agreed in the discussion:\nA join table avoids/);
  const state = addGuidance(waitingAtGate(), noteFrom(message, "guidance", false));
  assert.match(state.brief!.notes, /Keep this in mind from now on:\nUse a join table instead/);
  addGuidance(state, "second");
  assert.match(state.brief!.notes, /Added by the operator on .*\nsecond/s);
});

test("chats are saved per run, and one that was being answered when the server stopped is marked failed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-chat-"));
  try {
    const store = fileRunChatStore(dir);
    assert.deepEqual(store.get("A+B").messages, []);
    store.save("A+B", { messages: [{ id: "1", at: "", by: "a", text: "hi", files: [], status: "running" }] });
    fileRunChatStore(dir).failInterrupted();
    const message = fileRunChatStore(dir).get("A+B").messages[0];
    assert.equal(message.status, "failed");
    assert.match(message.error!, /server stopped/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
