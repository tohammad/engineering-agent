/** What kind of ticket something is, which decides the format it is written in and what makes it ready. */
export type IssueKind = "story" | "bug" | "task";

export interface IssueKinds {
  /** Issue type names that are bugs. Names are compared ignoring case. */
  bug: string[];
  /** Issue type names that are tasks. */
  task: string[];
}

/** Used when agent.yaml does not say: the usual Jira names. Anything else, such as Story, is a story. */
export const defaultIssueKinds: IssueKinds = {
  bug: ["Bug", "Defect", "Incident", "Production Issue"],
  task: ["Task", "Sub-task", "Chore", "Development Task", "DevOps Task", "QA Task", "Automation Task", "Development Only", "QA Only"],
};

export function kindOf(issueType: string | undefined, kinds: IssueKinds = defaultIssueKinds): IssueKind {
  const name = (issueType ?? "").trim().toLowerCase();
  if (!name) return "story";
  if (kinds.bug.some((item) => item.trim().toLowerCase() === name)) return "bug";
  if (kinds.task.some((item) => item.trim().toLowerCase() === name)) return "task";
  return "story";
}

/** The template file for a kind. A kind without its own file falls back to the story template. */
export function templateName(kind: IssueKind) {
  return `jira-${kind}.md`;
}
