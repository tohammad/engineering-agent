import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { withoutServiceSecrets } from "../src/platform/config/env.js";
import { runOrchestrator } from "../src/pipeline/core/orchestrator.js";
import { emptyState, loadState, saveState } from "../src/pipeline/core/state.js";
import type { AgentRunners } from "../src/connectors/engines/index.js";
import { assertBranchesPushed } from "../src/pipeline/stages/releaser.js";
import { changeBaseApp, cleanupWorkspace, ensureWorkspace, needsWorkspace } from "../src/pipeline/stages/workspace.js";
import { baseOf, withExplicitBase } from "../src/platform/workspace/bases.js";
import { normalizeIsolation } from "../src/platform/workspace/settings.js";
import { copyMissing, ensureWorktree, prepareWorkspace, removeWorktreeIfSafe, repositoriesInSubtasks, repositoriesNamed, runSetup } from "../src/platform/workspace/worktrees.js";
import { deps, fakeAgent, fakeTracker, stageSubtasks, story, workspaceConfig } from "./helpers.js";

const run = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@e.st", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@e.st" } }).trim();

/** A bare origin with a master branch, and a checkout of it. */
function repository(parent: string, name: string) {
  const origin = path.join(parent, `${name}-origin.git`);
  const main = path.join(parent, name);
  fs.mkdirSync(origin, { recursive: true });
  execFileSync("git", ["init", "--bare", "--initial-branch=master", origin]);
  execFileSync("git", ["clone", origin, main], { stdio: "ignore" });
  fs.writeFileSync(path.join(main, "a.txt"), "one\n");
  run(main, "add", "-A");
  run(main, "commit", "-m", "first");
  run(main, "push", "origin", "HEAD:master");
  run(main, "branch", "--set-upstream-to=origin/master");
  return { origin, main, name };
}

/** A second clone, to make the remote move without touching the checkout under test. */
function elsewhere(origin: string, parent: string) {
  const dir = fs.mkdtempSync(path.join(parent, "other-"));
  execFileSync("git", ["clone", origin, dir], { stdio: "ignore" });
  return dir;
}

