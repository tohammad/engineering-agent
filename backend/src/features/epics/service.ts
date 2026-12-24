import fs from "node:fs";
import { agentQueue } from "../../platform/work/queue.js";
import path from "node:path";

import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import { readinessPolicy, storyTemplate } from "../../pipeline/grooming/service.js";
import { saveExtractedText, extractText } from "../../pipeline/core/documents.js";
import { defaultEpics } from "../../platform/policy/epics.js";
import { reviewAgent, Runtime } from "../../runtime.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";
import type { Application } from "../../types.js";

import { withUsageContext } from "../../platform/usage/context.js";
import { draftsDir, EpicDraft, newDraft } from "./drafts.js";
import type { DraftStore } from "./store.js";
import { epicPrompt, inBuildOrder, parseEpicPlan, withReadiness } from "./plan.js";

export interface PlanRequest {
  application: Application;
  /** A file on this machine. The server only passes files it saved itself, never a path from a request. */
  file?: string;
  /** Or the text itself, such as a pasted requirement. */
  text?: string;
  name: string;
  guidance?: string;
  /** An existing epic the stories are for. Its current stories are shown to the agent so it does not repeat them. */
  epicKey?: string;
  account?: string;
  /** Who asked for it. Saved with the draft. */
  createdBy?: string;
  log?: (message: string) => void;
}

const plainText = /\.(md|markdown|txt|text|csv|json|ya?ml)$/i;

/**
 * Where the agent reads the document: the converted text of a page, deck or spreadsheet, or the file itself when it is
 * already text. A file that is neither (a picture, say) is refused, so a plan is never made from nothing.
 */
export function documentForAgent(file: string, workDir: string): { path: string; chars: number } {
  const converted = saveExtractedText(file, workDir);
  if (converted) return converted;
  if (plainText.test(file) || (extractText(file) ?? "").length > 0) return { path: file, chars: fs.statSync(file).size };
  throw new Error(`${path.basename(file)} cannot be read as text. Use a page (.html), a document (.docx, .pdf), a deck, a spreadsheet, or a text or markdown file.`);
}

/**
 * Starts a plan and returns the draft at once (status planning). `done` settles when the draft is ready or failed, for a
 * caller that wants to wait, such as the command line. The server does not wait: the page polls the draft.
 */
export async function startPlan(runtime: Runtime, store: DraftStore, request: PlanRequest): Promise<{ draft: EpicDraft; done: Promise<EpicDraft> }> {
  const { application: app } = request;
  const projectKey = app.projects[0];
  if (!projectKey) throw new Error(`${app.name} has no Jira project to put stories in.`);
  if (!request.file && !request.text?.trim()) throw new Error("Give a document or some text to plan from.");
  const draft = await store.save(newDraft({ applicationId: app.id, projectKey, source: { name: request.name }, guidance: request.guidance?.trim() ?? "", ...(request.epicKey ? { epicKey: request.epicKey } : {}), ...(request.createdBy ? { createdBy: request.createdBy } : {}) }));
  // While the agent works, a heartbeat says so, so another server does not take the plan for abandoned.
  const beat = setInterval(() => void store.heartbeat(draft.id).catch(() => undefined), 30_000);
  const done = agentQueue
    .run({ id: `epic:${draft.id}`, kind: "epic", title: `Plan stories: ${request.name}`, ...(request.createdBy ? { owner: request.createdBy } : {}) }, () => withUsageContext({ runKey: `epic:${draft.id}`, applicationId: app.id }, () => plan(runtime, store, draft, request)))
    .catch(async (error) => {
      const failed = await store.save({ ...draft, status: "failed", error: error instanceof Error ? error.message : String(error) });
      request.log?.(`Planning stopped: ${failed.error}`);
      return failed;
    })
    .finally(() => clearInterval(beat));
  return { draft, done };
}

async function plan(runtime: Runtime, store: DraftStore, draft: EpicDraft, request: PlanRequest): Promise<EpicDraft> {
  const { application: app } = request;
  const log = request.log ?? (() => {});
  const stateDir = runtime.config.paths.stateDir;
  const policy = app.policy?.epics ?? defaultEpics;
  const workDir = path.join(draftsDir(stateDir), `${draft.id}.files`);
  fs.mkdirSync(workDir, { recursive: true });

  let source = request.file;
  if (!source) {
    source = path.join(workDir, "requirement.md");
    fs.writeFileSync(source, request.text ?? "");
  }
  const document = documentForAgent(source, workDir);
  log(`Planning stories from ${request.name} (${document.chars} characters).`);

  const tracker = trackerForApplication(runtime.config.tracker, app, runtime.tracker);
  let existing: string[] = [];
  let epicSummary: string | undefined;
  if (request.epicKey && tracker.listChildren) {
    const children = await tracker.listChildren(request.epicKey).catch(() => []);
    existing = children.filter((child) => child.parentKey === request.epicKey).map((child) => `${child.key}: ${child.summary}`);
    epicSummary = (await tracker.getStory(request.epicKey).catch(() => undefined))?.summary;
  }

  const prompt = epicPrompt({
    applicationName: app.name,
    productName: runtime.config.product.name,
    template: storyTemplate(runtime, app),
    documentPath: document.path,
    documentName: request.name,
    maxStories: policy.maxStories,
    guidance: request.guidance,
    existing,
    epicSummary,
  });

  // The agent works in the workspace and may also read the folder the document and its unpacked files are in.
  const base = reviewAgent(runtime, request.account);
  const agent = base.inWorkspace ? base.inWorkspace(runtime.config.paths.workspaceRoot, [workDir, path.dirname(source)]) : base;
  const ask = async (text: string) => {
    const launched = await agent.launch(app, text, "story_writing");
    const snapshot = await agent.waitForRun(launched.agentId, launched.runId);
    if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
    return snapshot.result ?? "";
  };
  const options = { maxStories: policy.maxStories, source: { name: request.name }, targetBranch: policy.targetBranch };
  const first = await ask(prompt);
  let result = parseEpicPlan(first, options);
  let second = "";
  if (!result) {
    second = await ask(`${prompt}\n\nYour last reply had no readable json block. Reply again with the summary and the json block in the format above.`);
    result = parseEpicPlan(second, options);
  }
  if (!result) {
    // What the agent said instead is the only way to tell a document that is too thin from a reply that broke the format.
    const said = (second || first).replace(/\s+/g, " ").trim();
    try {
      fs.writeFileSync(path.join(workDir, `${draft.id}-replies.txt`), `FIRST REPLY\n${first}\n\nSECOND REPLY\n${second}\n`);
    } catch {
      // Only a diagnostic.
    }
    throw new Error(`The agent did not return a readable plan twice. It said: "${said.slice(0, 400) || "(nothing)"}${said.length > 400 ? "…" : ""}"`);
  }

  const checked = withReadiness(result, readinessPolicy(runtime, app));
  checked.stories = inBuildOrder(checked.stories);
  const ready = await store.save({ ...draft, status: "ready", plan: checked });
  log(`Plan ready: ${checked.stories.length} stor${checked.stories.length === 1 ? "y" : "ies"}.`);
  return ready;
}
