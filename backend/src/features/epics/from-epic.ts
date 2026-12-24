import fs from "node:fs";
import path from "node:path";

import type { IssueTracker } from "../../connectors/trackers/types.js";
import { downloadStoryAttachments } from "../../pipeline/core/jira-attachments.js";
import { postComment } from "../../pipeline/grooming/refine.js";
import type { EpicPolicy } from "../../platform/policy/epics.js";
import { refusesSecrets } from "../../platform/security/settings.js";
import { protectDocumentText } from "../../platform/privacy/files.js";
import { scanInput } from "../../platform/security/enforce.js";
import { describeFindings } from "../../platform/security/secrets.js";
import type { SecuritySettings } from "../../platform/security/settings.js";
import type { Application } from "../../types.js";
import { documentForAgent } from "./service.js";
import type { EpicDraft } from "./drafts.js";
import type { DraftStore } from "./store.js";
import { publishDraft } from "./publish.js";

/** Most characters taken from one attached file, and from everything together. A longer one is cut, and the cut is said. */
const perFile = 150_000;
const overall = 300_000;

export interface EpicStoriesDeps {
  app: Application;
  tracker: Pick<IssueTracker, "getStory" | "downloadAttachment" | "createIssue" | "browseUrl"> & Partial<Pick<IssueTracker, "setFields" | "linkIssues" | "listChildren" | "addComment" | "addRichComment">>;
  policy: EpicPolicy;
  store: DraftStore;
  security: SecuritySettings;
  /** Where the epic's attachments are saved and the combined requirement is written. */
  workDir: string;
  /** Plans the stories from the requirement. The server passes the agent; a test passes a fake. */
  plan: (input: { file: string; name: string; guidance: string; epicKey: string }) => Promise<EpicDraft>;
  /** Create the stories, or only plan them for a person to review in the console. */
  publish: boolean;
  productName: string;
  log: (message: string) => void;
}

export interface EpicStoriesOutcome {
  /** What to post on the epic, in markdown. */
  comment: string;
  created: Array<{ key: string; summary: string }>;
}

/** The file name as the person attached it: the saved name starts with the attachment's id. */
const shownName = (file: string) => path.basename(file).replace(/^\d+-/, "");

/**
 * An epic in the tracker with a requirement attached (a page, a document, a deck, a spreadsheet, a text file) and/or written in its
 * description: reads them, plans a small ordered set of stories in the application's own format, and creates them under the epic. Everything
 * is checked for secrets first, like anything else handed to the agent, and a requirement that has one is not used. The stories already
 * under the epic are shown to the agent so it does not repeat them. Nothing is created for a requirement that cannot be read.
 */
