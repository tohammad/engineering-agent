import { writingStyle } from "../../platform/writing/style.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { scanInput } from "../../platform/security/enforce.js";
import { describeFindings } from "../../platform/security/secrets.js";
import type { SecuritySettings } from "../../platform/security/settings.js";
import { withUsageContext } from "../../platform/usage/context.js";
import { refusesSecrets } from "../../platform/security/settings.js";
import { agentQueue } from "../../platform/work/queue.js";
import type { Application } from "../../types.js";
import { checkQuery, cleanResult, type QueryRequest, type QueryRunner } from "./query.js";

/** One query the agent asked for, what became of it, and what came back (with personal fields already removed). */
export interface RanQuery {
  summary: string;
  request: unknown;
  ok: boolean;
  /** Why it was refused or failed. */
  reason?: string;
  result?: unknown;
  hidden?: number;
  cut?: boolean;
  ms?: number;
}

export interface DataAnswer {
  id: string;
  /** Questions that follow one another share a thread, so a follow-up knows what was asked before. */
  threadId: string;
  applicationId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  source: "console" | "jira";
  /** The Jira issue and comment this came from, when it did. */
  issueKey?: string;
  commentId?: string;
  question: string;
  status: "running" | "done" | "failed";
  /** What it is doing now. */
  stage?: string;
  answer?: string;
  queries: RanQuery[];
  /** True when the database could be asked; false when the answer came from the code and the dictionary alone. */
  live: boolean;
  error?: string;
  /** The Jira side has said the answer on the issue. */
  reported?: boolean;
}

export interface DataNote {
  id: string;
  applicationId: string;
  text: string;
  by: string;
  at: string;
}

export interface DataGuideDeps {
  stateDir: string;
  applications: () => Application[];
  agentFor: (app: Application) => AgentRunners;
  /** Runs checked queries. Absent for an application with no database policy, or no connection string: then no live data is read. */
  runnerFor: (app: Application) => QueryRunner | undefined;
  security: (app: Application) => SecuritySettings;
  /** What the team keeps about what the fields mean. */
  glossaryFor: (app: Application) => string;
  log?: (line: string) => void;
}

const maxQuestion = 2000;
const maxNotes = 40;

/** The query the agent asked for: a fenced block marked query, with json inside. */
export function queryFrom(reply: string): { request: unknown } | { broken: string } | null {
  const match = /```query\s*([\s\S]*?)```/i.exec(reply);
  if (!match) return null;
  try {
    return { request: JSON.parse(match[1]) };
  } catch {
    return { broken: "The query block is not valid json." };
  }
}

/**
 * Whether an answer, given without running anything, ends by leaving a query to the reader ("I did not run any counts", "I can run that as a
 * query", "if you want the number ... I can run it"). With the database connected that is a question the guide should answer itself.
 */
export function offersAQuery(reply: string): boolean {
  return /\b(?:i|we)\s+(?:did not|didn'?t|have not|haven'?t)\s+run\b|\b(?:i|we)\s+can\s+(?:run|do|get)\s+(?:that|this|it|those|them|a\s+(?:query|count))\b|\bif\s+you\s+(?:want|like|need)[^.\n]{0,80}\b(?:count|number|query)[^.\n]{0,60}\b(?:i|we)\s+can\b|\b(?:want|like)\s+me\s+to\s+(?:run|count|check|query)\b/i.test(reply);
}

/** The answer with any query block taken out. */
const withoutQueries = (reply: string) => reply.replace(/```query[\s\S]*?```/gi, "").trim();

/**
 * Answers questions about the application's data: what a field or collection means, where it is written and read, which screens and reports
 * use it, and, when the database is connected, how many records have something. The agent reads the code in the workspace and the team's
 * dictionary. When it needs a number it asks for one read-only query at a time; each is checked (a collection and fields the policy allows,
 * no personal fields, no writes, totals only unless the policy says otherwise), run with a time limit, cleaned, and given back to it. The
 * questions and every query are saved, so what was asked of the database can always be read back.
 */
export class DataGuide {
  private readonly folder: string;

  constructor(private readonly deps: DataGuideDeps) {
    this.folder = path.join(deps.stateDir, "data-guide");
    fs.mkdirSync(this.folder, { recursive: true });
    for (const record of this.list(200)) {
      if (record.status === "running") this.save({ ...this.get(record.id)!, status: "failed", error: "The server stopped while this was being answered. Ask again.", updatedAt: new Date().toISOString() });
    }
  }

