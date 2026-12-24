import type { AgentConfig } from "../../platform/config/index.js";
import type { Application } from "../../types.js";

export type LabelGroup = "start" | "run" | "deploy" | "agent";

export interface LabelEntry {
  /** What to type in Jira, exactly. A label never has a space. */
  label: string;
  group: LabelGroup;
  /** The kinds of issue it is put on. */
  appliesTo: string[];
  /** What the agent does when it sees it. */
  does: string;
  /** Flags a run gets from it, for the run labels. */
  adds: string[];
  /** Who puts it on: a person in Jira, or the agent. */
  setBy: "person" | "agent";
  /** False when the feature behind it is switched off, so it would have no effect. */
  enabled: boolean;
}

export interface LabelCatalogue {
  application: { id: string; name: string };
  generatedAt: string;
  groups: Array<{ id: LabelGroup; title: string; about: string }>;
  labels: LabelEntry[];
  /** Words in a comment the agent listens for, which are not labels. */
  phrases: Array<{ phrase: string; appliesTo: string[]; does: string; enabled: boolean }>;
}

const groups: LabelCatalogue["groups"] = [
  { id: "start", title: "Ask the agent to do something", about: "Put one of these on an issue and the agent picks it up. Most come off again when the work is done." },
  { id: "run", title: "Change how a story runs", about: "Add to a story before it starts. Each adds flags to the run, and they can be combined." },
  { id: "deploy", title: "Deploy", about: "Where a story is deployed, and whether a person approves first." },
  { id: "agent", title: "Put on by the agent", about: "You do not add these. They tell you what the agent decided, and you can filter on them." },
];

/** Plain-language meaning of the run labels the starter configuration ships. A label this does not know is shown with its flags only. */
const runMeaning: Record<string, string> = {
  urgent: "Moves the story ahead of the others in the queue.",
  "super-urgent": "Runs first, with a faster and lighter pass.",
  controlled: "Stops for a person at each stage instead of running through.",
  "full-qa": "Runs every test layer, including the browser tests.",
  "ui-e2e": "Runs the browser (end to end) tests for the change.",
  qa: "Adds a test pass after the code is written.",
  smoke: "Runs only the quick smoke checks.",
  regression: "Runs the regression suites around the change.",
  "review-off": "Skips the automated review.",
  "review-mild": "A lighter review: only serious problems are raised.",
  "review-strict": "A strict review: smaller problems are raised too.",
  "merge-approval": "Waits for a person to approve before the pull request is merged.",
  "skip-subtasks": "Does not create sub-tasks for the story.",
  "no-integration-tests": "Leaves out the integration tests.",
  "no-unit-tests": "Leaves out the unit tests.",
};

const stories = ["Story", "Bug", "Task"];

/**
 * Every Jira label, and every comment phrase, the agent reacts to, with what each does and who puts it on. Read from the loaded configuration,
 * so a label renamed in agent.yaml is shown under its new name and a feature that is switched off says so. Nothing secret is in it.
 */
