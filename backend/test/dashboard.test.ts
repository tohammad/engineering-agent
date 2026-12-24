import assert from "node:assert/strict";
import test from "node:test";

import { dashboardFigures } from "../../ui/src/features/home/dashboard.js";
import { shadesFor, onColour } from "../../ui/src/shared/theme.js";

const now = new Date(2026, 9, 30, 15, 0, 0);
const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
const task = (key: string, status: string, hours: number, prs = 0, keys = [key]) => ({ status, run: { storyKey: key, storyKeys: keys, updatedAt: ago(hours), pullRequests: Array.from({ length: prs }, () => ({ url: "u" })) } });

test("the dashboard separates what needs a person from what is running and finished, newest first", () => {
  const figures = dashboardFigures([task("A", "completed", 30, 1), task("B", "awaiting", 2), task("C", "stopped", 1), task("D", "running", 0.5), task("E", "completed", 1, 2), task("F", "paused", 1)], [], now);
  assert.deepEqual(figures.needYou.map((item) => item.run.storyKey), ["C", "B"]);
  assert.deepEqual(figures.running.map((item) => item.run.storyKey), ["D"]);
  assert.deepEqual(figures.finished.map((item) => item.run.storyKey), ["E", "A"]);
});

test("today counts only what finished since the reader's midnight", () => {
  const figures = dashboardFigures([task("A", "completed", 30, 1), task("E", "completed", 1, 2, ["E", "E2"])], [{ status: "done", createdAt: ago(2), finishedAt: ago(1) }, { status: "done", createdAt: ago(40) }, { status: "running", createdAt: ago(1) }], now);
  assert.deepEqual(figures.today, { stories: 2, pullRequests: 2, reviews: 1 });
});

test("brand shades keep text readable on the brand colour in light and dark", () => {
  assert.equal(onColour("#0049C0"), "#ffffff");
  assert.equal(onColour("#f2d600"), "#10151c");
  const light = shadesFor("#0049C0", false);
  assert.equal(light["600"], "#0049C0");
  assert.notEqual(light["700"], light["600"]);
  const dark = shadesFor("#0049C0", true);
  assert.ok(dark["700"] > dark["600"] || dark["700"] !== dark["600"]);
  assert.match(dark.onBrand, /^#/);
});