function scratch(fn: (dir: string) => Promise<void> | void) {
  return async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-wt-"));
    try {
      await fn(dir);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

const snapshot = (main: string) => [run(main, "rev-parse", "HEAD"), run(main, "symbolic-ref", "HEAD"), run(main, "status", "--porcelain=v1", "--untracked-files=all"), run(main, "stash", "list")].join("|");

test("a story gets its own worktree from the remote base, and the main checkout is not touched", scratch(async (dir) => {
  const { origin, main } = repository(dir, "api");
  fs.writeFileSync(path.join(main, "mine.txt"), "uncommitted work\n");
  fs.appendFileSync(path.join(main, "a.txt"), "local edit\n");
  const before = snapshot(main);
  const other = elsewhere(origin, dir);
  fs.writeFileSync(path.join(other, "b.txt"), "newer\n");
  run(other, "add", "-A");
  run(other, "commit", "-m", "newer base");
  run(other, "push", "origin", "HEAD:master");

  const worktree = path.join(dir, "runs", "K-1", "api");
  assert.deepEqual(await ensureWorktree({ main, dir: worktree, branch: "K-1", base: "master" }), { created: true });
  assert.equal(run(worktree, "symbolic-ref", "--short", "HEAD"), "K-1");
  assert.ok(fs.existsSync(path.join(worktree, "b.txt")), "branched from the remote base, not the stale local one");
  assert.equal(fs.existsSync(path.join(worktree, "mine.txt")), false, "the user's uncommitted files stay in the main checkout");
  assert.equal(snapshot(main), before);
  assert.deepEqual(await ensureWorktree({ main, dir: worktree, branch: "K-1", base: "master" }), { created: false });
}));

test("an existing remote story branch is used and fast-forwarded", scratch(async (dir) => {
  const { origin, main } = repository(dir, "api");
  const other = elsewhere(origin, dir);
  run(other, "checkout", "-b", "K-2");
  fs.writeFileSync(path.join(other, "story.txt"), "from an earlier run\n");
  run(other, "add", "-A");
  run(other, "commit", "-m", "earlier");
  run(other, "push", "origin", "K-2");
  const worktree = path.join(dir, "runs", "K-2", "api");
  await ensureWorktree({ main, dir: worktree, branch: "K-2", base: "master" });
  assert.ok(fs.existsSync(path.join(worktree, "story.txt")));
  fs.writeFileSync(path.join(other, "more.txt"), "later\n");
  run(other, "add", "-A");
  run(other, "commit", "-m", "later");
  run(other, "push", "origin", "K-2");
  await ensureWorktree({ main, dir: worktree, branch: "K-2", base: "master" });
  assert.ok(fs.existsSync(path.join(worktree, "more.txt")));
}));

test("a worktree is refused when the branch is checked out elsewhere, the folder is not ours, or the branch diverged", scratch(async (dir) => {
  const { origin, main } = repository(dir, "api");
  run(main, "checkout", "-b", "K-3");
  await assert.rejects(() => ensureWorktree({ main, dir: path.join(dir, "w", "api"), branch: "K-3", base: "master" }), /already checked out at/);
  run(main, "checkout", "master");

  fs.mkdirSync(path.join(dir, "squat"), { recursive: true });
  await assert.rejects(() => ensureWorktree({ main, dir: path.join(dir, "squat"), branch: "K-4", base: "master" }), /not a worktree of/);

  run(main, "branch", "K-5");
  run(main, "checkout", "K-5");
  fs.writeFileSync(path.join(main, "local.txt"), "x\n");
  run(main, "add", "-A");
  run(main, "commit", "-m", "local only");
  const other = elsewhere(origin, dir);
  run(other, "checkout", "-b", "K-5");
  fs.writeFileSync(path.join(other, "remote.txt"), "y\n");
  run(other, "add", "-A");
  run(other, "commit", "-m", "remote only");
  run(other, "push", "origin", "K-5");
  run(main, "checkout", "master");
  await assert.rejects(() => ensureWorktree({ main, dir: path.join(dir, "w5", "api"), branch: "K-5", base: "master" }), /has diverged/);

  await assert.rejects(() => ensureWorktree({ main: path.join(dir, "missing"), dir: path.join(dir, "w6"), branch: "K-6", base: "master" }), /not a git checkout/);
  await assert.rejects(() => ensureWorktree({ main, dir: path.join(dir, "w7"), branch: "K-7", base: "no-such-base" }), /Fetching no-such-base failed/);
}));

test("a worktree is removed only when nothing in it would be lost", scratch(async (dir) => {
  const { main } = repository(dir, "api");
  const make = async (key: string) => {
    const worktree = path.join(dir, "runs", key);
    await ensureWorktree({ main, dir: worktree, branch: key, base: "master" });
    return worktree;
  };
  const dirty = await make("K-10");
  fs.writeFileSync(path.join(dirty, "wip.txt"), "x\n");
  assert.equal(await removeWorktreeIfSafe(main, dirty, "K-10"), false);

  const unpushed = await make("K-11");
  fs.writeFileSync(path.join(unpushed, "c.txt"), "x\n");
  run(unpushed, "add", "-A");
  run(unpushed, "commit", "-m", "not pushed");
  run(unpushed, "push", "-u", "origin", "K-11");
  fs.appendFileSync(path.join(unpushed, "c.txt"), "y\n");
  run(unpushed, "commit", "-am", "second, not pushed");
  assert.equal(await removeWorktreeIfSafe(main, unpushed, "K-11"), false);
  run(unpushed, "push", "origin", "K-11");
  assert.equal(await removeWorktreeIfSafe(main, unpushed, "K-11"), true);
  assert.equal(fs.existsSync(unpushed), false);
  assert.equal(run(main, "rev-parse", "--verify", "K-11").length > 0, true, "the branch stays");
  assert.equal(await removeWorktreeIfSafe(main, unpushed, "K-11"), true, "already gone");
}));

test("repositories are found by whole name, from the plan's subtask headings only", () => {
  const repos = [{ name: "api" }, { name: "api-ui" }, { name: "shared-lib" }];
  assert.deepEqual(repositoriesNamed("api-ui and shared-lib", repos), ["api-ui", "shared-lib"]);
  assert.deepEqual(repositoriesNamed("api/src", repos), ["api"]);
  const doc = `# K-1 – Story & Sub Tasks
## Subtask 1: api – add the field
**Component:** api
### Description
Calls shared-lib and api-ui helpers but changes neither.
## Subtask 2: api-ui – show it
**Component:** api-ui`;
  assert.deepEqual(repositoriesInSubtasks(doc, repos), ["api", "api-ui"]);
});

test("lockfiles are copied from the main checkout, setup runs without service tokens, and a failure names the command", scratch(async (dir) => {
  const main = path.join(dir, "main");
  const tree = path.join(dir, "tree");
  fs.mkdirSync(main);
  fs.mkdirSync(tree);
  fs.writeFileSync(path.join(main, "package-lock.json"), "{}");
  fs.writeFileSync(path.join(tree, "keep.json"), "tree");
  fs.writeFileSync(path.join(main, "keep.json"), "main");
  assert.deepEqual(copyMissing(main, tree, ["package-lock.json", "keep.json", "../escape", "absent"]), ["package-lock.json"]);
  assert.equal(fs.readFileSync(path.join(tree, "keep.json"), "utf8"), "tree");

  process.env.JIRA_API_TOKEN = "secret";
  try {
    await runSetup('printf "%s" "${JIRA_API_TOKEN:-none}" > seen.txt', tree);
    assert.equal(fs.readFileSync(path.join(tree, "seen.txt"), "utf8"), "none");
  } finally {
    delete process.env.JIRA_API_TOKEN;
  }
  await assert.rejects(() => runSetup("echo broken >&2; exit 3", tree), /Setup command "echo broken >&2; exit 3" failed[\s\S]*broken/);
  assert.deepEqual(Object.keys(withoutServiceSecrets({ JIRA_API_TOKEN: "a", BITBUCKET_API_TOKEN: "b", JENKINS_API_TOKEN: "c", CURSOR_API_KEY_OFFICIAL: "d", MOBILE_TRIGGER_TOKEN: "e", PATH: "/bin", MONGO_URL: "m" })), ["PATH", "MONGO_URL"]);
  // The browser-test accounts are not for the coding agent either: its tests get them from the configuration, not from its environment.
  assert.deepEqual(Object.keys(withoutServiceSecrets({ SANDBOX_CUSTOMER_PASSWORD: "p", SANDBOX_SELLER_EMAIL: "e", SANDBOX_API_HOST: "h", TESTSTACK_CUSTOMER_PASSWORD: "t", LOCAL_CUSTOMER_PASSWORD: "l", LOCAL_SELLER_EMAIL: "e", LOCAL_CUSTOMER_URL: "http://localhost:4200/", PATH: "/bin" })), ["LOCAL_CUSTOMER_URL", "PATH"]);
}));

test("a workspace is prepared per repository, and setup runs once", scratch(async (dir) => {
  const workspace = path.join(dir, "ws");
  fs.mkdirSync(workspace);
  const api = repository(workspace, "api");
  repository(workspace, "web");
  const app = {
    repositories: [
      { name: "api", path: "api", setup: ["echo ran >> setup.log"], copy: [] },
      { name: "web", path: "web", setup: [], copy: [] },
    ],
  };
  const lines: string[] = [];
  const plan = { app, workspaceRoot: workspace, root: path.join(dir, "runs", "K-20"), repositories: ["api", "web"], branch: "K-20", base: "master", ready: [] as string[], log: (line: string) => lines.push(line) };
  assert.deepEqual(await prepareWorkspace(plan), ["api", "web"]);
  assert.equal(fs.readFileSync(path.join(plan.root, "api", "setup.log"), "utf8"), "ran\n");
  assert.ok(lines.some((line) => line.startsWith("Created worktree for api")));
  assert.deepEqual(await prepareWorkspace({ ...plan, ready: ["api", "web"] }), ["api", "web"]);
  assert.equal(fs.readFileSync(path.join(plan.root, "api", "setup.log"), "utf8"), "ran\n", "already set up");
  assert.ok(lines.some((line) => line.startsWith("Reusing worktree for api")));
  assert.equal(run(api.main, "symbolic-ref", "--short", "HEAD"), "master");
}));

test("isolation settings have safe defaults and name their mistakes", () => {
  assert.deepEqual(normalizeIsolation(undefined, "a", ["x"]), { mode: "off", root: ".agent-worktrees", cleanup: "merged", repositories: [] });
  assert.equal(normalizeIsolation({ mode: "worktree", repositories: ["x"] }, "a", ["x"]).mode, "worktree");
  assert.throws(() => normalizeIsolation({ mode: "copy" }, "a", []), /isolation.mode/);
  assert.throws(() => normalizeIsolation({ cleanup: "soon" }, "a", []), /isolation.cleanup/);
  assert.throws(() => normalizeIsolation({ repositories: ["nope"] }, "a", ["x"]), /not in the application's repositories/);
});

const report = `Done.

\`\`\`json
{ "repositoriesChanged": ["core-api"], "implementationSummary": "x", "pullRequests": [{ "repository": "core-api", "url": "", "branch": "ACME-41763" }], "pullRequestBodies": [{ "repository": "core-api", "body": "## Summary\\n\\nx" }] }
\`\`\``;

test("a run works in its own worktrees: a new agent session, prompts that name them, and the main checkout left alone", scratch(async (dir) => {
  const { config, workspace, cleanup } = workspaceConfig();
  try {
    const api = repository(workspace, "core-api");
    fs.writeFileSync(path.join(api.main, "mine.txt"), "my work\n");
    const before = snapshot(api.main);
    const isolated = {
      ...config,
      applications: config.applications.map((app) => (app.projects.includes("ACME") ? { ...app, isolation: { mode: "worktree" as const, root: ".agent-worktrees", cleanup: "merged" as const, repositories: ["core-api"] } } : app)),
    };
    // A session from the planner, which worked in the main checkouts, cannot follow the run into the worktrees.
    const seeded = emptyState("ACME-41763", "acme");
    seeded.agentId = "planner-session";
    saveState(config.paths.stateDir, seeded);

    const calls: string[] = [];
    const prompts: string[] = [];
    const roots: string[] = [];
    const runners = (root: string, readable: string[] = []): AgentRunners =>
      fakeAgent({
        launch: async (_app, prompt) => {
          calls.push("launch");
          prompts.push(prompt);
          roots.push(`${root}|${readable.map((folder) => path.basename(folder)).join(",")}`);
          return { agentId: "coder-session", runId: "r" };
        },
        followUp: async (agentId, prompt) => {
          calls.push(`followUp:${agentId}`);
          prompts.push(prompt);
          return { agentId, runId: "r" };
        },
        waitForRun: async () => ({ id: "r", status: "FINISHED", result: report }),
        inWorkspace: runners,
      });
    const result = await runOrchestrator(
      parseArgs(["ACME-41763", "--only=code-only"]),
      deps(isolated, { tracker: fakeTracker(story("ACME-41763", { subtasks: stageSubtasks() })), agent: runners(workspace) })
    );
    const root = path.join(workspace, ".agent-worktrees", "ACME-41763");
    assert.deepEqual(calls.slice(0, 1), ["launch"], "a new session, not a follow-up of the planner's");
    assert.match(roots[0], new RegExp(`^${root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\|`));
    assert.match(prompts[0], /its own checkout of each repository it changes/);
    assert.ok(prompts[0].includes(path.join(root, "core-api")));
    assert.match(prompts[0], /Do not switch branches/);
    assert.equal(run(path.join(root, "core-api"), "symbolic-ref", "--short", "HEAD"), "ACME-41763");
    assert.equal(snapshot(api.main), before, "the user's checkout is exactly as it was");
    const saved = loadState(config.paths.stateDir, "ACME-41763");
    assert.deepEqual(saved?.workspace, { root, main: workspace, repositories: ["core-api"], ready: ["core-api"] });
    assert.equal(result.state?.workspace?.root, root);
  } finally {
    cleanup();
  }
}));

test("the run's worktrees are removed after the last merge, and kept when something is unpushed", scratch(async (dir) => {
  const { config, workspace, cleanup } = workspaceConfig();
  try {
    const api = repository(workspace, "core-api");
    const app = config.applications.find((item) => item.projects.includes("ACME"))!;
    const state = emptyState("ACME-9", "acme");
    const root = path.join(workspace, ".agent-worktrees", "ACME-9");
    const worktree = path.join(root, "core-api");
    await ensureWorktree({ main: api.main, dir: worktree, branch: "ACME-9", base: "master" });
    run(worktree, "push", "-u", "origin", "ACME-9");
    state.workspace = { root, main: workspace, repositories: ["core-api"], ready: ["core-api"] };
    state.pullRequests = [{ repository: "core-api", url: "https://bitbucket.org/acme-team/core-api/pull-requests/1", branch: "ACME-9" }];
    const context = { app: { ...app, isolation: { ...app.isolation, cleanup: "merged" as const } }, state, config, scope: { branch: "ACME-9" }, log: () => {} } as unknown as Parameters<typeof cleanupWorkspace>[0];

    await cleanupWorkspace(context);
    assert.equal(fs.existsSync(worktree), true, "not merged yet");
    state.merges = [{ repository: "core-api", url: state.pullRequests[0].url!, merged: true, at: "" }];
    fs.writeFileSync(path.join(worktree, "wip.txt"), "x\n");
    await cleanupWorkspace(context);
    assert.equal(fs.existsSync(worktree), true, "uncommitted work is kept");
    assert.equal(state.workspace.removed, undefined);
    fs.rmSync(path.join(worktree, "wip.txt"));
    await cleanupWorkspace(context);
    assert.equal(fs.existsSync(worktree), false);
    assert.equal(fs.existsSync(root), false);
    assert.equal(state.workspace.removed, true);
  } finally {
    cleanup();
  }
}));

test("a deploy is refused before Jenkins is called when the branch was never pushed", scratch(async (dir) => {
  const workspace = path.join(dir, "ws");
  fs.mkdirSync(workspace);
  const api = repository(workspace, "api");
  repository(workspace, "web");
  const app = { repositories: [{ name: "api", path: "api" }, { name: "web", path: "web" }, { name: "gone", path: "gone" }] } as never;
  const check = (repositories: string[], ref = "K-30") => assertBranchesPushed({ workspaceRoot: workspace, app, repositories, ref });

  run(api.main, "checkout", "-b", "K-30");
  await assert.rejects(() => check(["api"]), /Branch K-30 is not on the remote for api, so Jenkins could not check it out\. It was never pushed/);
  await assert.rejects(() => check(["api", "web", "api"]), /for api, web/);
  await check(["gone", "unknown-repo"]);
  await check([], "K-30");
  await check(["api", "web"], "master");
  run(api.main, "push", "-u", "origin", "K-30");
  await check(["api"]);
  await assert.rejects(() => check(["api", "web"]), /for web/, "only the repository that lacks the branch is named");
}));

test("a run stacked on another story's branch is planned on that code, and a repository without the branch starts from the default", scratch(async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  try {
    const api = repository(workspace, "core-api");
    repository(workspace, "web-app");
    // The story below this one changed only core-api, so only core-api has its branch.
    run(api.main, "checkout", "-b", "ACME-1");
    fs.writeFileSync(path.join(api.main, "from-acme-1.txt"), "x\n");
    run(api.main, "add", "-A");
    run(api.main, "commit", "-m", "ACME-1");
    run(api.main, "push", "origin", "ACME-1");
    run(api.main, "checkout", "master");
    const isolation = { mode: "worktree" as const, root: ".agent-worktrees", cleanup: "never" as const, repositories: ["core-api", "web-app"] };
    const isolated = { ...config, applications: config.applications.map((app) => (app.projects.includes("ACME") ? { ...app, isolation } : app)) };
    const original = isolated.applications.find((item) => item.projects.includes("ACME"))!;
    const context = {
      app: { ...withExplicitBase(original), default_branch: "ACME-1" },
      state: emptyState("ACME-2", "acme"),
      stories: [],
      config: isolated,
      scope: { branch: "ACME-2", localWorkspace: true },
      deps: { agent: { inWorkspace: () => ({}) } },
      log: () => {},
    } as unknown as Parameters<typeof ensureWorkspace>[0];

    assert.equal(needsWorkspace("impact_analysis", context), true, "planned in its own checkouts");
    assert.equal(needsWorkspace("impact_analysis", { ...context, app: original }), false, "a run from the default branch plans in the main checkouts, as before");
    await ensureWorkspace(context);
    const root = path.join(workspace, ".agent-worktrees", "ACME-2");
    assert.equal(fs.existsSync(path.join(root, "core-api", "from-acme-1.txt")), true);
    assert.equal(run(path.join(root, "web-app"), "rev-parse", "HEAD"), run(path.join(workspace, "web-app"), "rev-parse", "origin/master"));
    assert.equal(baseOf(context.app, "core-api"), "ACME-1");
    assert.equal(baseOf(context.app, "web-app"), "master", "its pull request goes to the default branch");
  } finally {
    cleanup();
  }
}));

test("a story started from the story before it gets its branch from that story, while its pull request still goes to the base", scratch(async () => {
  const { config, workspace, cleanup } = workspaceConfig();
  try {
    const api = repository(workspace, "core-api");
    repository(workspace, "web-app");
    run(api.main, "checkout", "-b", "ACME-1");
    fs.writeFileSync(path.join(api.main, "from-acme-1.txt"), "x\n");
    run(api.main, "add", "-A");
    run(api.main, "commit", "-m", "ACME-1");
    run(api.main, "push", "origin", "ACME-1");
    run(api.main, "checkout", "master");
    const isolation = { mode: "worktree" as const, root: ".agent-worktrees", cleanup: "never" as const, repositories: ["core-api", "web-app"] };
    const isolated = { ...config, applications: config.applications.map((app) => (app.projects.includes("ACME") ? { ...app, isolation } : app)) };
    const app = isolated.applications.find((item) => item.projects.includes("ACME"))!;
    const context = {
      app,
      state: emptyState("ACME-2", "acme"),
      stories: [],
      config: isolated,
      scope: { branch: "ACME-2", localWorkspace: true, startFrom: "ACME-1" },
      deps: { agent: { inWorkspace: () => ({}) } },
      log: () => {},
    } as unknown as Parameters<typeof ensureWorkspace>[0];

    assert.equal(needsWorkspace("impact_analysis", context), true, "planned on the code it builds on");
    await ensureWorkspace(context);
    const root = path.join(workspace, ".agent-worktrees", "ACME-2");
    assert.equal(fs.existsSync(path.join(root, "core-api", "from-acme-1.txt")), true, "core-api starts from ACME-1");
    assert.equal(run(path.join(root, "web-app"), "rev-parse", "HEAD"), run(path.join(workspace, "web-app"), "rev-parse", "origin/master"), "web-app has no ACME-1, so it starts from the base");
    assert.deepEqual(context.state.workspace?.starts, { "core-api": "ACME-1" });
    assert.equal(baseOf(changeBaseApp(context), "core-api"), "ACME-1", "the change is read against where it started");
    assert.equal(baseOf(changeBaseApp(context), "web-app"), "master");
    assert.equal(baseOf(context.app, "core-api"), "master", "the pull request goes to the base");
  } finally {
    cleanup();
  }
}));
