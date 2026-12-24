import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { TestKitRunner, normalizeKit, readableLine, type TestKitDeps } from "../src/pipeline/test-kits/index.js";

const kitYaml = `
title: Orders send a receipt
summary: A paid order sends one receipt.
links:
  - { label: Pull request, url: "https://example.com/pr/1" }
  - { label: Not a link, url: "javascript:alert(1)" }
variables:
  - { name: order, label: Order id }
  - { name: shop, label: Shop, default: acme }
setup:
  - Start the orders service.
steps:
  - id: paid
    title: A paid order sends a receipt
    send:
      kafka:
        topic: orderPaid
        key: "{order}"
        value: { order: "{order}", shop: "{shop}", at: "{now}" }
    expect:
      - { log: "receipt sent for {order}", service: orders, log_service: orders-api }
    wait_seconds: 3
  - id: looks
    title: The receipt looks right
    note: Open the mailbox and check it.
`;

function setup(deps: Partial<TestKitDeps> = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "test-kits-"));
  const appDir = path.join(root, "app");
  fs.mkdirSync(path.join(appDir, "test-kits"), { recursive: true });
  fs.writeFileSync(path.join(appDir, "test-kits", "ORD-12.yaml"), kitYaml);
  const logFile = path.join(root, "orders.log");
  fs.writeFileSync(logFile, "receipt sent for o-1 (an old line)\n");
  const sent: Array<{ topic: string; key?: string; value: string }> = [];
  let clock = Date.parse("2026-01-05T10:00:00Z");
  const runner = new TestKitRunner(
    appDir,
    path.join(root, "results"),
    [
      { id: "local", label: "Local", kind: "local", ready: true },
      { id: "dev", label: "Dev", kind: "logs", ready: true },
    ],
    {
      async produce(message) {
        sent.push(message);
        // The service answers the message by writing its log line.
        fs.appendFileSync(logFile, `${JSON.stringify({ level: "info", message: `receipt sent for ${JSON.parse(message.value).order}` })}\n`);
        return { cluster: "local", partition: 0, offset: String(sent.length - 1) };
      },
      logFile: () => logFile,
      searchLogs: async () => [],
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      ...deps,
    }
  );
  return { root, runner, sent, logFile };
}

test("a kit reads its steps, defaults and links", () => {
  const { runner } = setup();
  const { kit } = runner.get("ORD-12");
  assert.equal(kit.title, "Orders send a receipt");
  assert.deepEqual(kit.links, [{ label: "Pull request", url: "https://example.com/pr/1" }]);
  assert.equal(kit.steps[0].waitSeconds, 3);
  assert.deepEqual(kit.steps[0].expect, [{ contains: "receipt sent for {order}", service: "orders", logService: "orders-api" }]);
  assert.equal(kit.steps[1].send, undefined);
  assert.deepEqual(runner.list(), [{ key: "ORD-12", title: "Orders send a receipt", steps: 2, results: {} }]);
});

test("a kit with a bad step says which", () => {
  assert.throws(() => normalizeKit({ steps: [{ id: "a" }] }, "ORD-1"), /step a needs a title/);
  assert.throws(() => normalizeKit({ steps: [{ title: "x", send: { http: {} } }] }, "ORD-1"), /Only Kafka/);
});

test("a local step sends its message and finds the new log line, not the old one", async () => {
  const { runner, sent } = setup();
  const result = await runner.runStep({ key: "ORD-12", step: "paid", environment: "local", values: { order: "o-1" }, by: "Dana" });
  assert.equal(result.status, "passed");
  assert.deepEqual(result.evidence, ["receipt sent for o-1"]);
  assert.equal(sent[0].key, "o-1");
  assert.deepEqual(JSON.parse(sent[0].value), { order: "o-1", shop: "acme", at: String(Date.parse("2026-01-05T10:00:00Z")) });
  assert.equal(runner.results("ORD-12").environments.local.steps.paid.by, "Dana");
});

test("a step fails when its line does not appear in time", async () => {
  const { runner } = setup({ produce: async () => ({ cluster: "local", partition: 0, offset: "0" }) });
  const result = await runner.runStep({ key: "ORD-12", step: "paid", environment: "local", values: { order: "o-2" }, by: "Dana" });
  assert.equal(result.status, "failed");
  assert.match(result.detail, /Not seen within 3s: "receipt sent for o-2"/);
});

test("a step asks for the values it needs", async () => {
  const { runner, sent } = setup();
  await assert.rejects(runner.runStep({ key: "ORD-12", step: "paid", environment: "local", values: {}, by: "Dana" }), /Fill in order first/);
  assert.equal(sent.length, 0);
});

test("in a logs environment nothing is sent and the line is searched", async () => {
  const searched: string[] = [];
  const { runner, sent } = setup({ searchLogs: async (environment, text, service) => (searched.push(`${environment}|${text}|${service}`), [`{"message":"${text} ok"}`]) });
  const result = await runner.runStep({ key: "ORD-12", step: "paid", environment: "dev", values: { order: "o-3" }, by: "Dana" });
  assert.equal(result.status, "passed");
  assert.equal(sent.length, 0);
  assert.deepEqual(searched, ["dev|receipt sent for o-3|orders-api"]);
  assert.match(result.detail, /was not sent/);
});

test("a step checked by hand is marked, and the report shows every step", async () => {
  const { runner } = setup();
  await assert.rejects(runner.runStep({ key: "ORD-12", step: "looks", environment: "local", values: {}, by: "Dana" }), /checked by hand/);
  await runner.runStep({ key: "ORD-12", step: "paid", environment: "local", values: { order: "o-1" }, by: "Dana" });
  runner.mark({ key: "ORD-12", step: "looks", environment: "local", passed: true, by: "Dana" });
  const report = runner.report("ORD-12", "local");
  assert.match(report, /2 of 2 passed/);
  assert.match(report, /\| A paid order sends a receipt \| Passed \| `receipt sent for o-1` \|/);
  assert.match(report, /\| The receipt looks right \| Passed \(by hand\) \|/);
  assert.deepEqual(runner.list()[0].results, { local: { passed: 2, failed: 0 } });
  runner.clear("ORD-12", "local");
  assert.deepEqual(runner.results("ORD-12").environments, {});
});

test("an unknown environment is refused", async () => {
  const { runner } = setup();
  await assert.rejects(runner.runStep({ key: "ORD-12", step: "paid", environment: "prod", values: { order: "o-1" }, by: "Dana" }), /No test environment "prod"/);
});

test("a JSON log line is read by its message", () => {
  assert.equal(readableLine('{"message":"hello","level":"info"}'), "hello");
  assert.equal(readableLine("  plain line "), "plain line");
});

test("the starter example kit reads", () => {
  const examples = new TestKitRunner(path.resolve("starter-config/examples"), path.join(os.tmpdir(), "unused"), [], { produce: async () => ({ cluster: "", partition: 0, offset: "0" }), logFile: () => "", searchLogs: async () => [] });
  assert.equal(examples.get("ORD-12").kit.steps.length, 3);
});
