import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AdhocRuns } from "../src/features/adhoc/index.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();

/** A remote with a sandbox branch and a master, a checkout of it, and an AdhocRuns whose agent writes the file the test says. */
function setup(options: { pushBranches?: string[]; edit?: (dir: string) => void; deploy?: (record: any) => Promise<string[]> } = {}) {
  const notices: string[] = [];
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "adhoc-"));
  const remote = path.join(root, "remote.git");
  fs.mkdirSync(remote);
  sh(remote, "init", "--bare", "-b", "master");
  const workspace = path.join(root, "ws");
  const main = path.join(workspace, "web");
  fs.mkdirSync(workspace);
  sh(workspace, "clone", remote, "web");
  fs.writeFileSync(path.join(main, "app.txt"), "one\n");
  sh(main, "add", "-A");
  sh(main, "commit", "-m", "first");
  sh(main, "push", "origin", "HEAD:refs/heads/master");
  sh(main, "push", "origin", "HEAD:refs/heads/sandbox");
  const app: any = { id: "acme", name: "Acme", enabled: true, default_branch: "master", repositories: [{ name: "web", path: "web", setup: [], copy: [], share: [] }], isolation: { root: ".wt" }, delivery: { adhoc: { pushBranches: options.pushBranches ?? ["sandbox"] } } };
  const prompts: string[] = [];
  const runs = new AdhocRuns({
    stateDir: path.join(root, "state"),
    workspaceRoot: workspace,
    applications: () => [app],
    security: () => ({ secrets: "block", extraPatterns: [] }) as any,
    notify: (kind) => void notices.push(kind),
    ...(options.deploy ? { deploy: async (_app: unknown, record: any) => options.deploy!(record) } : {}),
    agentFor: () =>
      ({
        inWorkspace: (dir: string) => ({
          launch: async (_app: unknown, prompt: string) => {
            prompts.push(prompt);
            (options.edit ?? ((worktree: string) => fs.writeFileSync(path.join(worktree, "tab.txt"), "Order Summary tab\n")))(path.join(dir, "web"));
            return { agentId: "a", runId: "r" };
          },
          waitForRun: async () => ({ id: "r", status: "FINISHED", result: "Add the Order Summary tab back\nRan nothing." }),
        }),
      }) as any,
  });
  return { root, remote, main, runs, prompts, notices, app };
}

const settled = async (runs: AdhocRuns, id: string) => {
  for (let i = 0; i < 200; i += 1) {
    const record = runs.get(id)!;
    if (record.status !== "running") return record;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("still running");
};

test("an ad hoc change is made in its own worktree, read as a diff, and pushed to the branch only after approval", async () => {
  const { runs, remote, main, prompts } = setup();
  const started = await runs.start("dana", { applicationId: "acme", repository: "web", branch: "sandbox", request: "add the Order Summary tab back in Sandbox" });
  const ready = await settled(runs, started.id);
  assert.equal(ready.status, "ready", ready.error);
  assert.match(ready.diff!, /Order Summary tab/);
  assert.match(ready.diffStat!, /tab\.txt/);
  assert.match(prompts[0], /add the Order Summary tab back in Sandbox/);
  assert.equal(fs.existsSync(path.join(main, "tab.txt")), false, "the main checkout is untouched");
  assert.equal(sh(remote, "ls-tree", "--name-only", "sandbox"), "app.txt", "nothing is pushed before approval");

  const pushed = await runs.approve(started.id, "dana");
  assert.equal(pushed.status, "pushed");
  assert.deepEqual(sh(remote, "ls-tree", "--name-only", "sandbox").split("\n"), ["app.txt", "tab.txt"]);
  assert.equal(sh(remote, "ls-tree", "--name-only", "master"), "app.txt", "other branches are untouched");
  assert.match(sh(remote, "log", "-1", "--format=%B", "sandbox"), /Add the Order Summary tab back[\s\S]*approved by dana/);
  assert.equal(sh(main, "branch", "--list", "adhoc/*"), "", "the work branch is removed");
});

test("a branch that is not on the allowlist is refused before anything is made", async () => {
  const { runs } = setup({ pushBranches: ["sandbox"] });
  await assert.rejects(runs.start("dana", { applicationId: "acme", repository: "web", branch: "master", request: "x" }), /not a branch ad hoc changes may be pushed to/);
  const none = setup({ pushBranches: [] });
  await assert.rejects(none.runs.start("dana", { applicationId: "acme", repository: "web", branch: "sandbox", request: "x" }), /None is set/);
});

test("a request with a secret is refused, and an empty one too", async () => {
  const { runs } = setup();
  await assert.rejects(runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "use key AKIAIOSFODNN7EXAMPLE" }), /contains/);
  await assert.rejects(runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "  " }), /Write what to change/);
});

