import type { IssueTracker } from "../../connectors/trackers/types.js";
import { isAgentComment, postComment } from "../../pipeline/grooming/refine.js";
import { targetBranchFromDescription, targetBranchFromField } from "../../pipeline/intake/target-branch.js";
import type { UiAuditPolicy } from "../../platform/policy/ui-audit.js";
import type { Application, Story } from "../../types.js";
import type { UiAuditRecord, UiAuditRuns } from "./index.js";
import { auditJiraComment, auditReport } from "./report.js";

export interface UiAuditJiraSettings {
  enabled: boolean;
  /** The label that asks for an audit. It comes off the task as soon as the agent has taken it. */
  label: string;
  /** Who may approve or discard by comment: display names or account ids. Empty: anyone who can comment on the task. */
  approvers: string[];
  /** The tracker field that holds the branch, as in intake.target_branch_field. */
  branchField: string;
}

export interface UiAuditJiraDeps {
  audits: UiAuditRuns;
  trackerFor: (app: Application) => Pick<IssueTracker, "getStory"> & Partial<Pick<IssueTracker, "findByLabel" | "removeLabel" | "addComment" | "addRichComment">>;
  settings: UiAuditJiraSettings;
  productName: string;
  consoleUrl: string;
  log: (line: string) => void;
}

export interface UiAuditTask {
  base: string;
  scope: string[];
  mode: "report" | "fix";
  markup: boolean;
  relax: string[];
}

const line = (description: string, label: string) => new RegExp(`^\\s*${label}\\s*:\\s*(.+?)\\s*$`, "im").exec(description)?.[1] ?? "";

/**
 * What a task asks for, from its description: the branch to start from (the Target branch field, or "Base branch:" / "Target branch:" on a line), the
 * scope (paths, comma separated or one per line under "Scope:"), "Mode: report" for a report with no changes, "Allow: markup" to let component
 * files change in presentation, and "Relax: functional" to turn a guardrail off (only if the application's policy allows it).
 */
