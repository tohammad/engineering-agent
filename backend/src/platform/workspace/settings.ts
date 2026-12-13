export type IsolationMode = "off" | "worktree";

export interface IsolationSettings {
  /** off edits the checkouts in the workspace in place. worktree gives each run its own git worktrees. */
  mode: IsolationMode;
  /** Where the worktrees go, relative to the workspace root. One folder per run. */
  root: string;
  /** merged removes a run's worktrees once every pull request is merged and nothing is left in them. never keeps them. */
  cleanup: "merged" | "never";
  /** Repositories to give a worktree when the plan names none. Empty means every repository of the application. */
  repositories: string[];
}

export interface RawIsolation {
  mode?: string;
  root?: string;
  cleanup?: string;
  repositories?: string[];
}

export const defaultWorktreeRoot = ".agent-worktrees";

export function normalizeIsolation(raw: RawIsolation | undefined, appId: string, repositories: string[]): IsolationSettings {
  const mode = (raw?.mode ?? "off").trim().toLowerCase();
  if (mode !== "off" && mode !== "worktree") throw new Error(`Application ${appId} has isolation.mode "${raw?.mode}". Use off or worktree.`);
  const cleanup = (raw?.cleanup ?? "merged").trim().toLowerCase();
  if (cleanup !== "merged" && cleanup !== "never") throw new Error(`Application ${appId} has isolation.cleanup "${raw?.cleanup}". Use merged or never.`);
  const listed = (raw?.repositories ?? []).map((name) => String(name).trim()).filter(Boolean);
  for (const name of listed) {
    if (!repositories.includes(name)) throw new Error(`Application ${appId} isolation.repositories names "${name}", which is not in the application's repositories.`);
  }
  return { mode, root: raw?.root?.trim() || defaultWorktreeRoot, cleanup, repositories: listed };
}