export function buildLabels(app: Application, config: AgentConfig, now = new Date()): LabelCatalogue {
  const intake = config.intake;
  const labels: LabelEntry[] = [];
  const add = (entry: Omit<LabelEntry, "adds" | "setBy"> & Partial<Pick<LabelEntry, "adds" | "setBy">>) => {
    if (entry.label && !labels.some((item) => item.label === entry.label && item.group === entry.group)) labels.push({ adds: [], setBy: "person", ...entry });
  };

  add({ label: intake.refine.label, group: "start", appliesTo: ["Story"], does: `Rewrites the story in the application's format${intake.refine.apply ? " and saves it" : ""}, and takes the label off. Questions it cannot answer move the story to ${intake.needsInfoStatus || "needs info"}; answer them and put the label back.`, enabled: intake.refine.enabled });
  add({ label: intake.stories.label, group: "start", appliesTo: ["Epic"], does: `Reads the epic's description and attached files and plans the stories${intake.stories.publish ? " and creates them under the epic" : " (a proposal only, nothing is created)"}. The label comes off when done.`, enabled: intake.stories.enabled });
  add({ label: intake.roadmap.label, group: "start", appliesTo: ["Epic"], does: "Keeps a roadmap (waves, order, estimates, progress) on the epic, as a comment and a summary in the description.", enabled: intake.roadmap.enabled });
  add({ label: intake.uiAudit.label, group: "start", appliesTo: ["Task"], does: "Audits the interface named in the description against the design system on a branch, fixes what it finds, and runs the tests. A person approves before anything is published.", enabled: intake.uiAudit.enabled });
  add({ label: intake.adhoc.label, group: "start", appliesTo: ["Task"], does: "Makes a small change in the repository and branch named on the task, then waits for an approver.", enabled: intake.adhoc.enabled });

  for (const [label, flags] of Object.entries(intake.labelArgs)) {
    add({ label, group: "run", appliesTo: stories, does: runMeaning[label] ?? `Adds ${flags.join(" ")} to the run.`, adds: flags, enabled: true });
  }

  for (const env of app.delivery.deploy.environments) {
    add({ label: `${intake.deployLabelPrefix}${env.id}`, group: "deploy", appliesTo: stories, does: `Deploys the story to ${env.label || env.id}${env.requireApproval ? ", after a person approves" : ""}.`, enabled: true });
  }
  add({ label: intake.noDeployLabel, group: "deploy", appliesTo: stories, does: "Builds and opens the pull request but does not deploy, even where the application deploys by default.", enabled: true });
  add({ label: intake.approveDeployLabel, group: "deploy", appliesTo: stories, does: "Stops at an approval gate before the deploy. A person approves in Jira or the console.", enabled: true });
  const auto = app.delivery.deploy.environments.filter((env) => env.allowAutoApprove).map((env) => env.label || env.id);
  add({ label: intake.autoApproveDeployLabel, group: "deploy", appliesTo: stories, does: auto.length ? `Skips the deploy approval. Honoured only for ${auto.join(", ")}; ignored elsewhere.` : "Skips the deploy approval, but no environment of this application allows it, so it is ignored.", enabled: auto.length > 0 });

  add({ label: intake.refine.passedLabel, group: "agent", appliesTo: ["Story"], does: "Put on a story that already follows the format. Taken off one that no longer does.", setBy: "agent", enabled: intake.refine.enabled });
  for (const label of app.policy?.epics.labels ?? []) add({ label, group: "agent", appliesTo: ["Story"], does: "Put on every story the agent creates from a requirement document.", setBy: "agent", enabled: intake.stories.enabled });

  const phrases = [
    { phrase: intake.data.phrase, appliesTo: ["Any issue"], does: "A comment starting with this phrase asks a question about the application's data. The agent answers with a read-only query result.", enabled: intake.data.enabled },
    { phrase: "approve", appliesTo: ["Story", "Task"], does: "A comment from an approver lets a story waiting at a gate go on.", enabled: true },
    { phrase: "discard", appliesTo: ["Story", "Task"], does: "A comment from an approver drops the proposed change.", enabled: true },
    ...(intake.stories.phrase ? [{ phrase: intake.stories.phrase, appliesTo: ["Epic"], does: "A comment starting with this phrase does the same as the stories label.", enabled: intake.stories.enabled && intake.stories.commentTrigger }] : []),
  ].filter((item) => item.phrase);

  return { application: { id: app.id, name: app.name }, generatedAt: now.toISOString(), groups, labels, phrases };
}

/** The labels as a document, for saving or pasting into a team page. */
export function labelsMarkdown(doc: LabelCatalogue): string {
  const cell = (text: string) => text.replace(/\|/g, "/").replace(/\n/g, " ");
  const lines = [`# ${doc.application.name}: Jira labels`, "", `Generated ${doc.generatedAt.slice(0, 16).replace("T", " ")} UTC from the engineering agent's configuration.`, ""];
  for (const group of doc.groups) {
    const rows = doc.labels.filter((item) => item.group === group.id);
    if (!rows.length) continue;
    lines.push(`## ${group.title}`, "", group.about, "", "| Label | On | What it does | Adds |", "|---|---|---|---|");
    for (const item of rows) lines.push(`| \`${item.label}\`${item.enabled ? "" : " (off)"} | ${item.appliesTo.join(", ")} | ${cell(item.does)} | ${cell(item.adds.join(" "))} |`);
    lines.push("");
  }
  if (doc.phrases.length) {
    lines.push("## Comment phrases", "", "| Phrase | On | What it does |", "|---|---|---|");
    for (const item of doc.phrases) lines.push(`| \`${item.phrase}\`${item.enabled ? "" : " (off)"} | ${item.appliesTo.join(", ")} | ${cell(item.does)} |`);
    lines.push("");
  }
  return lines.join("\n");
}
