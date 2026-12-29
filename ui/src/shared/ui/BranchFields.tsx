import { useEffect, useId, useState } from "react";
import { RepositoryBranches, loadBranches, readToken } from "../../api";
import { Spinner } from "./Icons";

/** Where a change is made: its own branch, the branch it is cut from, and the branch its pull request goes into. Empty means the default. */
export interface BranchChoice {
  branch: string;
  startFrom: string;
  base: string;
}

export const noBranchChoice: BranchChoice = { branch: "", startFrom: "", base: "" };

/** The branches of an application's repositories, asked for once enabled. Null while they load. */
export function useBranches(application: string, enabled: boolean) {
  const [repositories, setRepositories] = useState<RepositoryBranches[] | null>(null);
  useEffect(() => {
    if (!enabled || !application) return;
    let live = true;
    setRepositories(null);
    loadBranches(readToken(), application).then(
      (result) => live && setRepositories(result.repositories),
      () => live && setRepositories([])
    );
    return () => {
      live = false;
    };
  }, [application, enabled]);
  return repositories;
}

const having = (repositories: RepositoryBranches[], branch: string) => repositories.filter((repo) => repo.branches.includes(branch)).map((repo) => repo.name);

/** Why the choice cannot be used, or "". A branch is only called unknown when every repository could be asked. */
export function branchProblem({ branch, startFrom, base }: BranchChoice, repositories: RepositoryBranches[] | null) {
  if (branch && (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || /\.\.|\/\/|[/.]$|\.lock$|\/\./.test(branch))) return `${branch} is not a valid branch name.`;
  if (branch && (branch === base || branch === startFrom || repositories?.some((repo) => repo.base === branch))) return `The fix needs a branch of its own, so it cannot be ${branch}.`;
  if (!repositories?.length || repositories.some((repo) => !repo.listed)) return "";
  const unknown = [startFrom, base].find((name) => name && !having(repositories, name).length);
  return unknown ? `No repository has a branch called ${unknown}.` : "";
}

export function BranchFields({ value, onChange, repositories, branchDefault }: { value: BranchChoice; onChange: (value: BranchChoice) => void; repositories: RepositoryBranches[] | null; branchDefault: string }) {
  const list = useId();
  const names = [...new Set((repositories ?? []).flatMap((repo) => repo.branches))].sort();
  const bases = [...new Set((repositories ?? []).map((repo) => repo.base))];
  const baseDefault = bases.length === 1 ? bases[0] : "Each repository's own base";
  const problem = branchProblem(value, repositories);
  const exists = value.branch && repositories ? having(repositories, value.branch) : [];
  const where = (name: string) => {
    const found = name && repositories ? having(repositories, name) : [];
    return found.length && found.length < repositories!.length ? `Only in ${found.join(", ")}.` : "";
  };
  const field = (key: keyof BranchChoice, label: string, placeholder: string, hint: string) => (
    <label className="block text-xs font-medium text-muted">
      {label}
      <input className="input mt-1 w-full font-mono" value={value[key]} onChange={(event) => onChange({ ...value, [key]: event.target.value.trim() })} placeholder={placeholder} list={key === "branch" ? undefined : list} autoComplete="off" spellCheck={false} />
      <span className="mt-1 block text-[11px] font-normal text-faint">{hint}</span>
    </label>
  );
  return (
    <div className="space-y-2">
      <div className="grid gap-3 sm:grid-cols-3">
        {field("branch", "Branch name", branchDefault, "The new branch the fix is made on.")}
        {field("startFrom", "Cut from", value.base || baseDefault, where(value.startFrom) || "Leave empty to cut from the target.")}
        {field("base", "Target", baseDefault, where(value.base) || "The pull request goes into this branch.")}
      </div>
      <datalist id={list}>{names.map((name) => <option key={name} value={name} />)}</datalist>
      {repositories === null ? <p className="flex items-center gap-1.5 text-[11px] text-faint"><Spinner size={11} /> Loading the branches…</p> : null}
      {repositories && (repositories.length === 0 || repositories.some((repo) => !repo.listed)) ? <p className="text-[11px] text-faint">Not every repository's branches could be listed. Type the name exactly.</p> : null}
      {problem ? <p role="alert" className="text-xs text-red-700 dark:text-red-300">{problem}</p> : exists.length ? <p className="text-xs text-amber-800 dark:text-amber-200">{value.branch} already exists in {exists.join(", ")}. The fix continues on it there, and Cut from is not used.</p> : null}
    </div>
  );
}
