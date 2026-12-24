import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { withoutServiceSecrets } from "../config/env.js";
import { Repository } from "../../types.js";
import { git, gitOrThrow } from "./git.js";
import { remainingSetup, shareFolders } from "./share.js";

const remote = "origin";

export interface WorktreeRequest {
  /** The repository's checkout in the workspace. Its files are never changed. */
  main: string;
  /** Where this run's worktree goes. */
  dir: string;
  branch: string;
  /** The branch a new story branch starts from. */
  base: string;
}

/**
 * Gives a story its own checkout of a repository, on its own branch, without touching the main checkout's files,
 * branch, index, stash or untracked files. Reuses the worktree of an earlier attempt. Refuses to guess when the
 * branch is checked out somewhere else, or when the local and remote copies of it have diverged.
 */
export async function ensureWorktree(request: WorktreeRequest): Promise<{ created: boolean }> {
  const { main, dir, branch, base } = request;
  if (!fs.existsSync(path.join(main, ".git"))) {
    throw new Error(`${main} is not a git checkout. Clone the repository there first.`);
  }
  await gitOrThrow(main, ["fetch", remote, `+refs/heads/${base}:refs/remotes/${remote}/${base}`], `Fetching ${base}`);
  await gitOrThrow(main, ["rev-parse", "--verify", "--quiet", `refs/remotes/${remote}/${base}^{commit}`], `Base branch ${remote}/${base} does not exist,`);

  const onRemote = await remoteHasBranch(main, branch);
  if (onRemote) await gitOrThrow(main, ["fetch", remote, `+refs/heads/${branch}:refs/remotes/${remote}/${branch}`], `Fetching ${branch}`);
  const onLocal = (await git(main, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`])).code === 0;

  if (onLocal && onRemote) {
    const counts = await gitOrThrow(main, ["rev-list", "--left-right", "--count", `refs/heads/${branch}...refs/remotes/${remote}/${branch}`], "Comparing branches");
    const [localOnly, remoteOnly] = counts.split(/\s+/).map(Number);
    if (localOnly > 0 && remoteOnly > 0) {
      throw new Error(`${branch} has diverged from ${remote}/${branch} in ${main} (${localOnly} local-only, ${remoteOnly} remote-only commits). Resolve it by hand; nothing was changed.`);
    }
  }

  const registered = await registeredWorktrees(main);
  const resolved = path.resolve(dir);
  const here = registered.find((item) => path.resolve(item.path) === resolved);
  if (fs.existsSync(dir)) {
    if (!here) throw new Error(`${dir} exists but is not a worktree of ${main}. Not touching it.`);
  } else {
    const elsewhere = registered.find((item) => item.branch === `refs/heads/${branch}`);
    if (elsewhere) throw new Error(`${branch} is already checked out at ${elsewhere.path}. Switch that checkout to another branch, or remove it, then resume.`);
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    if (onLocal) await gitOrThrow(main, ["worktree", "add", dir, branch], "Creating the worktree");
    else if (onRemote) await gitOrThrow(main, ["worktree", "add", "--track", "-b", branch, dir, `refs/remotes/${remote}/${branch}`], "Creating the worktree");
    else await gitOrThrow(main, ["worktree", "add", "--no-track", "-b", branch, dir, `refs/remotes/${remote}/${base}`], "Creating the worktree");
  }

  // Fast-forward only: take commits the remote has and the worktree lacks, never rewrite.
  if (onRemote) await gitOrThrow(dir, ["merge", "--ff-only", `refs/remotes/${remote}/${branch}`], `Fast-forwarding ${branch} to ${remote}/${branch}`);
  return { created: !here };
}

/** Whether the remote has this branch. */
export async function remoteHasBranch(main: string, branch: string): Promise<boolean> {
  // ls-remote exits 0 when the branch exists, 2 when it does not, and anything else is a real error.
  const listed = await git(main, ["ls-remote", "--exit-code", "--heads", remote, `refs/heads/${branch}`]);
  if (listed.code !== 0 && listed.code !== 2) throw new Error(`Could not ask ${remote} about ${branch}: ${listed.stderr || `git exited ${listed.code}`}`);
  return listed.code === 0;
}

async function registeredWorktrees(main: string) {
  const text = await gitOrThrow(main, ["worktree", "list", "--porcelain"], "Listing worktrees");
  const items: Array<{ path: string; branch?: string }> = [];
  for (const block of text.split(/\n\n+/)) {
    const lines = block.split("\n");
    const worktree = lines.find((line) => line.startsWith("worktree "));
    if (!worktree) continue;
    items.push({ path: worktree.slice("worktree ".length), branch: lines.find((line) => line.startsWith("branch "))?.slice("branch ".length) });
  }
  return items;
}

/**
 * Removes a worktree only when nothing would be lost: no uncommitted files, and every commit is on the remote branch.
 * The branch itself stays. Returns false when it was left in place.
 */
export async function removeWorktreeIfSafe(main: string, dir: string, branch: string): Promise<boolean> {
  if (!fs.existsSync(dir)) return true;
  if (await whyNotRemovable(dir, branch)) return false;
  return (await git(main, ["worktree", "remove", dir])).code === 0;
}

/** Why removing a worktree would lose something, or null when nothing would be lost. */
export async function whyNotRemovable(dir: string, branch: string): Promise<string | null> {
  if ((await git(dir, ["status", "--porcelain=v1", "--untracked-files=all"])).stdout) return "it has uncommitted files";
  const ahead = await git(dir, ["rev-list", "--count", `refs/remotes/${remote}/${branch}..HEAD`]);
  if (ahead.code !== 0) return `${remote} has no branch ${branch}, so its commits exist only here`;
  if (Number(ahead.stdout) > 0) return `${ahead.stdout} commit${ahead.stdout === "1" ? "" : "s"} not on ${remote}`;
  return null;
}

/** Repositories of the application whose name appears in this text as a whole word, so api is not found inside api-ui. */
export function repositoriesNamed(text: string, repositories: Array<Pick<Repository, "name">>) {
  return repositories
    .map((repo) => repo.name)
    .filter((name) => new RegExp(`(?<![\\w.-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`).test(text));
}

/**
 * The repositories a plan changes, read from its subtask document: the heading of each subtask and its Component line
 * name the repository. Mentions in descriptions do not count.
 */
export function repositoriesInSubtasks(markdown: string, repositories: Array<Pick<Repository, "name">>) {
  const lines = markdown.split("\n").filter((line) => /^#{2,3}\s+Subtask\b/i.test(line) || /^\*\*Component:\*\*/i.test(line));
  return repositoriesNamed(lines.join("\n"), repositories);
}

/** Runs a repository's setup command in its worktree, such as npm ci. Output is kept for the error only. */
export function runSetup(command: string, cwd: string, timeoutMinutes = 20): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile("bash", ["-c", command], { cwd, timeout: timeoutMinutes * 60_000, maxBuffer: 32 * 1024 * 1024, env: withoutServiceSecrets() }, (error, stdout, stderr) => {
      if (!error) return resolve();
      const tail = `${stdout}\n${stderr}`.trim().split("\n").slice(-40).join("\n");
      reject(new Error(`Setup command "${command}" failed in ${cwd}.\n${tail}`));
    });
  });
}

/** Copies files a repository ignores in git, such as a lockfile, from the main checkout, when the worktree lacks them. */
export function copyMissing(main: string, dir: string, files: string[]) {
  const copied: string[] = [];
  for (const file of files) {
    const source = path.resolve(main, file);
    const target = path.resolve(dir, file);
    // A file outside the repository is never copied.
    if (!source.startsWith(path.resolve(main) + path.sep) || !target.startsWith(path.resolve(dir) + path.sep)) continue;
    if (fs.existsSync(source) && !fs.existsSync(target)) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.copyFileSync(source, target);
      copied.push(file);
    }
  }
  return copied;
}

export interface WorkspacePlan {
  app: { repositories: Array<Pick<Repository, "name" | "path" | "setup" | "copy"> & Partial<Pick<Repository, "share" | "baseBranch">>> };
  /** The workspace holding the main checkouts. */
  workspaceRoot: string;
  /** This run's folder. Each repository's worktree is <root>/<repository path>. */
  root: string;
  repositories: string[];
  branch: string;
  base: string;
  /** Repositories already set up by an earlier attempt. */
  ready: string[];
  log: (message: string) => void;
}

/** Creates the run's worktrees and sets each one up. Returns the repositories that are ready. */
export async function prepareWorkspace(plan: WorkspacePlan): Promise<string[]> {
  const ready = new Set(plan.ready);
  for (const name of plan.repositories) {
    const repo = plan.app.repositories.find((item) => item.name === name);
    if (!repo) throw new Error(`Repository ${name} is not in the application.`);
    const main = path.join(plan.workspaceRoot, repo.path);
    const dir = path.join(plan.root, repo.path);
    const base = repo.baseBranch || plan.base;
    const { created } = await ensureWorktree({ main, dir, branch: plan.branch, base });
    plan.log(`${created ? "Created" : "Reusing"} worktree for ${name}: ${dir} (${plan.branch} from ${base})`);
    const copied = copyMissing(main, dir, repo.copy);
    if (copied.length) plan.log(`${name}: copied ${copied.join(", ")} from the main checkout.`);
    if (!ready.has(name)) {
      const shared = await shareFolders(main, dir, repo.share ?? [], plan.log);
      for (const command of remainingSetup(repo.setup, shared)) {
        plan.log(`${name}: ${command}`);
        await runSetup(command, dir);
      }
      ready.add(name);
    }
  }
  return [...ready];
}
