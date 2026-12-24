import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { canRunSeparately } from "../src/pipeline/core/orchestrator.js";
import { deps, fakeTracker, story, testConfig } from "./helpers.js";

const config = testConfig();
const options = (extra: string[]) => parseArgs(["ACME-1", "ACME-2", "ACME-3", ...extra]);
const withIsolation = (mode: "worktree" | "off") => ({ ...config, applications: config.applications.map((app) => ({ ...app, isolation: { ...app.isolation, mode } })) });
const make = (mode: "worktree" | "off") => deps(withIsolation(mode), { tracker: fakeTracker(story("ACME-1")) });

test("several bugs to investigate are separate tasks, because reading changes nothing", async () => {
  assert.equal(await canRunSeparately(options(["--only=investigate-bug"]), make("off")), true);
  assert.equal(await canRunSeparately(options(["--plan-only"]), make("off")), true);
});

test("stories that change code are separate tasks only when each run has its own worktrees", async () => {
  assert.equal(await canRunSeparately(options([]), make("worktree")), true);
  assert.equal(await canRunSeparately(options([]), make("off")), false);
});

test("one story, or one pull request for all, stays one run", async () => {
  assert.equal(await canRunSeparately(parseArgs(["ACME-1", "--only=investigate-bug"]), make("worktree")), false);
  assert.equal(await canRunSeparately(options(["--only=investigate-bug", "--pr=one"]), make("worktree")), false);
});
