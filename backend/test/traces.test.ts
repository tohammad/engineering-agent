import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { normalizeTraces } from "../src/platform/traces/settings.js";
import { maxEventBytes, maxTracesPerFlow, TraceStore, withoutSecrets } from "../src/platform/traces/store.js";
import { ProbeRunner } from "../src/platform/traces/index.js";
import { nodeCondition } from "../src/platform/traces/probes/node.js";
import { attachNode } from "../src/platform/traces/probes/node.js";
import { pythonLogMessage } from "../src/platform/traces/probes/python.js";
import type { AttachOptions } from "../src/platform/traces/probes/types.js";
import { spawn } from "node:child_process";

const profiles = normalizeTraces({
  profiles: [
    {
      id: "flow-a",
      label: "Flow A",
      checkpoints: [
        { id: "one", service: "svc", explanation: "First." },
        { id: "two", service: "svc", explanation: "Second.", compare_with: "one", where: "a/b.js:1" },
      ],
    },
  ],
}).profiles;

function store(start = "2026-11-24T10:00:00.000Z") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-traces-"));
  let now = Date.parse(start);
  const traces = new TraceStore({ stateDir: dir, now: () => new Date(now) });
  return { dir, traces, advance: (minutes: number) => void (now += minutes * 60_000) };
}

test("profiles name their checkpoints in order, and a comparison must name an earlier one", () => {
  assert.deepEqual(profiles[0].checkpoints.map((item) => item.id), ["one", "two"]);
  assert.equal(profiles[0].checkpoints[1].compareWith, "one");
  assert.throws(() => normalizeTraces({ profiles: [{ id: "x", checkpoints: [{ id: "a", compare_with: "b" }, { id: "b" }] }] }), /earlier checkpoint/);
  assert.throws(() => normalizeTraces({ profiles: [{ id: "x", checkpoints: [{ id: "a" }, { id: "a" }] }] }), /twice/);
  assert.throws(() => normalizeTraces({ profiles: [{ id: "x" }, { id: "x" }] }), /twice/);
  assert.throws(() => normalizeTraces({ profiles: [{ id: "bad id" }] }), /invalid|needs an id/);
});

