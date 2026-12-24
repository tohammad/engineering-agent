import fs from "node:fs";
import path from "node:path";

import { Application } from "../../types.js";
import { git } from "../../platform/workspace/git.js";
import { baseOf } from "../../platform/workspace/bases.js";

/**
 * The files the change touched in each repository, relative to it: committed on the branch, modified, or new, against
 * the base branch. This is what decides which suites a change needs. Undefined when nothing could be read, so every suite runs.
 */
export async function changedFilesByRepository(app: Pick<Application, "repositories" | "default_branch">, workspaceRoot: string, base?: string): Promise<Record<string, string[]> | undefined> {
  const result: Record<string, string[]> = {};
  let read = 0;
  for (const repo of app.repositories) {
    const dir = path.resolve(workspaceRoot, repo.path);
    if (!fs.existsSync(path.join(dir, ".git"))) continue;
    const diff = await git(dir, ["diff", "--name-only", `origin/${base ?? baseOf(app, repo.name)}`]);
    if (diff.code !== 0) continue;
    const untracked = await git(dir, ["ls-files", "--others", "--exclude-standard"]);
    result[repo.name] = [...new Set([...diff.stdout.split("\n"), ...(untracked.code === 0 ? untracked.stdout.split("\n") : [])].map((line) => line.trim()).filter(Boolean))];
    read += 1;
  }
  return read > 0 ? result : undefined;
}
