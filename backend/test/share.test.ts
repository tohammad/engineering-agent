import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeApplication } from "../src/platform/config/application.js";
import { remainingSetup, shareFolders } from "../src/platform/workspace/share.js";
import { purgeWorktrees } from "../src/platform/workspace/purge.js";
import type { ShareRule } from "../src/types.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A remote, a main checkout with an installed (ignored) node_modules, and a worktree of a new branch. */
function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "share-"));
  const remote = path.join(base, "remote.git");
  const main = path.join(base, "main");
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", main]);
  git(main, "config", "user.email", "t@example.com");
  git(main, "config", "user.name", "t");
  git(main, "remote", "add", "origin", remote);
  fs.writeFileSync(path.join(main, ".gitignore"), "node_modules\n");
  fs.writeFileSync(path.join(main, "package.json"), '{"name":"x"}');
  fs.writeFileSync(path.join(main, "package-lock.json"), "lock-1");
  git(main, "add", ".");
  git(main, "commit", "-qm", "first");
  git(main, "push", "-q", "origin", "main");
  fs.mkdirSync(path.join(main, "node_modules", "dep"), { recursive: true });
  fs.writeFileSync(path.join(main, "node_modules", "dep", "index.js"), "module.exports = 1");
  const dir = path.join(base, "runs", "S-1", "main");
  git(main, "worktree", "add", "-q", "-b", "S-1", dir, "main");
  return { base, main, dir };
}
const rule = (extra: Partial<ShareRule> = {}): ShareRule => ({ path: "node_modules", mode: "hardlink", same: ["package.json", "package-lock.json"], insteadOf: "npm ci", ...extra });

test("a hardlink share gives the worktree the installed folder at no cost, and changes there do not reach the main checkout", async () => {
  const { main, dir } = fixture();
  const messages: string[] = [];
  const applied = await shareFolders(main, dir, [rule()], (m) => messages.push(m));
  assert.equal(applied.length, 1);
  const copy = path.join(dir, "node_modules", "dep", "index.js");
  assert.equal(fs.readFileSync(copy, "utf8"), "module.exports = 1");
  assert.equal(fs.statSync(copy).ino, fs.statSync(path.join(main, "node_modules", "dep", "index.js")).ino, "the same bytes on disk");
  fs.rmSync(path.join(dir, "node_modules", "dep"), { recursive: true });
  fs.writeFileSync(path.join(dir, "node_modules", "added.js"), "x");
  assert.ok(fs.existsSync(path.join(main, "node_modules", "dep", "index.js")), "deleting in the worktree leaves the main checkout alone");
  assert.ok(!fs.existsSync(path.join(main, "node_modules", "added.js")));
});

test("a link share points at the main folder itself", async () => {
  const { main, dir } = fixture();
  await shareFolders(main, dir, [rule({ mode: "link" })], () => {});
  assert.ok(fs.lstatSync(path.join(dir, "node_modules")).isSymbolicLink());
});

test("nothing is shared when the dependency files differ, so the caller installs", async () => {
  const { main, dir } = fixture();
  fs.writeFileSync(path.join(dir, "package-lock.json"), "lock-2");
  const messages: string[] = [];
  assert.deepEqual(await shareFolders(main, dir, [rule()], (m) => messages.push(m)), []);
  assert.ok(!fs.existsSync(path.join(dir, "node_modules")));
  assert.match(messages[0], /differ from the main checkout/);
});

test("nothing is shared when the main checkout has no installed folder, the worktree has one, or git does not ignore the path", async () => {
  const { main, dir } = fixture();
  assert.deepEqual(await shareFolders(main, dir, [rule({ path: "missing" })], () => {}), []);
  fs.mkdirSync(path.join(dir, "node_modules"));
  assert.deepEqual(await shareFolders(main, dir, [rule()], () => {}), []);
  fs.mkdirSync(path.join(main, "build"));
  assert.deepEqual(await shareFolders(main, dir, [rule({ path: "build" })], () => {}), [], "build is not ignored in this repository");
  assert.deepEqual(await shareFolders(main, dir, [rule({ path: "../outside" })], () => {}), []);
});

test("the setup commands a shared folder replaces are dropped, the others stay", () => {
  const setup = ["npm ci --ignore-scripts", "npm run build"];
  assert.deepEqual(remainingSetup(setup, [rule()]), ["npm run build"]);
  assert.deepEqual(remainingSetup(setup, []), setup);
});

test("share rules are checked when the application is read", () => {
  const repo = (share: unknown) => normalizeApplication({ id: "a", scm: { provider: "github", namespace: "acme" }, repositories: [{ name: "r", share }] } as never).repositories[0].share;
  assert.deepEqual(repo([{ path: "node_modules", same: ["package.json", "package-lock.json"], instead_of: "npm ci" }]), [{ path: "node_modules", mode: "hardlink", same: ["package.json", "package-lock.json"], insteadOf: "npm ci" }]);
  assert.throws(() => repo([{ path: "../x", same: ["a"] }]), /inside the repository/);
  assert.throws(() => repo([{ path: "node_modules" }]), /same needs/);
  assert.throws(() => repo([{ path: "node_modules", same: ["a"], mode: "copy" }]), /hardlink or link/);
});

