import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { QueueCancelled, WorkQueue } from "../src/platform/work/queue.js";

const job = (id: string, kind: "run" | "review" = "run") => ({ id, kind, title: `Job ${id}` });
const gate = () => {
  let open!: () => void;
  const promise = new Promise<void>((resolve) => (open = resolve));
  return { promise, open };
};

test("jobs beyond the limit wait in order and start as slots free", async () => {
  const queue = new WorkQueue();
  queue.configure({ limit: 2 });
  const a = gate(), b = gate(), c = gate();
  const started: string[] = [];
  const waits: number[] = [];
  const pa = queue.run(job("a"), async () => (started.push("a"), a.promise));
  const pb = queue.run(job("b"), async () => (started.push("b"), b.promise));
  const pc = queue.run(job("c"), async () => (started.push("c"), c.promise), (position) => waits.push(position));
  assert.deepEqual(started, ["a", "b"]);
  assert.deepEqual(waits, [1]);
  assert.equal(queue.position("c"), 1);
  assert.equal(queue.snapshot().running.length, 2);
  assert.deepEqual(queue.snapshot().queued.map((item) => [item.id, item.position]), [["c", 1]]);
  a.open();
  await pa;
  assert.deepEqual(started, ["a", "b", "c"]);
  assert.equal(queue.position("c"), 0);
  b.open();
  c.open();
  await Promise.all([pb, pc]);
  assert.equal(queue.snapshot().running.length, 0);
});

test("a failing job frees its slot, and a waiting job can be taken out of the line", async () => {
  const queue = new WorkQueue();
  queue.configure({ limit: 1 });
  const first = gate();
  const p1 = queue.run(job("a"), () => first.promise.then(() => Promise.reject(new Error("boom"))));
  const p2 = queue.run(job("b"), async () => "b");
  const p3 = queue.run(job("c"), async () => "c");
  assert.equal(queue.cancel("b"), true);
  await assert.rejects(p2, QueueCancelled);
  assert.equal(queue.cancel("a"), false, "a running job is not touched");
  first.open();
  await assert.rejects(p1, /boom/);
  assert.equal(await p3, "c");
});

test("the same id cannot be queued twice", async () => {
  const queue = new WorkQueue();
  queue.configure({ limit: 1 });
  const hold = gate();
  const first = queue.run(job("a"), () => hold.promise);
  await assert.rejects(queue.run(job("a"), async () => 1), /already running or waiting/);
  hold.open();
  await first;
});

test("the usual time of a kind is the middle of the last finished jobs, needs three, and survives a restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "queue-"));
  const queue = new WorkQueue();
  queue.configure({ limit: 1, stateDir: dir });
  const realNow = Date.now;
  let clock = 1_000_000;
  Date.now = () => clock;
  try {
    for (const [index, seconds] of [10, 30, 20].entries()) {
      await queue.run(job(`j${index}`, "review"), async () => { clock += seconds * 1000; });
      if (index < 2) assert.equal(queue.typical().review, undefined, "fewer than three");
    }
  } finally {
    Date.now = realNow;
  }
  assert.equal(queue.typical().review, 20);
  const again = new WorkQueue();
  again.configure({ stateDir: dir });
  assert.equal(again.typical().review, 20);
});