test("when the agent changes nothing, nothing is offered to push", async () => {
  const { runs } = setup({ edit: () => {} });
  const started = await runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "do the impossible" });
  assert.equal((await settled(runs, started.id)).status, "nothing");
  await assert.rejects(runs.approve(started.id, "h"), /nothing to push/);
});

test("a branch that moved since the change was made is not overwritten", async () => {
  const { runs, remote, main } = setup();
  const started = await runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "add the tab" });
  await settled(runs, started.id);
  const other = path.join(path.dirname(remote), "other");
  sh(path.dirname(remote), "clone", "-b", "sandbox", remote, other);
  fs.writeFileSync(path.join(other, "later.txt"), "someone else\n");
  sh(other, "add", "-A");
  sh(other, "commit", "-m", "later");
  sh(other, "push", "origin", "sandbox");
  await assert.rejects(runs.approve(started.id, "h"), /new commits/);
  assert.deepEqual(sh(remote, "ls-tree", "--name-only", "sandbox").split("\n"), ["app.txt", "later.txt"]);
  assert.equal(runs.get(started.id)!.status, "failed");
  void main;
});

test("discarding removes the worktree and pushes nothing, and branches are listed with the allowed ones first", async () => {
  const { runs, remote, main } = setup();
  const listed = await runs.branches("acme", "web");
  assert.deepEqual(listed.branches, [{ name: "sandbox", pushAllowed: true }, { name: "master", pushAllowed: false }]);
  const started = await runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "add the tab" });
  await settled(runs, started.id);
  assert.equal((await runs.discard(started.id)).status, "discarded");
  assert.equal(sh(remote, "ls-tree", "--name-only", "sandbox"), "app.txt");
  assert.equal(sh(main, "worktree", "list").split("\n").length, 1);
});

test("people are told when a change is ready, and when its deploy ends", async () => {
  const { runs, notices, app } = setup({ deploy: async () => ["acme-pentest #12: SUCCESS"] });
  app.delivery.adhoc.deployEnvironment = "sandbox";
  const started = await runs.start("h@x.com", { applicationId: "acme", repository: "web", branch: "sandbox", request: "add the tab" });
  await settled(runs, started.id);
  assert.deepEqual(notices, ["ready"]);
  await runs.approve(started.id, "h@x.com");
  for (let i = 0; i < 100 && runs.get(started.id)!.deployment?.state === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(notices, ["ready", "deployed"]);
  assert.equal(runs.get(started.id)!.deployment?.state, "done");
});

test("a failed deploy is told as failed, and a push with no deploy is told as pushed", async () => {
  const failing = setup({ deploy: async () => { throw new Error("build broke"); } });
  failing.app.delivery.adhoc.deployEnvironment = "sandbox";
  const a = await failing.runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "x" });
  await settled(failing.runs, a.id);
  await failing.runs.approve(a.id, "h");
  for (let i = 0; i < 100 && failing.runs.get(a.id)!.deployment?.state === "running"; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(failing.notices, ["ready", "deploy_failed"]);
  const plain = setup();
  const b = await plain.runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "x" });
  await settled(plain.runs, b.id);
  await plain.runs.approve(b.id, "h");
  assert.deepEqual(plain.notices, ["ready", "pushed"]);
});

test("a repository whose commit hook wants a task id is satisfied from the branch name, and the hook is never skipped", async () => {
  const { runs, remote, main } = setup({ pushBranches: ["PROJ-40906-ai-thermo"] });
  sh(main, "push", "origin", "HEAD:refs/heads/PROJ-40906-ai-thermo");
  const hooks = path.join(main, ".git", "hooks");
  fs.writeFileSync(path.join(hooks, "commit-msg"), '#!/bin/sh\ngrep -Eq "^[A-Z]+-[0-9]+: " "$1" || { echo "the commit message must provide a task id" >&2; exit 1; }\n', { mode: 0o755 });
  const started = await runs.start("h", { applicationId: "acme", repository: "web", branch: "PROJ-40906-ai-thermo", request: "add the tab" });
  await settled(runs, started.id);
  await runs.approve(started.id, "h");
  assert.match(sh(remote, "log", "-1", "--format=%s", "PROJ-40906-ai-thermo"), /^PROJ-40906: /);
});

test("a commit the hook refuses leaves the change waiting, with the hook's words, and pushes nothing", async () => {
  const { runs, remote, main } = setup();
  fs.writeFileSync(path.join(main, ".git", "hooks", "commit-msg"), '#!/bin/sh\necho "no task id here" >&2\nexit 1\n', { mode: 0o755 });
  const started = await runs.start("h", { applicationId: "acme", repository: "web", branch: "sandbox", request: "add the tab" });
  await settled(runs, started.id);
  await assert.rejects(runs.approve(started.id, "h"), /no task id here/);
  assert.equal(runs.get(started.id)!.status, "ready");
  assert.equal(sh(remote, "ls-tree", "--name-only", "sandbox"), "app.txt");
});