test("purge removes only worktrees where nothing would be lost, and a dry run removes nothing", async () => {
  const { main, dir, base } = fixture();
  const root = path.join(base, "runs");
  const options = { root, workspaceRoot: base, repositories: [{ name: "main", path: "main" }], olderThanMs: 0, isActive: () => false, dryRun: true };
  // Branch S-1 has no commit of its own, so it is not ahead of origin/main... but origin has no S-1 branch yet.
  assert.match((await purgeWorktrees(options))[0].why ?? "", /origin has no branch S-1/);
  git(dir, "push", "-q", "origin", "S-1");
  assert.equal((await purgeWorktrees(options))[0].action, "would remove");
  assert.ok(fs.existsSync(dir), "a dry run removes nothing");
  fs.writeFileSync(path.join(dir, "new.txt"), "unsaved");
  assert.match((await purgeWorktrees({ ...options, dryRun: false }))[0].why ?? "", /uncommitted/);
  fs.rmSync(path.join(dir, "new.txt"));
  assert.equal((await purgeWorktrees({ ...options, isActive: () => true }))[0].why, "the run is working or was used recently");
  assert.equal((await purgeWorktrees({ ...options, dryRun: false }))[0].action, "removed");
  assert.ok(!fs.existsSync(dir));
  assert.ok(fs.existsSync(path.join(main, "package.json")), "the main checkout is untouched");
});

test("the worktree list says what each run takes, and what can be removed", async () => {
  const { listRunWorktrees } = await import("../src/platform/workspace/purge.js");
  const { dir, base } = fixture();
  const options = { root: path.join(base, "runs"), workspaceRoot: base, repositories: [{ name: "main", path: "main" }], isActive: () => false };
  let [item] = await listRunWorktrees(options);
  assert.equal(item.run, "S-1");
  assert.deepEqual(item.repositories, ["main"]);
  assert.ok(item.sizeBytes > 0);
  assert.equal(item.removable, false);
  assert.match(item.why ?? "", /origin has no branch S-1/);
  git(dir, "push", "-q", "origin", "S-1");
  [item] = await listRunWorktrees(options);
  assert.equal(item.removable, true);
  [item] = await listRunWorktrees({ ...options, isActive: () => true });
  assert.equal(item.removable, false);
  assert.equal(item.active, true);
});

test("the purge route removes only the runs asked for and never one that would lose work", async () => {
  const { workspaceRoutes } = await import("../src/interfaces/server/routes/workspaces.js");
  const { dir, base } = fixture();
  const other = path.join(base, "runs", "S-2", "main");
  git(path.join(base, "main"), "worktree", "add", "-q", "-b", "S-2", other, "main");
  git(dir, "push", "-q", "origin", "S-1");
  git(other, "push", "-q", "origin", "S-2");
  fs.writeFileSync(path.join(other, "unsaved.txt"), "mine");
  const config = { paths: { workspaceRoot: base, stateDir: path.join(base, "state") }, applications: [{ id: "a", name: "A", enabled: true, isolation: { mode: "worktree", root: "runs" }, repositories: [{ name: "main", path: "main" }] }] };
  const call = async (method: string, pathname: string, body: Record<string, unknown> = {}) => {
    let sent: { status: number; payload: any } | undefined;
    const ctx = { config, send: (_r: unknown, status: number, payload: unknown) => { sent = { status, payload }; }, readBody: async () => body } as never;
    await workspaceRoutes(ctx, { method } as never, {} as never, new URL(`http://x${pathname}`));
    return sent!;
  };
  const listed = await call("GET", "/api/workspaces");
  assert.deepEqual(listed.payload.applications[0].runs.map((r: any) => [r.run, r.removable]), [["S-1", true], ["S-2", false]]);
  assert.equal((await call("POST", "/api/workspaces/purge", { application: "a", runs: [] })).status, 400);
  assert.equal((await call("POST", "/api/workspaces/purge", { application: "nope", runs: ["S-1"] })).status, 404);
  const done = await call("POST", "/api/workspaces/purge", { application: "a", runs: ["S-1", "S-2", "../x"] });
  assert.deepEqual(done.payload.results.map((r: any) => [r.run, r.action]), [["S-1", "removed"], ["S-2", "kept"]]);
  assert.ok(done.payload.freedBytes > 0);
  assert.ok(!fs.existsSync(dir));
  assert.ok(fs.existsSync(other), "uncommitted work is never removed, even when asked for by name");
});
