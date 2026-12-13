import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { ShareRule } from "../../types.js";
import { git } from "./git.js";

const run = promisify(execFile);

const sha = (file: string) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** True when every named file exists in both checkouts with the same content. A different dependency list means a different install. */
export function sameFiles(main: string, dir: string, files: string[]) {
  return files.length > 0 && files.every((file) => {
    const a = path.resolve(main, file);
    const b = path.resolve(dir, file);
    return fs.existsSync(a) && fs.existsSync(b) && sha(a) === sha(b);
  });
}

function inside(root: string, target: string) {
  return target.startsWith(path.resolve(root) + path.sep);
}

/**
 * Gives the worktree an installed folder (node_modules) from the main checkout instead of installing it again, when the
 * dependency files are identical. hardlink copies the folder tree with hard links: no extra space, and the worktree can
 * add, replace or delete files without touching the main checkout. link points the worktree at the main folder itself,
 * so anything that writes there writes into the main checkout. Anything that does not fit (different lockfile, the folder
 * is missing, the worktree already has one, it is not ignored by git, another disk) is skipped, and the caller installs.
 * Returns the rules that were applied.
 */
export async function shareFolders(main: string, dir: string, rules: ShareRule[], log: (message: string) => void): Promise<ShareRule[]> {
  const applied: ShareRule[] = [];
  for (const rule of rules) {
    const source = path.resolve(main, rule.path);
    const target = path.resolve(dir, rule.path);
    const skip = (why: string) => log(`Not sharing ${rule.path}: ${why}. It is installed instead.`);
    if (!inside(main, source) || !inside(dir, target)) { skip("it is outside the repository"); continue; }
    if (!fs.existsSync(source) || !fs.statSync(source).isDirectory() || fs.lstatSync(source).isSymbolicLink()) { skip("the main checkout has no such installed folder"); continue; }
    if (fs.existsSync(target) || fs.lstatSync(target, { throwIfNoEntry: false })) { skip("the worktree already has it"); continue; }
    if (!sameFiles(main, dir, rule.same)) { skip(`${rule.same.join(" and ")} differ from the main checkout`); continue; }
    if ((await git(dir, ["check-ignore", "-q", rule.path])).code !== 0) { skip("git does not ignore it, so sharing could change tracked files"); continue; }
    try {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      if (rule.mode === "link") fs.symlinkSync(source, target, "dir");
      else await run("cp", ["-al", source, target], { maxBuffer: 8 * 1024 * 1024 });
      applied.push(rule);
      log(`Shared ${rule.path} from the main checkout (${rule.mode}).`);
    } catch (error) {
      // A partial copy is removed: the path did not exist before, and is inside this worktree.
      if (inside(dir, target)) fs.rmSync(target, { recursive: true, force: true });
      skip(error instanceof Error ? error.message.split("\n")[0] : "it could not be copied");
    }
  }
  return applied;
}

/** The setup commands left once the ones a shared folder replaces are dropped. */
export function remainingSetup(setup: string[], shared: ShareRule[]) {
  return setup.filter((command) => !shared.some((rule) => rule.insteadOf && command.includes(rule.insteadOf)));
}
