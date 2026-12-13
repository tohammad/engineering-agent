import fs from "node:fs";
import path from "node:path";
import { loadEnv } from "../../platform/config/env.js";
import { loadConfig } from "../../platform/config/index.js";
import { git } from "../../platform/workspace/git.js";
import { activeRuns, purgeWorktrees } from "../../platform/workspace/purge.js";
import { listStates } from "../../pipeline/core/state.js";

/**
 * npm run isolation -- check [--app=<id>] [--offline]
 * Checks that each repository a run may need can get a worktree: a git checkout with an origin and the base branch.
 * Creates and changes nothing. --offline skips asking the remote.
 *
 * npm run isolation -- purge [--older-than=7d] [--dry-run] [--app=<id>]
 * Removes the worktrees of old runs where nothing would be lost (no uncommitted files, every commit on the remote). Branches stay.
 */
async function main() {
  loadEnv();
  const config = loadConfig();
  const args = process.argv.slice(2);
  if (args[0] && args[0] !== "check" && args[0] !== "purge") throw new Error("Usage: npm run isolation -- check [--app=<id>] [--offline] | purge [--older-than=7d] [--dry-run]");
  const wanted = args.find((arg) => arg.startsWith("--app="))?.slice(6);
  const offline = args.includes("--offline");
  const apps = config.applications.filter((app) => app.enabled && (!wanted || app.id === wanted));
  if (apps.length === 0) throw new Error("No enabled application matches.");

  if (args[0] === "purge") {
    const days = Number(/^--older-than=(\d+)d$/.exec(args.find((arg) => arg.startsWith("--older-than=")) ?? "")?.[1] ?? 7);
    for (const app of apps.filter((item) => item.isolation.mode === "worktree")) {
      const states = listStates(config.paths.stateDir);
      const lines = await purgeWorktrees({
        root: path.resolve(config.paths.workspaceRoot, app.isolation.root),
        workspaceRoot: config.paths.workspaceRoot,
        repositories: app.repositories,
        olderThanMs: days * 86_400_000,
        // A run with a stage in progress, or saved in the last two hours, is left alone.
        isActive: activeRuns(states),
        dryRun: args.includes("--dry-run"),
      });
      console.log(`\n${app.name}: worktrees older than ${days} days${args.includes("--dry-run") ? " (dry run, nothing removed)" : ""}`);
      for (const line of lines) console.log(`  ${line.action.padEnd(12)} ${line.run}${line.why ? `  (${line.why})` : ""}`);
      if (lines.length === 0) console.log("  none");
    }
    return;
  }

  let problems = 0;
  for (const app of apps) {
    console.log(`\n${app.name} (${app.id}): isolation ${app.isolation.mode}`);
    if (app.isolation.mode === "off") {
      console.log("  Runs edit the checkouts in place. Set isolation.mode: worktree in application.yaml to give each run its own.");
      continue;
    }
    console.log(`  Worktrees go in ${path.resolve(config.paths.workspaceRoot, app.isolation.root)}, one folder per run. Cleanup: ${app.isolation.cleanup}.`);
    for (const repo of app.repositories) {
      const main = path.join(config.paths.workspaceRoot, repo.path);
      const notes: string[] = [];
      let bad = false;
      if (!fs.existsSync(path.join(main, ".git"))) {
        console.log(`  ${repo.name}: no git checkout at ${main}`);
        problems += 1;
        continue;
      }
      const origin = await git(main, ["remote", "get-url", "origin"]);
      if (origin.code !== 0) {
        notes.push("no remote named origin");
        bad = true;
      }
      if (!offline && !bad) {
        const base = await git(main, ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${repo.baseBranch || app.default_branch}`]);
        if (base.code !== 0) {
          notes.push(`origin has no branch ${repo.baseBranch || app.default_branch}${base.stderr ? ` (${base.stderr.split("\n")[0]})` : ""}`);
          bad = true;
        }
      }
      const status = await git(main, ["status", "--porcelain=v1"]);
      const branch = (await git(main, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout;
      notes.push(`on ${branch}${status.stdout ? `, ${status.stdout.split("\n").length} uncommitted paths (left alone)` : ""}`);
      if (repo.baseBranch) notes.push(`stories start from ${repo.baseBranch}`);
      notes.push(repo.setup.length ? `setup: ${repo.setup.join(" && ")}` : "no setup commands");
      if (repo.copy.length) notes.push(`copies ${repo.copy.join(", ")}`);
      if (repo.share.length) notes.push(`shares ${repo.share.map((rule) => `${rule.path} (${rule.mode})`).join(", ")} when ${[...new Set(repo.share.flatMap((rule) => rule.same))].join(" and ")} match`);
      if (app.isolation.repositories.includes(repo.name)) notes.push("default when the plan names none");
      console.log(`  ${repo.name}: ${bad ? "PROBLEM " : "ok "}${notes.join("; ")}`);
      if (bad) problems += 1;
    }
  }
  console.log(problems ? `\n${problems} problem${problems === 1 ? "" : "s"} found.` : "\nWorktrees can be made for every repository.");
  process.exit(problems ? 1 : 0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
