export interface TargetBranch {
  /** The branch the story asks its pull request to go into. */
  branch?: string;
  /** What the story wrote, when it is not a branch name that can be used. */
  invalid?: string;
}

const line = /^[ \t>*_-]*(?:target|base|destination)[ \t]+branch[ \t*_]*[:=][ \t*_]*(.+?)[ \t]*$/im;

/**
 * The branch a story's pull request goes into, from a line in its description such as
 * "Target branch: feature/customer-collaboration". Anything else on the line is not a branch name, and is returned
 * as invalid so the story can be sent back rather than guessed at.
 */
export function targetBranchFromDescription(description: string): TargetBranch {
  const found = line.exec(description);
  if (!found) return {};
  const value = found[1].replace(/^[`'"*_]+|[`'"*_.,;]+$/g, "");
  return validBranch(value) ? { branch: value } : { invalid: found[1] };
}

/** A branch typed into a field. A leading origin/ or refs/heads/ is not part of the name. */
export function targetBranchFromField(value: string): TargetBranch {
  const text = value.trim().replace(/^(?:refs\/heads\/|origin\/)/, "");
  if (!text) return {};
  return validBranch(text) ? { branch: text } : { invalid: value.trim() };
}

/** A name git accepts for a branch, without anything a shell or an option parser could read as more. */
export function validBranch(name: string) {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name) &&
    !name.includes("..") &&
    !name.includes("//") &&
    !name.endsWith("/") &&
    !name.endsWith(".") &&
    !name.endsWith(".lock") &&
    !name.split("/").some((part) => part.startsWith("."))
  );
}

/** The application's flags, with the story's own target in place of any --base it set. */
export function argsWithBase(args: string[], branch: string | undefined) {
  if (!branch) return args;
  return [...args.filter((arg) => arg !== "--base" && !arg.startsWith("--base=")), `--base=${branch}`];
}