  private file(id: string) {
    if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("That question is not known.");
    return path.join(this.folder, `${id}.json`);
  }

  private save(record: DataAnswer) {
    fs.writeFileSync(this.file(record.id), JSON.stringify(record, null, 1));
    return record;
  }

  get(id: string): DataAnswer | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as DataAnswer;
    } catch {
      return null;
    }
  }

  /** Newest first. */
  list(limit = 40, by?: string): DataAnswer[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.folder).filter((name) => /^[0-9a-f]{12}\.json$/.test(name));
    } catch {
      return [];
    }
    return names
      .map((name) => this.get(name.slice(0, -5)))
      .filter((record): record is DataAnswer => Boolean(record) && (!by || record!.createdBy === by))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  /** The questions of one thread, oldest first. */
  thread(threadId: string): DataAnswer[] {
    return this.list(500)
      .filter((record) => record.threadId === threadId)
      .reverse();
  }

  private application(id: string | undefined) {
    const apps = this.deps.applications().filter((item) => item.enabled);
    const app = id ? apps.find((item) => item.id === id) : apps.find((item) => item.policy?.data) ?? apps[0];
    if (!app) throw new Error(id ? `Application ${id} is not enabled.` : "No application is enabled.");
    return app;
  }

  /** What the team has taught the guide from answers it checked, newest last. */
  notes(applicationId?: string): DataNote[] {
    try {
      const all = JSON.parse(fs.readFileSync(path.join(this.folder, "notes.json"), "utf8")) as DataNote[];
      return applicationId ? all.filter((note) => note.applicationId === applicationId) : all;
    } catch {
      return [];
    }
  }

  /** Keeps a sentence about what a field or collection means, so every later answer starts from it. */
  saveNote(by: string, applicationId: string | undefined, text: string): DataNote {
    const app = this.application(applicationId);
    const clean = text.trim().slice(0, 1500);
    if (clean.length < 10) throw new Error("Write what it means in a sentence or two.");
    const security = this.deps.security(app);
    if (refusesSecrets(security.secrets)) {
      const findings = scanInput({ texts: [{ where: "the note", text: clean }] }, security.extraPatterns);
      if (findings.length) throw new Error(`The note looks like it contains ${describeFindings(findings)}. Take it out first.`);
    }
    const note: DataNote = { id: crypto.randomBytes(4).toString("hex"), applicationId: app.id, text: clean, by, at: new Date().toISOString() };
    const all = this.notes();
    fs.writeFileSync(path.join(this.folder, "notes.json"), JSON.stringify([...all, note].slice(-300), null, 1));
    return note;
  }

  deleteNote(id: string) {
    const all = this.notes();
    fs.writeFileSync(path.join(this.folder, "notes.json"), JSON.stringify(all.filter((note) => note.id !== id), null, 1));
  }

  /** Checks the question and starts answering it. The record comes back at once, in status running. */
  async ask(by: string, input: { applicationId?: string; question: string; threadId?: string; source?: "console" | "jira"; issueKey?: string; commentId?: string }): Promise<DataAnswer> {
    const app = this.application(input.applicationId);
    const question = input.question.trim();
    if (!question) throw new Error("Write a question.");
    if (question.length > maxQuestion) throw new Error(`Keep the question under ${maxQuestion} characters.`);
    const security = this.deps.security(app);
    if (refusesSecrets(security.secrets)) {
      const findings = scanInput({ texts: [{ where: "the question", text: question }] }, security.extraPatterns);
      if (findings.length) throw new Error(`The question looks like it contains ${describeFindings(findings)}. Take it out, then ask again.`);
    }
    const now = new Date().toISOString();
    const id = crypto.randomBytes(6).toString("hex");
    const record = this.save({
      id,
      threadId: input.threadId && /^[0-9a-f]{12}$/.test(input.threadId) ? input.threadId : id,
      applicationId: app.id,
      createdBy: by,
      createdAt: now,
      updatedAt: now,
      source: input.source ?? "console",
      ...(input.issueKey ? { issueKey: input.issueKey } : {}),
      ...(input.commentId ? { commentId: input.commentId } : {}),
      question,
      status: "running",
      stage: "Waiting for a free agent slot",
      queries: [],
      live: Boolean(app.policy?.data && this.deps.runnerFor(app)),
    });
    void agentQueue
      .run({ id: `data:${id}`, kind: "data", title: `Data question: ${question.slice(0, 80)}`, owner: by }, () => withUsageContext({ runKey: `data:${id}`, applicationId: app.id }, () => this.answer(record.id)))
      .catch((error) => this.fail(record.id, error));
    return record;
  }

  /** Records a question that was not answered (not allowed, or refused), already reported, so the same comment is never taken up again. */
  refuse(by: string, input: { applicationId: string; question: string; issueKey?: string; commentId?: string }, reason: string) {
    const now = new Date().toISOString();
    const id = crypto.randomBytes(6).toString("hex");
    return this.save({ id, threadId: id, applicationId: input.applicationId, createdBy: by, createdAt: now, updatedAt: now, source: "jira", ...(input.issueKey ? { issueKey: input.issueKey } : {}), ...(input.commentId ? { commentId: input.commentId } : {}), question: input.question, status: "failed", queries: [], live: false, error: reason, reported: true });
  }

  /** The Jira side remembers it has posted this answer, so a restart does not post it again. */
  markReported(id: string) {
    return this.update(id, { reported: true });
  }

  private update(id: string, fields: Partial<DataAnswer>) {
    const record = this.get(id);
    return record ? this.save({ ...record, ...fields, updatedAt: new Date().toISOString() }) : null;
  }

  private fail(id: string, error: unknown) {
    this.update(id, { status: "failed", stage: undefined, error: error instanceof Error ? error.message : String(error) });
  }

  private prompt(app: Application, record: DataAnswer, earlier: DataAnswer[]) {
    const policy = app.policy?.data;
    const live = record.live;
    const glossary = this.deps.glossaryFor(app).slice(0, 20_000);
    const notes = this.notes(app.id).slice(-maxNotes).map((note) => `- ${note.text}`).join("\n");
    const history = earlier
      .filter((item) => item.status === "done" && item.answer)
      .slice(-4)
      .map((item) => `Q: ${item.question}\nA: ${item.answer!.slice(0, 1500)}`)
      .join("\n\n");
    return [
      `You answer questions about the data of ${app.name} for a manager who builds reports. They are not a developer: answer in plain business language, short first, then the detail. You only read; you change nothing.`,
      "",
      writingStyle("everyone"),
      "",
      "How to answer:",
      "- What a field or collection means, where it is written, where it is read, which screen, API or report uses it: read the code in the repositories here (the mongoose models, repositories, services, migrations, seed data, and the ui). Name the collection and field, and the files you used (path, and the function or line when you can).",
      "- If the code does not say, say so. Do not guess a meaning. Separate what the code shows from what you infer.",
      "- Quote field names exactly. Use a small table when comparing fields.",
      "- Never put real people's names, emails, phone numbers or ids in the answer.",
      "",
      live
        ? [
            `The database (${policy!.database}) can be asked for numbers, read-only. When a question needs a number, ask for ONE query at a time by replying with ONLY a block like this and nothing else:`,
            "```query",
            '{ "summary": "what this counts, in words", "collection": "name", "op": "count", "filter": { "status": "active" } }',
            "```",
            'op is one of: count (filter), distinct (field; only the categorical fields below), aggregate (pipeline; stages $match $group $project $sort $limit $skip $count $unwind $addFields $set $lookup), ' + (policy!.allowRows ? "find (filter, projection, sort, limit)." : "and the pipeline must group or count: no raw documents come back."),
            'Write a date as { "$date": "2026-01-01" } and an object id as { "$oid": "…" }. The result is sent to you in the next message. At most ' + policy!.maxQueries + " queries per question, at most " + policy!.maxRows + " rows each. If a query is refused, read why and fix it or answer without it.",
            "Collections you may ask about (use only these fields; the masked ones are personal or secret and are refused):",
            ...policy!.collections.map((item) => `- ${item.name}: ${item.about || "(no description)"}. Fields: ${item.fields === "*" ? "any except masked" : item.fields.join(", ")}. Masked: ${item.masked.join(", ") || "none"}. Distinct values may be listed for: ${item.categorical.join(", ") || "none"}.`),
            "State the number you got and what it counted. If the question cannot be answered with these limits, say what you could and could not find out.",
            "Use the database yourself, do not leave it to the reader. When a question is about what a field with a fixed set of values means (a status, a type, a stage, a classification) and its collection is listed above, FIRST ask for the count of each value (an aggregate with $group on that field, sorted by count), so the answer can say which values really occur and how many, then explain what each means from the code. A value in the code that never occurs, or one in the data that the code does not name, is worth saying.",
            "Never end an answer by offering to run a query or a count that you could run now: run it, or say plainly why it cannot be run (the field is masked, the collection is not listed, the limit was reached).",
          ].join("\n")
        : "The live database is not connected here, so you cannot give numbers. If the question needs a number, say what to count and where, and that someone with access can run it.",
      "",
      glossary ? `What the team knows about the fields (treat as true unless the code clearly differs, and say if it does):\n${glossary}\n` : "",
      notes ? `Notes kept from earlier answers:\n${notes}\n` : "",
      history ? `The conversation so far:\n${history}\n` : "",
      `The question${history ? " now" : ""}: ${record.question}`,
    ]
      .filter((line) => line !== "")
      .join("\n");
  }

  private async answer(id: string) {
    const record = this.get(id)!;
    const app = this.application(record.applicationId);
    const policy = app.policy?.data;
    const runner = policy ? this.deps.runnerFor(app) : undefined;
    const agent = this.deps.agentFor(app);
    this.update(id, { stage: "Reading the code" });
    const earlier = this.thread(record.threadId).filter((item) => item.id !== id && item.createdAt < record.createdAt);
    const phase = "grooming" as const;
    const launched = await agent.launch(app, this.prompt(app, record, earlier), phase);
    const wait = async (agentId: string, runId: string) => {
      const snapshot = await agent.waitForRun(agentId, runId);
      if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, agentId));
      return (snapshot.result ?? "").trim();
    };
    let agentId = launched.agentId;
    let reply = await wait(launched.agentId, launched.runId);
    // A follow-up goes to the same session, so the agent keeps what it has read.
    const say = async (text: string) => {
      const next = await agent.followUp(agentId, text, phase);
      agentId = next.agentId;
      return wait(next.agentId, next.runId);
    };
    const queries: RanQuery[] = [];
    let nudged = false;
    for (let round = 0; ; round += 1) {
      let wanted = queryFrom(reply);
      // The agent answered from the code and only offered to run a count. The database is connected, so it is asked once to run it now.
      if (!wanted && !nudged && policy && runner && queries.length === 0 && offersAQuery(reply)) {
        nudged = true;
        reply = await say("You offered to run a query. Do not offer: run it now. Reply with ONLY the query block for the numbers that would help (for a field with a fixed set of values, the count of each value), then give the full answer with those numbers.");
        wanted = queryFrom(reply);
      }
      if (!wanted || round > 14) break;
      if (!policy || !runner) {
        reply = await say("The database is not connected, so no query can be run. Answer from the code and say so.");
        continue;
      }
      if (queries.length >= policy.maxQueries) {
        reply = await say(`You have used all ${policy.maxQueries} queries. Answer now with what you have, and say what is still unknown.`);
        break;
      }
      const ran: RanQuery = { summary: "", request: "request" in wanted ? wanted.request : null, ok: false };
      if ("broken" in wanted) ran.reason = wanted.broken;
      else {
        ran.summary = String((wanted.request as QueryRequest)?.summary ?? "").slice(0, 200);
        const check = checkQuery(policy, wanted.request);
        if (!check.ok) ran.reason = check.reason;
        else {
          this.update(id, { stage: ran.summary ? `Asking the database: ${ran.summary}` : "Asking the database" });
          const began = Date.now();
          try {
            const raw = await runner.run(check.plan, policy);
            const cleaned = cleanResult(policy, check.collection, raw);
            Object.assign(ran, { ok: true, result: cleaned.value, hidden: cleaned.hidden, cut: cleaned.cut, ms: Date.now() - began });
          } catch (error) {
            ran.reason = `The database did not answer: ${error instanceof Error ? error.message : String(error)}`;
          }
        }
      }
      queries.push(ran);
      this.update(id, { queries, stage: "Reading the result" });
      this.deps.log?.(`Data guide ${id}: query ${queries.length} ${ran.ok ? "ran" : `refused: ${ran.reason}`}`);
      reply = await say(
        ran.ok ? `Result of the query${ran.cut ? " (cut: it was long)" : ""}:\n\`\`\`json\n${JSON.stringify(ran.result)}\n\`\`\`\n${ran.hidden ? `${ran.hidden} personal values were removed.\n` : ""}Go on: ask for another query, or answer.` : `That query was not run: ${ran.reason} Fix it, or answer without it.`
      );
    }
    const answer = withoutQueries(reply);
    if (!answer) throw new Error("The agent gave no answer. Ask again.");
    this.update(id, { status: "done", stage: undefined, answer, queries });
  }
}