export function readUiAuditTask(story: Pick<Story, "description" | "fields">, policy: UiAuditPolicy, branchField: string): UiAuditTask | { problem: string } {
  const description = story.description ?? "";
  const fromField = branchField ? targetBranchFromField(story.fields?.[branchField.toLowerCase()] ?? "") : {};
  const named = line(description, "base branch");
  const base = fromField.branch || named || targetBranchFromDescription(description).branch || "";
  if (!base) return { problem: `Say which branch to start from: write "Base branch: ${policy.baseBranches[0]}" on its own line in the description, or fill the ${branchField || "Target branch"} field.` };
  const scopeBlock = /^\s*scope\s*:\s*([\s\S]*?)(?=^\s*[A-Za-z ]+:\s|\s*$(?![\s\S]))/im.exec(description)?.[1] ?? line(description, "scope");
  const scope = scopeBlock.split(/[,\n]/).map((item) => item.replace(/^[\s*•-]+/, "").trim()).filter((item) => /^[\w./*-]+$/.test(item));
  if (scope.length === 0) return { problem: `Say what to audit: write "Scope: ${policy.uiRoot}/src/components/customer/Dashboard" (paths, separated by commas) on its own line in the description.` };
  return { base, scope, mode: /^report/i.test(line(description, "mode")) ? "report" : "fix", markup: /markup/i.test(line(description, "allow")), relax: line(description, "relax").split(/[,\s]+/).filter((item) => ["library", "functional", "breaking"].includes(item.toLowerCase())).map((item) => item.toLowerCase()) };
}

const approves = (text: string) => /^approve\b/i.test(text.trim());
const discards = (text: string) => /^(discard|cancel|reject)\b/i.test(text.trim());

/**
 * UI design audits asked for in Jira. A task with the label (and a branch and a scope named in its description) is taken: the label comes off, the
 * audit runs, and a comment says what it found and changed, the guardrails it passed and what it put back. A comment that starts with "approve" pushes
 * the audit's own branch and opens one pull request into the branch it started from; "discard" throws it away. Each step is said once on the task.
 */
export class UiAuditJira {
  private busy = false;

  constructor(private readonly deps: UiAuditJiraDeps) {}

  async sweep(app: Application) {
    if (!this.deps.settings.enabled || this.busy || !app.policy?.uiAudit) return;
    this.busy = true;
    try {
      await this.take(app);
      for (const record of this.deps.audits.list(60)) {
        if (record.issueKey && record.applicationId === app.id) await this.follow(app, record.id).catch((error) => this.deps.log(`UI audit ${record.issueKey}: ${error instanceof Error ? error.message : String(error)}`));
      }
    } finally {
      this.busy = false;
    }
  }

  private say(app: Application, key: string, text: string) {
    return postComment(this.deps.trackerFor(app), key, text).catch((error) => this.deps.log(`UI audit ${key}: could not comment: ${error instanceof Error ? error.message : String(error)}`));
  }

  private plain(app: Application, key: string, lines: string[]) {
    return this.say(app, key, [`${this.deps.productName}: ${lines[0]}`, ...lines.slice(1)].join("\n"));
  }

  private async take(app: Application) {
    const { settings, audits, log } = this.deps;
    const policy = app.policy!.uiAudit!;
    const tracker = this.deps.trackerFor(app);
    if (!tracker.findByLabel) return;
    let found: Array<{ key: string }> = [];
    try {
      found = await tracker.findByLabel(app.projects, settings.label);
    } catch (error) {
      log(`UI audit: could not look for ${settings.label} in ${app.name}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    for (const { key } of found) {
      await tracker.removeLabel?.(key, settings.label).catch(() => undefined);
      try {
        const story = await tracker.getStory(key, { fieldNames: [settings.branchField].filter(Boolean) });
        const wanted = readUiAuditTask(story, policy, settings.branchField);
        if ("problem" in wanted) {
          await this.plain(app, key, ["this UI audit was not started.", wanted.problem, `Fix the task and put the ${settings.label} label back.`]);
          continue;
        }
        const record = await audits.start("jira", { applicationId: app.id, base: wanted.base, scope: wanted.scope, mode: wanted.mode, markup: wanted.markup, relax: wanted.relax, issueKey: key });
        await this.plain(app, key, [
          `${wanted.mode === "report" ? "auditing" : "auditing and fixing"} ${wanted.scope.join(", ")} on a branch of ${wanted.base}.`,
          wanted.mode === "report" ? "This is a report only: nothing is changed." : "Nothing reaches the remote until it has been read and approved. The guardrails (no library change, no functional change, no breaking change) are checked on the diff, and any file that breaks one is put back.",
          "A comment will follow with the report.",
        ]);
        log(`UI audit ${record.id}: ${key} taken.`);
      } catch (error) {
        await this.plain(app, key, ["this UI audit was not started.", error instanceof Error ? error.message : String(error), `Fix the task and put the ${settings.label} label back.`]);
      }
    }
  }

  private allowed(comment: { author?: string; authorId?: string }) {
    const { approvers } = this.deps.settings;
    if (!approvers.length) return true;
    const names = approvers.map((item) => item.toLowerCase());
    return [comment.author, comment.authorId].some((value) => value && names.includes(value.toLowerCase()));
  }

  private async follow(app: Application, id: string) {
    const { audits, settings, productName, consoleUrl } = this.deps;
    const record = audits.get(id) as UiAuditRecord | null;
    if (!record?.issueKey || record.status === "running" || record.status === "discarded") return;
    const key = record.issueKey;
    const said = (step: string) => audits.patch(id, { reported: step });

    if (record.status === "failed") {
      if (record.reported === "failed") return;
      await this.plain(app, key, ["this UI audit failed.", record.error ?? "It did not finish.", `Nothing was pushed. Put the ${settings.label} label back to try again.`]);
      said("failed");
      return;
    }
    if (record.status === "report" || record.status === "nothing") {
      if (record.reported === record.status) return;
      await this.say(app, key, auditJiraComment(record.facts!, productName, consoleUrl));
      said(record.status);
      return;
    }
    if (record.status === "pushed") {
      if (record.reported === "pushed") return;
      await this.plain(app, key, [`pushed ${record.branch} and ${record.pullRequest && !record.pullRequest.manual ? "opened" : "ready to open"} one pull request into ${record.base}.`, record.pullRequest ? `Pull request: ${record.pullRequest.url}` : "", `Commit ${record.commit?.slice(0, 10)}. To undo, close the pull request and delete the branch: ${record.base} was never touched.`].filter(Boolean));
      said("pushed");
      return;
    }
    if (record.status === "ready") {
      if (record.reported !== "ready" && !record.reported?.startsWith("refused:")) {
        await this.say(app, key, auditJiraComment(record.facts!, productName, consoleUrl));
        said("ready");
        return;
      }
      const story = await this.deps.trackerFor(app).getStory(key);
      const since = Date.parse(record.readyAt ?? record.updatedAt) || 0;
      const answer = (story.commentInfo ?? []).filter((comment) => Date.parse(comment.created) > since && !isAgentComment(comment.text, productName) && (approves(comment.text) || discards(comment.text))).at(-1);
      if (!answer) return;
      if (!this.allowed(answer)) {
        if (record.reported !== `refused:${answer.id}`) {
          await this.plain(app, key, [`${answer.author ?? "that comment"} is not on the list of people who may approve UI audits, so nothing was done.`]);
          said(`refused:${answer.id}`);
        }
        return;
      }
      if (discards(answer.text)) {
        await audits.discard(id);
        await this.plain(app, key, ["the audit was discarded. Nothing was pushed."]);
        return;
      }
      try {
        await audits.approve(id, `jira:${answer.author ?? answer.authorId ?? "someone"}`);
      } catch (error) {
        await this.plain(app, key, ["the audit was not pushed.", error instanceof Error ? error.message : String(error)]);
        said("failed");
      }
    }
  }
}

/** For the pull request: the report, with the guardrail verdict first. */
export const pullRequestDescription = (record: UiAuditRecord) => (record.facts ? auditReport(record.facts) : `UI design audit ${record.id}`);