test("nothing is kept until a flow is switched on, and it switches itself off", () => {
  const { dir, traces, advance } = store();
  try {
    assert.equal(traces.record("flow-a", "t1", "one", { data: { a: 1 } }), false);
    assert.deepEqual(traces.list("flow-a"), []);

    assert.equal(traces.setRecording("flow-a", 30).on, true);
    assert.equal(traces.record("flow-a", "t1", "one", { data: { a: 1 } }), true);
    assert.equal(traces.list("flow-a").length, 1);

    advance(31);
    assert.equal(traces.recording("flow-a").on, false);
    assert.equal(traces.record("flow-a", "t1", "two", { data: {} }), false);
    assert.equal(traces.get("flow-a", "t1")?.events.length, 1, "what was kept before it ran out stays");

    traces.setRecording("flow-a", 10);
    assert.equal(traces.setRecording("flow-a", 0).on, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a flow cannot be left recording for more than eight hours", () => {
  const { dir, traces } = store("2026-11-24T10:00:00.000Z");
  try {
    const recording = traces.setRecording("flow-a", 100_000);
    assert.equal(recording.until, "2026-11-24T18:00:00.000Z");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("secrets are removed wherever they are, and the rest is kept as it is", () => {
  assert.deepEqual(
    withoutSecrets({ company: "Acme", token: "abc", nested: { Password: "x", list: [{ apiKey: "k", ok: 1 }] }, authorization: "Bearer z" }),
    { company: "Acme", token: "[hidden]", nested: { Password: "[hidden]", list: [{ apiKey: "[hidden]", ok: 1 }] }, authorization: "[hidden]" }
  );
  const { dir, traces } = store();
  try {
    traces.setRecording("flow-a", 5);
    traces.record("flow-a", "t1", "one", { data: { token: "secret-token-value", name: "Acme" } });
    const saved = fs.readFileSync(path.join(dir, "traces", "flow-a", "t1.json"), "utf8");
    assert.ok(!saved.includes("secret-token-value"));
    assert.ok(saved.includes("Acme"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("events come back in the order they happened, and data over the limit is cut and marked", () => {
  const { dir, traces } = store();
  try {
    traces.setRecording("flow-a", 5);
    traces.record("flow-a", "t1", "two", { at: "2026-11-24T10:00:02.000Z", data: { n: 2 } });
    traces.record("flow-a", "t1", "one", { at: "2026-11-24T10:00:01.000Z", data: { n: 1 } });
    const events = traces.get("flow-a", "t1")!.events;
    assert.deepEqual(events.map((item) => item.step), ["one", "two"]);
    assert.equal(traces.get("flow-a", "t1")!.startedAt, "2026-11-24T10:00:01.000Z");

    traces.record("flow-a", "t2", "one", { data: { text: "x".repeat(maxEventBytes + 10) } });
    const big = traces.get("flow-a", "t2")!.events[0];
    assert.equal(big.truncated, true);
    assert.ok(JSON.stringify(big.data).length < maxEventBytes);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("only the newest traces of a flow are kept, and names that could leave the folder are refused", () => {
  const { dir, traces, advance } = store();
  try {
    traces.setRecording("flow-a", 400);
    for (let index = 0; index < maxTracesPerFlow + 5; index += 1) {
      traces.record("flow-a", `t${index}`, "one", { data: {} });
      advance(1);
    }
    const kept = traces.list("flow-a", 1000);
    assert.equal(kept.length, maxTracesPerFlow);
    assert.equal(kept[0].id, `t${maxTracesPerFlow + 4}`, "the newest first");
    assert.equal(traces.get("flow-a", "t0"), undefined);

    assert.throws(() => traces.record("flow-a", "../escape", "one", { data: {} }), /named with letters/);
    assert.throws(() => traces.record("../flow", "t", "one", { data: {} }), /named with letters/);
    assert.equal(traces.get("flow-a", "../recording"), undefined);
    assert.equal(traces.remove("flow-a", "t10"), true);
    assert.equal(traces.remove("flow-a", "t10"), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const probed = normalizeTraces({
  profiles: [{
    id: "flow-p",
    checkpoints: [
      { id: "built", service: "app", probe: { service: "app", file: "work.js", find: "const result", id: "job.id", capture: "job" } },
      { id: "twin", service: "app", probe: { service: "app", file: "work.js", find: "const result", capture: "job" } },
      { id: "gone", service: "app", probe: { service: "app", file: "work.js", find: "text that is not there", capture: "job" } },
    ],
  }],
}).profiles;

test("a probe needs a service, file, text and capture, in a language the engine can attach to, and a Python capture has no braces", () => {
  const base = { service: "s", file: "a.py", find: "x", capture: "y" };
  const make = (probe: Record<string, unknown>) => normalizeTraces({ profiles: [{ id: "x", checkpoints: [{ id: "a", probe }] }] });
  assert.equal(make(base).profiles[0].checkpoints[0].probe?.file, "a.py");
  assert.throws(() => make({ ...base, find: "" }), /without find/);
  assert.throws(() => make({ ...base, file: "a.rb" }), /not a Node/);
  assert.throws(() => make({ ...base, file: "../a.py" }), /inside the workspace/);
  assert.throws(() => make({ ...base, capture: "{'a': 1}" }), /curly braces/);
});

test("the logpoints never stop the program and never throw into it", () => {
  const condition = nodeCondition({ step: "s", id: "job.id", capture: "job" });
  assert.match(condition, /return false/);
  assert.match(condition, /catch\(error\)/);
  assert.match(pythonLogMessage({ step: "s", id: "job_id", capture: "dict(a=1)" }), /^@@trace \{__import__\('json'\)\.dumps\(dict\(step='s', id=str\(job_id\), data=dict\(a=1\)\), default=str\)\}$/);
});

test("the runner attaches only while a flow is recording, keeps what is reported, reports problems, and lets go when switched off", async () => {
  const { dir, traces } = store(new Date().toISOString());
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "agent-probe-ws-"));
  fs.mkdirSync(path.join(workspace, "svc"));
  fs.writeFileSync(path.join(workspace, "svc", "work.js"), "function work(job) {\n  const result = job;\n}\n");
  const attached: AttachOptions[] = [];
  let closed = 0;
  const runner = new ProbeRunner({
    store: traces,
    sources: () => [{ profiles: probed, workspaceRoot: workspace, services: [{ id: "app", label: "App", kind: "process", group: "x", dependsOn: [], optionalDependsOn: [], cwd: "svc", env: {}, debugPort: 9999, startTimeoutSeconds: 1 }] }],
    attachers: { node: async (options) => { attached.push(options); return { close: async () => void (closed += 1) }; }, python: async () => { throw new Error("no python"); } },
  });
  try {
    await runner.reconcile();
    assert.equal(attached.length, 0, "nothing is attached while the flow is off");

    traces.setRecording("flow-p", 5);
    await runner.reconcile();
    assert.equal(attached.length, 1);
    assert.deepEqual(attached[0].probes.map((probe) => [probe.step, probe.line]), [["built", 2]], "found by its text");
    const status = runner.status("flow-p");
    assert.equal(status.built.state, "armed");
    assert.equal(status.built.where, "work.js:2");
    assert.equal(status.twin.state, "problem");
    assert.match(status.twin.detail, /same line/);
    assert.match(status.gone.detail, /no longer in work\.js/);

    attached[0].onEvent({ step: "built", id: "job 7", data: { name: "Acme", token: "x" } });
    assert.deepEqual(traces.get("flow-p", "job_7")?.events[0].data, { name: "Acme", token: "[hidden]" });
    attached[0].onEvent({ step: "built", id: "", data: { late: true } });
    assert.equal(traces.get("flow-p", "job_7")?.events.length, 2, "a step without an id joins the latest run");

    await runner.reconcile();
    assert.equal(attached.length, 1, "an unchanged attachment is kept");
    traces.setRecording("flow-p", 0);
    await runner.reconcile();
    assert.equal(closed, 1);
    assert.deepEqual(runner.status("flow-p"), {});
  } finally {
    await runner.stop();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

test("a probe reports from a real Node process through its inspector, without stopping it", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-probe-node-"));
  const file = path.join(dir, "app.js");
  fs.writeFileSync(file, "function work(job) {\n  const result = { name: job.name };\n  return result;\n}\nlet n = 0;\nsetInterval(() => work({ name: 'job' + n++, id: 7 }), 100);\n");
  const port = 9300 + Math.floor(Math.random() * 500);
  const child = spawn(process.execPath, [`--inspect=${port}`, file], { stdio: "ignore" });
  try {
    const events: unknown[] = [];
    let session;
    for (let tries = 0; tries < 30 && !session; tries += 1) {
      try { session = await attachNode({ port, probes: [{ step: "got", file, line: 3, id: "job.id", capture: "result" }, { step: "oops", file, line: 2, capture: "nothing.x" }], onEvent: (event) => events.push(event), onClose: () => undefined }); } catch { await new Promise((resolve) => setTimeout(resolve, 100)); }
    }
    assert.ok(session, "attached");
    await new Promise((resolve) => setTimeout(resolve, 800));
    await session.close();
    assert.ok(events.some((event: any) => event.step === "got" && event.id === "7" && typeof event.data?.name === "string"));
    assert.equal(child.exitCode, null, "the process is still running");
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
