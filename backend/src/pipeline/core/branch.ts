import type { PrMode } from "../../types.js";

/** The branch for a run. {key} in the application's branch convention is the story key, or the keys joined with "_" for a shared pull request. */
export function pullRequestBranch(storyKeys: string[], prMode: PrMode, branch?: string, format = "{key}") {
  if (branch) return branch;
  const key = prMode === "one" ? storyKeys.join("_") : storyKeys[0];
  return format.replaceAll("{key}", key);
}