export async function createStoriesFromEpic(deps: EpicStoriesDeps, epicKey: string, guidance = ""): Promise<EpicStoriesOutcome> {
  const { tracker, log } = deps;
  const epic = await tracker.getStory(epicKey);
  if (!/^epic$/i.test(epic.issueType ?? "")) return { comment: `The label that asks for stories is for an epic, and ${epicKey} is a ${epic.issueType || "issue"}. Nothing was created.`, created: [] };

  const folder = path.join(deps.workDir, epicKey);
  fs.mkdirSync(folder, { recursive: true });
  const saved = await downloadStoryAttachments(tracker, epic, path.join(deps.workDir, "files"), log);
  const used: string[] = [];
  const unreadable: string[] = [];
  const pieces: string[] = [];
  let total = 0;
  const description = (epic.description ?? "").trim();
  if (description) {
    pieces.push(`## The epic's description\n\n${description}`);
    total += description.length;
  }
  for (const file of saved) {
    try {
      const document = documentForAgent(file, path.join(folder, "converted"));
      let text = fs.readFileSync(document.path, "utf8");
      if (text.length > perFile) text = `${text.slice(0, perFile)}\n\n[The rest of this file was cut: it is longer than ${perFile} characters.]`;
      if (total + text.length > overall) {
        unreadable.push(`${shownName(file)} (left out: too much text together)`);
        continue;
      }
      pieces.push(`## ${shownName(file)}\n\n${text}`);
      total += text.length;
      used.push(shownName(file));
    } catch {
      unreadable.push(`${shownName(file)} (it cannot be read as text)`);
    }
  }
  if (total < 200) {
    return {
      comment: ["### No stories were created", "There is nothing to plan from. Attach a requirement to this epic (a page, a document, a deck, a spreadsheet or a text file) or write what is needed in its description, then ask again.", ...(unreadable.length ? ["", `Not readable: ${unreadable.join(", ")}.`] : [])].join("\n"),
      created: [],
    };
  }

  // Anything given to the agent goes to the model provider, so a secret in the requirement is a reason to stop. There is nobody to ask here.
  if (refusesSecrets(deps.security.secrets)) {
    const findings = scanInput({ texts: [{ where: "the requirement", text: pieces.join("\n\n") }, { where: "the request", text: guidance }] }, deps.security.extraPatterns);
    if (findings.length > 0) {
      return { comment: `### No stories were created\nThe requirement looks like it contains ${describeFindings(findings)}, and this application's policy does not send that to the agent. Remove it (and rotate it if it was ever real), then ask again.`, created: [] };
    }
  }
  // What the agent reads is the requirement with personal data replaced by stand-ins. The original is not written to disk.
  const combined = path.join(folder, "requirement.md");
  fs.writeFileSync(combined, protectDocumentText(`# Epic ${epicKey}: ${epic.summary}\n\n${pieces.join("\n\n")}\n`, `epic:${epicKey}`));

  const draft = await deps.plan({ file: combined, name: epic.summary, guidance, epicKey });
  if (draft.status === "failed" || !draft.plan) throw new Error(draft.error || "The plan could not be made.");
  const sources = used.length ? `From ${used.map((name) => `**${name}**`).join(", ")}${description ? " and the epic's description" : ""}.` : "From the epic's description.";
  const skipped = unreadable.length ? ` Not used: ${unreadable.join(", ")}.` : "";

  if (!deps.publish) {
    return { comment: [`### ${draft.plan.stories.length} stories planned, not created`, `${sources}${skipped}`, ...draft.plan.stories.map((story, index) => `${index + 1}. **${story.summary}**`), "", "Review and create them under Epics in the agent console."].join("\n"), created: [] };
  }

  const result = await publishDraft({ tracker: tracker as IssueTracker, policy: deps.policy, store: deps.store, log }, draft, { epicKey });
  const planned = (ref: string) => draft.plan!.stories.find((story) => story.ref === ref);
  const flagged = (ref: string) => (planned(ref)?.flags ?? []).length;
  const lines = [`### ${result.created.length} ${result.created.length === 1 ? "story" : "stories"} created under this epic`, `${sources}${skipped} Stories already under the epic were shown to the agent so it did not repeat them.`];
  result.created.forEach((item, index) => {
    const readiness = planned(item.ref)?.readiness;
    lines.push(`${index + 1}. **${item.key}** ${item.summary}${readiness ? ` (format ${readiness.score}/100${readiness.ready ? "" : ", needs work"})` : ""}${flagged(item.ref) ? ` — ${flagged(item.ref)} open ${flagged(item.ref) === 1 ? "point" : "points"} to read` : ""}`);
  });
  if (result.kept.length) lines.push("", `Already created earlier: ${result.kept.map((item) => item.key).join(", ")}.`);
  if (result.failed.length) lines.push("", "### Not created", ...result.failed.map((item) => `- ${item.summary}: ${item.error}`));
  if (result.linkProblems.length) lines.push("", `Links between stories that could not be made: ${result.linkProblems.join("; ")}.`);
  if (draft.plan.notes.length) lines.push("", "### About the document", ...draft.plan.notes.map((note) => `- ${note}`));
  lines.push("", "Each story is in To Do, in the team's format. Put the label refine-story on one to polish it and fill its fields, then move it to AI Implementation to build it.");
  return { comment: lines.join("\n"), created: result.created.map((item) => ({ key: item.key, summary: item.summary })) };
}

/** Which epics were already handled and when, so a comment that asked for stories is not answered twice. */
export class EpicRequests {
  private readonly file: string;

  constructor(stateDir: string) {
    this.file = path.join(stateDir, "epic-requests.json");
  }

  private read(): Record<string, string> {
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
      return parsed && typeof parsed === "object" ? (parsed as Record<string, string>) : {};
    } catch {
      return {};
    }
  }

  /** When this epic was last handled. */
  at(key: string): string | undefined {
    return this.read()[key];
  }

  mark(key: string, at = new Date().toISOString()) {
    const all = this.read();
    all[key] = at;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(all, null, 1));
    } catch {
      // A convenience: nothing fails because this could not be written.
    }
  }
}

export { postComment };
