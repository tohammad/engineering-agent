import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeApplication } from "../src/platform/config/application.js";
import { baseOf, describeBases, hasOwnBases, runBase, withExplicitBase } from "../src/platform/workspace/bases.js";
import { prepareWorkspace } from "../src/platform/workspace/worktrees.js";
import { reviewPrompt } from "../src/pipeline/delivery/review.js";

const repos = [{ name: "api" }, { name: "agents", baseBranch: "framework" }, { name: "ui", baseBranch: "master" }];
const app = { default_branch: "master", repositories: repos };

test("a repository's own base wins, and the others use the application's", () => {
  assert.equal(baseOf(app, "agents"), "framework");
  assert.equal(baseOf(app, "api"), "master");
  assert.equal(baseOf(app, "unknown"), "master");
  assert.equal(hasOwnBases(app), true);
  assert.equal(hasOwnBases({ default_branch: "master", repositories: [{ name: "a" }, { name: "b", baseBranch: "master" }] }), false, "the same as the default is not an override");
});

test("with one base the wording is unchanged, with several each repository is named", () => {
  assert.equal(describeBases({ default_branch: "main", repositories: [{ name: "a" }] }), "main");
  assert.equal(describeBases({ default_branch: "main", repositories: [{ name: "a" }] }, "origin/"), "origin/main");
  assert.equal(describeBases(app), "each repository's own base branch: agents: framework, and master for every other repository");
  assert.match(describeBases(app, "origin/"), /agents: origin\/framework, and origin\/master for every other/);
});

test("a base named for the run overrides every repository's own", () => {
  const explicit = withExplicitBase({ default_branch: "hotfix", repositories: repos });
  assert.equal(baseOf(explicit, "agents"), "hotfix");
  assert.equal(hasOwnBases(explicit), false);
});

test("base_branch is read from the repository's config", () => {
  const read = normalizeApplication({ id: "a", scm: { provider: "github", namespace: "acme" }, default_branch: "master", repositories: [{ name: "r", base_branch: " dev " }, { name: "s" }] } as never);
  assert.equal(read.repositories[0].baseBranch, "dev");
  assert.equal(read.repositories[1].baseBranch, undefined);
});

test("the review is told which base to diff against for each repository", () => {
  const input = { app: { name: "Acme", id: "acme", instructions: "", repositories: [{ ...repos[0], path: "api" }, { ...repos[1], path: "agents" }] } as never, stories: [{ key: "S-1", summary: "s", description: "d" }], level: "mild" as const, branch: "S-1", base: "master", repositories: ["api", "agents"], workspaceRoot: "/w", localWorkspace: true };
  const mixed = reviewPrompt(input);
  assert.match(mixed, /- agents: \/w\/agents \(base branch framework\)/);
  assert.match(mixed, /- api: \/w\/api \(base branch master\)/);
  assert.match(mixed, /git diff origin\/<that repository's base branch>\.\.\.origin\/S-1/);
  const single = reviewPrompt({ ...input, app: { name: "Acme", id: "acme", instructions: "", repositories: [{ name: "api", path: "api" }] } as never, repositories: ["api"] });
  assert.match(single, /git diff origin\/master\.\.\.origin\/S-1/);
  assert.doesNotMatch(single, /base branch master\)/);
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

test("each repository's worktree starts from its own base branch", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "bases-"));
  const make = (name: string, framework: boolean) => {
    const remote = path.join(base, `${name}.git`);
    const main = path.join(base, name);
    execFileSync("git", ["init", "-q", "--bare", "-b", "master", remote]);
    execFileSync("git", ["init", "-q", "-b", "master", main]);
    git(main, "config", "user.email", "t@example.com");
    git(main, "config", "user.name", "t");
    git(main, "remote", "add", "origin", remote);
    fs.writeFileSync(path.join(main, "README.md"), "master");
    git(main, "add", ".");
    git(main, "commit", "-qm", "master");
    git(main, "push", "-q", "origin", "master");
    if (framework) {
      git(main, "checkout", "-q", "-b", "framework");
      fs.writeFileSync(path.join(main, "framework.txt"), "only here");
      git(main, "add", ".");
      git(main, "commit", "-qm", "framework");
      git(main, "push", "-q", "origin", "framework");
      git(main, "checkout", "-q", "master");
    }
  };
  make("agents", true);
  make("api", false);
  const root = path.join(base, "runs", "S-1");
  const log: string[] = [];
  await prepareWorkspace({ app: { repositories: [{ name: "agents", path: "agents", setup: [], copy: [], baseBranch: "framework" }, { name: "api", path: "api", setup: [], copy: [] }] }, workspaceRoot: base, root, repositories: ["agents", "api"], branch: "S-1", base: "master", ready: [], log: (m) => log.push(m) });
  assert.ok(fs.existsSync(path.join(root, "agents", "framework.txt")), "agents starts from framework");
  assert.ok(!fs.existsSync(path.join(root, "api", "framework.txt")));
  assert.ok(log.some((line) => /agents.*\(S-1 from framework\)/.test(line)));
  assert.ok(log.some((line) => /api.*\(S-1 from master\)/.test(line)));
});

test("a run keeps each repository's own base unless a base was named for it", () => {
  assert.deepEqual(runBase({ defaultBranch: "master", targets: [] }), { base: "master", explicit: false });
  assert.deepEqual(runBase({ saved: "master", defaultBranch: "master", targets: [] }), { base: "master", explicit: false }, "the default saved by an earlier version is not explicit");
  assert.deepEqual(runBase({ option: "hotfix", defaultBranch: "master", targets: ["x"] }), { base: "hotfix", explicit: true });
  assert.deepEqual(runBase({ saved: "hotfix", defaultBranch: "master", targets: [] }), { base: "hotfix", explicit: true });
  assert.deepEqual(runBase({ defaultBranch: "master", targets: ["ui-modernization-carbon-ai", "ui-modernization-carbon-ai"] }), { base: "ui-modernization-carbon-ai", explicit: true }, "the story's Target branch, also when the run is started from the console");
  assert.throws(() => runBase({ defaultBranch: "master", targets: ["a", "b"] }), /different target branches/);
});
