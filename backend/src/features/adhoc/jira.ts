import type { IssueTracker } from "../../connectors/trackers/types.js";
import { isAgentComment, postComment } from "../../pipeline/grooming/refine.js";
import { targetBranchFromDescription, targetBranchFromField } from "../../pipeline/intake/target-branch.js";
import type { Application, Story } from "../../types.js";
import type { AdhocRecord, AdhocRuns } from "./index.js";

export interface AdhocJiraSettings {
  enabled: boolean;
  /** The label that asks for an ad hoc change. It comes off the task as soon as the agent has taken it. */
  label: string;
  /** Who may approve or discard by comment: display names, account ids or emails. Empty: anyone who can comment on the task. */
  approvers: string[];
  /** The tracker field that holds the branch, as in intake.target_branch_field. */
  branchField: string;
}

export interface AdhocJiraDeps {
  adhoc: AdhocRuns;
  trackerFor: (app: Application) => Pick<IssueTracker, "getStory"> & Partial<Pick<IssueTracker, "findByLabel" | "removeLabel" | "addComment" | "addRichComment">>;
  settings: AdhocJiraSettings;
  productName: string;
  log: (line: string) => void;
}

/** What the task says it wants: the repository, the branch and the request. Null reasons are returned as text for the comment. */
export function readAdhocTask(story: Pick<Story, "summary" | "description" | "fields">, app: Pick<Application, "repositories">, branchField: string): { repository: string; branch: string; request: string } | { problem: string } {
  const description = story.description ?? "";
  const named = /^\s*repositor(?:y|ies)\s*:\s*(.+?)\s*$/im.exec(description)?.[1] ?? "";
  const wanted = named.split(/[,\s]+/).map((item) => item.trim()).filter(Boolean);
  const known = app.repositories.map((repo) => repo.name);
  const repositories = wanted.length ? wanted : known.length === 1 ? known : [];
  if (repositories.length !== 1) {
    return { problem: `Say which repository to change, on its own line in the description: "Repository: ${known[0] ?? "name"}". One repository at a time. This application has: ${known.join(", ")}.` };
  }
  const repository = known.find((name) => name.toLowerCase() === repositories[0].toLowerCase());
  if (!repository) return { problem: `"${repositories[0]}" is not a repository of this application. It has: ${known.join(", ")}.` };
  const fromField = branchField ? targetBranchFromField(story.fields?.[branchField.toLowerCase()] ?? "") : {};
  const target = fromField.branch || fromField.invalid ? fromField : targetBranchFromDescription(description);
  if (!target.branch) {
    return { problem: target.invalid ? `"${target.invalid}" is not a branch name.` : `Say which branch to change: fill the ${branchField || "Target branch"} field, or write "Target branch: name" on its own line in the description.` };
  }
  const body = description
    .split("\n")
    .filter((line) => !/^\s*(repositor(?:y|ies)|target branch)\s*:/i.test(line))
    .join("\n")
    .trim();
  return { repository, branch: target.branch, request: [story.summary.trim(), body].filter(Boolean).join("\n\n") };
}

const approves = (text: string) => /^approve\b/i.test(text.trim());
const discards = (text: string) => /^(discard|cancel|reject)\b/i.test(text.trim());

/**
 * Ad hoc changes asked for in Jira. A task with the label (and a repository and a branch named on it) is taken by the agent: the label comes
 * off, the change is made, and a comment says what changed and waits. A comment that starts with "approve" pushes it to the branch (and, when the
 * application sets it, builds that branch in its environment); "discard" throws it away. Every step is said once on the task. Run once per
 * poll for each application; it keeps nothing but what the records hold, so a restart loses nothing.
 */
export class AdhocJira {
  private busy = false;

  constructor(private readonly deps: AdhocJiraDeps) {}

  async sweep(app: Application) {
    const { settings } = this.deps;
    if (!settings.enabled || this.busy) return;
    this.busy = true;
    try {
      await this.take(app);
      for (const record of this.deps.adhoc.list(60)) {
        if (record.issueKey && record.applicationId === app.id) await this.follow(app, record.id).catch((error) => this.deps.log(`Ad hoc ${record.issueKey}: ${error instanceof Error ? error.message : String(error)}`));
      }
    } finally {
      this.busy = false;
    }
  }

  private say(app: Application, key: string, lines: string[]) {
    return postComment(this.deps.trackerFor(app), key, [`${this.deps.productName}: ${lines[0]}`, ...lines.slice(1)].join("\n")).catch((error) => this.deps.log(`Ad hoc ${key}: could not comment: ${error instanceof Error ? error.message : String(error)}`));
  }

