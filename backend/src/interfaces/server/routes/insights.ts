import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { loadState } from "../../../pipeline/core/state.js";
import { applicationByProject, issueKeyRegExp } from "../../../platform/config/index.js";
import { trackerForApplication } from "../../../connectors/trackers/index.js";
import { groomWithRuntime, storyTemplate } from "../../../pipeline/grooming/service.js";
import { latestTestRuns, listTestRuns, loadTestRun } from "../../../pipeline/testing/store.js";
import { groomMarkdown, storyGuide } from "../../../pipeline/grooming/groom.js";
import type { IssueKind } from "../../../pipeline/grooming/kinds.js";
import { listStoryDocuments, readStoryDocument } from "../../../features/documents/index.js";
import type { ServerContext } from "./context.js";

/** What a run proved or found: root cause, evidence, saved test results, the story guide, and grooming. */
export async function insightRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const { config, runtime, send, readBody, failureStatus } = ctx;
  // The root cause report of a bug a run investigated: the summary, and the full report from its file.
  if (request.method === "GET" && url.pathname === "/api/root-cause") {
    const key = url.searchParams.get("key") ?? "";
    const state = key ? loadState(config.paths.stateDir, key) : null;
    const cause = state?.rootCause;
    const folder = path.resolve(config.paths.outputs.rootCause) + path.sep;
    if (!cause || !path.resolve(cause.file).startsWith(folder) || !fs.existsSync(cause.file)) {
      send(response, 404, { error: `No root cause report for ${key || "that bug"} yet.` });
      return true;
    }
    send(response, 200, { key, ...cause, markdown: fs.readFileSync(cause.file, "utf8") });
    return true;
  }
  // The markdown documents the agent wrote for a story (grooming, impact analysis, root cause, sub-tasks, test plan, PR text, release), to read in the console.
  if (request.method === "GET" && url.pathname === "/api/documents") {
    const key = (url.searchParams.get("key") ?? "").trim();
    if (!issueKeyRegExp(config).test(key)) {
      send(response, 400, { error: "Give a story key." });
      return true;
    }
    const id = url.searchParams.get("id");
    if (id) {
      const document = readStoryDocument(config.paths, key, id);
      if (!document) send(response, 404, { error: "No such document." });
      else send(response, 200, document);
      return true;
    }
    send(response, 200, { key, documents: listStoryDocuments(config.paths, key).map(({ absolute, ...document }) => document) });
    return true;
  }
  // What the run has proven about each acceptance criterion. Read from the saved run; nothing is computed by an agent.
  if (request.method === "GET" && url.pathname === "/api/evidence") {
    const key = url.searchParams.get("key") ?? "";
    const state = key ? loadState(config.paths.stateDir, key) : null;
    if (!state) {
      send(response, 404, { error: `No saved run for ${key || "that story"}.` });
      return true;
    }
    send(response, 200, { key, evidence: state.evidence ?? null, buildFailures: state.buildFailures ?? [], deployments: state.deployments ?? [] });
    return true;
  }
  // Saved test results per story, with the audit fields. A list for one story, one full record, or the latest of every story.
  if (request.method === "GET" && url.pathname === "/api/test-results") {
    const key = (url.searchParams.get("key") ?? "").trim();
    const compact = ({ suites, cases, ...rest }: ReturnType<typeof listTestRuns>[number]) => ({ ...rest, suites: suites.map(({ tests, failures, ...suite }) => ({ ...suite, tests: tests.length, failures: failures.length })), cases: cases.length });
    if (key) send(response, 200, { key, runs: listTestRuns(config.paths.stateDir, key).map(compact) });
    else send(response, 200, { stories: latestTestRuns(config.paths.stateDir).map((row) => ({ key: row.key, runs: row.runs, latest: compact(row.latest) })) });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/test-results/item") {
    const record = loadTestRun(config.paths.stateDir, url.searchParams.get("key") ?? "", url.searchParams.get("id") ?? "");
    if (!record) {
      send(response, 404, { error: "No such test run" });
      return true;
    }
    send(response, 200, record);
    return true;
  }
  // How to write a story, for authors: the application's story format and the rules the grooming check applies.
  if (request.method === "GET" && url.pathname === "/api/story-guide") {
    const app = config.applications.find((item) => item.id === url.searchParams.get("app")) ?? config.applications.find((item) => item.enabled);
    if (!app) throw new Error("No application is enabled.");
    const type = url.searchParams.get("type");
    const kind: IssueKind = type === "bug" || type === "task" ? type : "story";
    const template = storyTemplate(runtime, app, kind);
    send(response, 200, { application: app.id, kind, template: template ?? "", guide: storyGuide(template, kind, app.policy?.tickets.kinds[kind]?.guide) });
    return true;
  }
  // Grooming a story reads it and the code and writes a report. It posts nothing on the story.
  if (request.method === "POST" && url.pathname === "/api/groom") {
    try {
      const { key } = (await readBody(request)) as { key?: string };
      const issueKey = String(key ?? "").trim();
      if (!issueKeyRegExp(config).test(issueKey)) throw Object.assign(new Error(`"${issueKey}" is not a story key.`), { status: 400 });
      const app = applicationByProject(config.applications.filter((item) => item.enabled), issueKey);
      if (!app) throw Object.assign(new Error(`No enabled application owns ${issueKey}.`), { status: 404 });
      const story = await trackerForApplication(config.tracker, app, runtime.tracker).getStory(issueKey);
      const report = await groomWithRuntime(runtime, app, story, { log: (line) => console.log(line) });
      send(response, 200, { ...report, markdown: groomMarkdown(report) });
    } catch (error) {
      send(response, failureStatus(error), { error: error instanceof Error ? error.message : "Bad request" });
    }
    return true;
  }
  return false;
}
