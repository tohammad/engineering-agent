import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Repository } from "../../types.js";
import { git } from "./git.js";
import { removeWorktreeIfSafe, whyNotRemovable } from "./worktrees.js";

export interface PurgeOptions {
  /** The folder holding one folder per run. */
  root: string;
  workspaceRoot: string;
  repositories: Array<Pick<Repository, "name" | "path">>;
  /** Runs whose folder has not changed for this long. */
  olderThanMs: number;
  /** True for a run that is working or was touched recently, so its folder is left alone. */
  isActive: (runFolder: string) => boolean;
  dryRun: boolean;
  now?: number;
  /** Only these run folders are looked at. Anything else is left out of the result. */
  only?: string[];
}

/** True for a run that has a stage in progress or was saved in the last two hours. states are the saved runs. */
export function activeRuns(states: Array<{ storyKey: string; activePhase?: string; updatedAt?: string }>, now = Date.now()) {
  return (folder: string) => states.some((state) => state.storyKey === folder && (Boolean(state.activePhase) || now - Date.parse(state.updatedAt ?? "") < 2 * 3_600_000));
}

export interface PurgeLine {
  run: string;
  action: "removed" | "would remove" | "kept";
  why?: string;
}

/**
 * Removes the worktrees of old runs, only where nothing would be lost: no uncommitted files and every commit on the remote.
 * A run folder that still holds something stays, and the line says why. Branches are never deleted.
 */
export async function purgeWorktrees(options: PurgeOptions): Promise<PurgeLine[]> {
  const lines: PurgeLine[] = [];
  if (!fs.existsSync(options.root)) return lines;
  const now = options.now ?? Date.now();
  for (const run of fs.readdirSync(options.root).sort()) {
    if (options.only && !options.only.includes(run)) continue;
    const folder = path.join(options.root, run);
    if (!fs.statSync(folder).isDirectory()) continue;
    if (options.isActive(run)) { lines.push({ run, action: "kept", why: "the run is working or was used recently" }); continue; }
    if (now - fs.statSync(folder).mtimeMs < options.olderThanMs) { lines.push({ run, action: "kept", why: "it is newer than the age limit" }); continue; }
    const blockers: string[] = [];
    const removable: Array<{ main: string; dir: string; branch: string }> = [];
    for (const repo of options.repositories) {
      const dir = path.join(folder, repo.path);
      if (!fs.existsSync(dir)) continue;
      const branch = (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout;
      const why = branch ? await whyNotRemovable(dir, branch) : "it is not a git worktree";
      if (why) blockers.push(`${repo.name}: ${why}`);
      else removable.push({ main: path.join(options.workspaceRoot, repo.path), dir, branch });
    }
    if (blockers.length > 0) { lines.push({ run, action: "kept", why: blockers.join("; ") }); continue; }
    if (options.dryRun) { lines.push({ run, action: "would remove" }); continue; }
    let failed = false;
    for (const item of removable) if (!(await removeWorktreeIfSafe(item.main, item.dir, item.branch))) failed = true;
    if (failed) { lines.push({ run, action: "kept", why: "git would not remove a worktree" }); continue; }
    try { fs.rmdirSync(folder); } catch { /* something else is in it, so it stays */ }
    lines.push({ run, action: "removed" });
  }
  return lines;
}

export interface RunWorktree {
  run: string;
  repositories: string[];
  sizeBytes: number;
  modifiedAt: string;
  active: boolean;
  /** True when removing it would lose nothing: no uncommitted files, every commit on the remote, and the run is not working. */
  removable: boolean;
  /** Why it is kept, when it is. */
  why?: string;
}

/** The folder's size, counting hard-linked files once, as du does. 0 when it cannot be read. */
async function folderSize(folder: string): Promise<number> {
  try {
    const { stdout } = await promisify(execFile)("du", ["-sk", folder], { timeout: 60_000 });
    return Number(stdout.split(/\s/)[0]) * 1024 || 0;
  } catch {
    return 0;
  }
}

/** Every run's worktrees with their size and whether they can be removed now. Nothing is changed. */
export async function listRunWorktrees(options: Pick<PurgeOptions, "root" | "workspaceRoot" | "repositories" | "isActive">): Promise<RunWorktree[]> {
  if (!fs.existsSync(options.root)) return [];
  const verdicts = new Map((await purgeWorktrees({ ...options, olderThanMs: 0, dryRun: true })).map((line) => [line.run, line]));
  const found: RunWorktree[] = [];
  for (const run of fs.readdirSync(options.root).sort()) {
    const folder = path.join(options.root, run);
    if (!fs.statSync(folder).isDirectory()) continue;
    const verdict = verdicts.get(run);
    found.push({
      run,
      repositories: options.repositories.filter((repo) => fs.existsSync(path.join(folder, repo.path))).map((repo) => repo.name),
      sizeBytes: await folderSize(folder),
      modifiedAt: fs.statSync(folder).mtime.toISOString(),
      active: options.isActive(run),
      removable: verdict?.action === "would remove",
      ...(verdict?.why ? { why: verdict.why } : {}),
    });
  }
  return found;
}