  private async take(app: Application) {
    const { settings, adhoc, log } = this.deps;
    const tracker = this.deps.trackerFor(app);
    if (!tracker.findByLabel) return;
    let found: Array<{ key: string }> = [];
    try {
      found = await tracker.findByLabel(app.projects, settings.label);
    } catch (error) {
      log(`Ad hoc: could not look for ${settings.label} in ${app.name}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const { key } of found) {
      // The label comes off first, so the same task is never taken twice. A task that could not be taken says why, and the label goes back on by hand.
      await tracker.removeLabel?.(key, settings.label).catch(() => undefined);
      try {
        const story = await tracker.getStory(key, { fieldNames: [settings.branchField].filter(Boolean) });
        const wanted = readAdhocTask(story, app, settings.branchField);
        if ("problem" in wanted) {
          await this.say(app, key, ["this ad hoc change was not started.", wanted.problem, `Fix the task and put the ${settings.label} label back.`]);
          continue;
        }
        const record = await adhoc.start("jira", { applicationId: app.id, repository: wanted.repository, branch: wanted.branch, request: wanted.request, issueKey: key });
        await this.say(app, key, [`making this change in ${wanted.repository} on ${wanted.branch}.`, "Nothing is pushed until it has been read and approved. A comment will follow with what changed."]);
        log(`Ad hoc ${record.id}: ${key} taken.`);
      } catch (error) {
        await this.say(app, key, ["this ad hoc change was not started.", error instanceof Error ? error.message : String(error), `Fix the task and put the ${settings.label} label back.`]);
      }
    }
  }

  private allowed(record: AdhocRecord, comment: { author?: string; authorId?: string }) {
    const { approvers } = this.deps.settings;
    if (!approvers.length) return true;
    const names = approvers.map((item) => item.toLowerCase());
    return [comment.author, comment.authorId].some((value) => value && names.includes(value.toLowerCase()));
  }

  private async follow(app: Application, id: string) {
    const { adhoc, settings, productName } = this.deps;
    const record = adhoc.get(id);
    if (!record?.issueKey || record.status === "running" || record.status === "discarded") return;
    const key = record.issueKey;
    const said = (step: string) => adhoc.patch(id, { reported: step });

    if (record.status === "nothing" || record.status === "failed") {
      if (record.reported === record.status) return;
      await this.say(app, key, record.status === "nothing" ? ["no change was made.", record.summary || "The agent changed no file.", `Add what is missing to the task and put the ${settings.label} label back.`] : ["this ad hoc change failed.", record.error || "It did not finish.", `Nothing was pushed. Put the ${settings.label} label back to try again.`]);
      said(record.status);
      return;
    }

    if (record.status === "ready") {
      // A refusal is said after the description, so it counts as the change having been described.
      if (record.reported !== "ready" && !record.reported?.startsWith("refused:")) {
        await this.say(app, key, [
          `the change is ready in ${record.repository} on ${record.branch}. Nothing is pushed yet.`,
          "",
          record.summary ? record.summary.split("\n").slice(0, 8).join("\n") : "",
          "",
          "```",
          record.diffStat ?? "",
          "```",
          "",
          `Read the change in the agent console (Ad hoc change). Comment **approve** to push it to ${record.branch}${app.delivery.adhoc?.deployEnvironment ? ` and deploy it to ${app.delivery.adhoc.deployEnvironment}` : ""}, or **discard** to throw it away.`,
        ]);
        said("ready");
        return;
      }
      // An answer is a person's comment made after the change was ready.
      const story = await this.deps.trackerFor(app).getStory(key);
      const since = Date.parse(record.readyAt ?? record.updatedAt) || 0;
      const answers = (story.commentInfo ?? []).filter((comment) => Date.parse(comment.created) > since && !isAgentComment(comment.text, productName) && (approves(comment.text) || discards(comment.text)));
      const answer = answers.at(-1);
      if (!answer) return;
      if (!this.allowed(record, answer)) {
        if (record.reported !== `refused:${answer.id}`) {
          await this.say(app, key, [`${answer.author ?? "that comment"} is not on the list of people who may approve ad hoc changes, so nothing was done.`]);
          said(`refused:${answer.id}`);
        }
        return;
      }
      if (discards(answer.text)) {
        await adhoc.discard(id);
        await this.say(app, key, ["the change was discarded. Nothing was pushed."]);
        return;
      }
      try {
        const pushed = await adhoc.approve(id, `jira:${answer.author ?? answer.authorId ?? "someone"}`);
        await this.say(app, key, [`pushed to ${pushed.branch} of ${pushed.repository} (${pushed.commit?.slice(0, 10)}), approved by ${answer.author ?? "a commenter"}.`, ...(pushed.deployment ? [`Deploying ${pushed.branch} to ${pushed.deployment.environment}. A comment will follow when it is done.`] : [])]);
        said("pushed");
      } catch (error) {
        await this.say(app, key, ["the change was not pushed.", error instanceof Error ? error.message : String(error), `Put the ${settings.label} label back to make it again on the latest ${record.branch}.`]);
        said("failed");
      }
      return;
    }

    if (record.status === "pushed" && record.deployment && record.reported !== "deployed") {
      const { deployment } = record;
      if (deployment.state === "running") return;
      await this.say(
        app,
        key,
        deployment.state === "done"
          ? [`${record.branch} is deployed to ${deployment.environment}.`, ...deployment.lines.map((line) => `- ${line}`)]
          : [`the deploy of ${record.branch} to ${deployment.environment} failed.`, deployment.error ?? "", "The change is on the branch. Deploy it again from Jenkins once the cause is fixed."]
      );
      said("deployed");
    }
  }
}
