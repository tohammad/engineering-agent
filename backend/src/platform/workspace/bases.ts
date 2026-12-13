import type { Application, Repository } from "../../types.js";

type WithBases = Pick<Application, "default_branch"> & { repositories: Array<Pick<Repository, "name"> & Partial<Pick<Repository, "baseBranch">>> };

/** The branch a story's work in this repository starts from and its pull request goes into: the repository's own, else the application's. */
export function baseOf(app: WithBases, repository: string | undefined): string {
  return app.repositories.find((repo) => repo.name === repository)?.baseBranch || app.default_branch;
}

/** True when some repository has a base branch of its own. */
export function hasOwnBases(app: WithBases) {
  return app.repositories.some((repo) => repo.baseBranch && repo.baseBranch !== app.default_branch);
}

/**
 * The base branch as one phrase for a prompt or a report. With a single base it is just the branch name, as before. With several
 * it lists each repository that differs and names the default for the rest, so an agent never branches from the wrong one.
 * prefix is put before each branch name, such as "origin/".
 */
export function describeBases(app: WithBases, prefix = ""): string {
  if (!hasOwnBases(app)) return `${prefix}${app.default_branch}`;
  const own = app.repositories.filter((repo) => repo.baseBranch && repo.baseBranch !== app.default_branch);
  return `each repository's own base branch: ${own.map((repo) => `${repo.name}: ${prefix}${repo.baseBranch}`).join(", ")}, and ${prefix}${app.default_branch} for every other repository`;
}

/** A run with an explicit base branch (a story's Target branch, or --base) uses it for every repository, so the repositories' own bases are set aside. */
export function withExplicitBase<T extends { repositories: Array<Partial<Pick<Repository, "baseBranch">>> }>(app: T): T {
  return { ...app, repositories: app.repositories.map((repo) => ({ ...repo, baseBranch: undefined })) };
}

/**
 * The base branch of a run. A base named for the run (--base, one saved by an earlier attempt, or the story's own Target branch) is used for every
 * repository, ahead of their own bases. With none, each repository keeps its own base_branch and the application's default branch is the fallback.
 * A saved base equal to the default is not an explicit one: earlier versions saved the default for every run, which made each run ignore the
 * repositories' own bases.
 */
export function runBase(input: { option?: string; saved?: string; defaultBranch: string; targets: string[] }): { base: string; explicit: boolean } {
  const targets = [...new Set(input.targets)];
  if (!input.option && !input.saved && targets.length > 1) {
    throw new Error(`The stories name different target branches (${targets.join(", ")}). Run them as separate commands, or pass --base.`);
  }
  const saved = input.saved && input.saved !== input.defaultBranch ? input.saved : undefined;
  const named = input.option || saved || targets[0];
  return { base: named || input.defaultBranch, explicit: Boolean(named) };
}
