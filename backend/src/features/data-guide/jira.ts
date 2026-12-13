import type { IssueTracker } from "../../connectors/trackers/types.js";
import { isAgentComment, postComment } from "../../pipeline/grooming/refine.js";
import type { Application } from "../../types.js";
import type { DataAnswer, DataGuide } from "./index.js";

export interface DataGuideJiraSettings {
  enabled: boolean;
  /** What a comment starts with to ask, such as "ask data". The words after it are the question. */
  phrase: string;
  /** Who may ask by comment: display names or account ids. Empty: anyone who can comment on the issue. */
  askers: string[];
}

export interface DataGuideJiraDeps {
  guide: DataGuide;
  trackerFor: (app: Application) => Pick<IssueTracker, "getStory"> & Partial<Pick<IssueTracker, "findByComment" | "addComment" | "addRichComment">>;
  settings: DataGuideJiraSettings;
  productName: string;
  log: (line: string) => void;
}

const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/** The question in a comment that starts with the phrase, or null when it does not. "Ask data: how many…" and "ask data - how many…" both work. */
export function questionIn(text: string, phrase: string): string | null {
  const trimmed = text.trim();
  if (!trimmed.toLowerCase().startsWith(phrase.toLowerCase())) return null;
  const rest = trimmed.slice(phrase.length);
  if (rest && /^[A-Za-z0-9]/.test(rest)) return null;
  return rest.replace(/^[\s:,.\-–—]+/, "").trim() || null;
}

/**
 * The manager's way in from Jira: a comment on any issue that starts with "ask data" is a question. The agent says it is looking, answers in a
 * comment on the same issue, and a later "ask data" comment on that issue is a follow-up in the same thread. It uses the answers' own records,
 * so each question is answered once and a restart loses nothing.
 */
export class DataGuideJira {
  private busy = false;

  constructor(private readonly deps: DataGuideJiraDeps) {}

  async sweep(app: Application) {
    if (!this.deps.settings.enabled || this.busy || !app.projects.length) return;
    this.busy = true;
    try {
      await this.take(app);
      for (const record of this.deps.guide.list(80)) {
        if (record.issueKey && record.applicationId === app.id && !record.reported && record.status !== "running") await this.report(app, record).catch((error) => this.deps.log(`Data guide ${record.issueKey}: ${error instanceof Error ? error.message : String(error)}`));
      }
    } finally {
      this.busy = false;
    }
  }

  private say(app: Application, key: string, lines: string[]) {
    return postComment(this.deps.trackerFor(app), key, [`${this.deps.productName}: ${lines[0]}`, ...lines.slice(1)].join("\n"));
  }

  private allowed(comment: { author?: string; authorId?: string }) {
    const { askers } = this.deps.settings;
    if (!askers.length) return true;
    const names = askers.map((item) => item.toLowerCase());
    return [comment.author, comment.authorId].some((value) => value && names.includes(value.toLowerCase()));
  }

  private async take(app: Application) {
    const { guide, settings, productName, log } = this.deps;
    const tracker = this.deps.trackerFor(app);
    if (!tracker.findByComment) return;
    let found: Array<{ key: string }> = [];
    try {
      found = await tracker.findByComment(app.projects, settings.phrase, 25, { anyType: true, includeDone: true, days: 3 });
    } catch (error) {
      log(`Data guide: could not look for questions in ${app.name}: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const known = new Set(guide.list(500).flatMap((record) => (record.commentId ? [record.commentId] : [])));
    for (const { key } of found) {
      const story = await tracker.getStory(key);
      for (const comment of story.commentInfo ?? []) {
        if (known.has(comment.id) || isAgentComment(comment.text, productName)) continue;
        const question = questionIn(comment.text, settings.phrase);
        if (!question) continue;
        known.add(comment.id);
        const by = `jira:${comment.author ?? comment.authorId ?? "someone"}`;
        if (!this.allowed(comment)) {
          guide.refuse(by, { applicationId: app.id, question, issueKey: key, commentId: comment.id }, "Not on the list of people who may ask.");
          await this.say(app, key, [`${comment.author ?? "that comment"} is not on the list of people who may ask data questions here, so it was not answered.`]).catch(() => undefined);
          continue;
        }
        const earlier = guide.list(500).filter((record) => record.issueKey === key).at(-1);
        try {
          await guide.ask(by, { applicationId: app.id, question, source: "jira", issueKey: key, commentId: comment.id, ...(earlier ? { threadId: earlier.threadId } : {}) });
          await this.say(app, key, ["looking into this data question. It can take a few minutes; the answer will be posted here."]).catch(() => undefined);
        } catch (error) {
          // A question that cannot be asked (a secret in it, too long) is said once, here, and never retried: the comment is recorded as handled.
          guide.refuse(by, { applicationId: app.id, question, issueKey: key, commentId: comment.id }, error instanceof Error ? error.message : String(error));
          await this.say(app, key, ["this data question was not answered.", error instanceof Error ? error.message : String(error)]).catch(() => undefined);
        }
      }
    }
  }

  private async report(app: Application, record: DataAnswer) {
    const key = record.issueKey!;
    if (record.status === "failed") {
      await this.say(app, key, ["this data question could not be answered.", record.error ?? "It failed.", "Comment again to retry."]);
    } else {
      const ran = record.queries.map((query) => `- ${query.summary || "A query"}: ${query.ok ? clip(JSON.stringify(query.result ?? ""), 200) : `not run (${query.reason})`}`);
      await this.say(app, key, [
        `answer to ${record.question.length > 80 ? `${record.question.slice(0, 79)}…` : record.question}`,
        "",
        clip(record.answer ?? "", 12_000),
        ...(ran.length ? ["", "What was asked of the database (read-only, personal fields removed):", ...ran] : record.live ? ["", "No numbers were read from the database for this answer."] : ["", "The live database is not connected, so this comes from the code and the data dictionary."]),
        "",
        "Personal and secret data in anything sent to the AI is masked automatically. Comment ask data: followed by another question to carry on.",
      ]);
    }
    this.deps.guide.markReported(record.id);
  }
}
