import path from "node:path";

import { templateFile } from "../../platform/config/index.js";
import { RunContext } from "../core/deps.js";
import { claimsFromReport, criteriaOf, mergeClaims } from "../evidence/criteria.js";
import { buildPrompt } from "../core/prompt.js";
import { extractCompletion, pullRequestsFromRun } from "../core/report.js";
import { emitRunEvent } from "../../platform/run/events.js";
import { AgentRunSnapshot, NewScenario, Phase } from "../../types.js";

import { runAgent } from "./agent.js";
import { commentsEnabled, phaseComment } from "./comments.js";
import { mergePullRequestRefs } from "./pull-request.js";
import { subtaskFor } from "./subtasks.js";

export interface StageHooks {
  /** Runs on the agent's first reply and may ask the agent again, for a reply that is not complete enough. */
  refine?: (snapshot: AgentRunSnapshot) => Promise<AgentRunSnapshot>;
  /** Saves what the stage produced: documents, descriptions, pull requests. */
  save?: (snapshot: AgentRunSnapshot) => Promise<void> | void;
  /** The stage posts its own comment, so the reply is not posted as it is. */
  ownComment?: boolean;
}

/** A template path relative to the workspace, as the prompts name it. */
export function templateRelative(run: RunContext, name: string) {
  return path.relative(run.config.paths.workspaceRoot, templateFile(run.config, run.app, name));
}

/**
 * The flow every agent stage shares: build the prompt, run the agent, read its completion report, record the pull
 * requests it names, let the stage save its output, and comment on the story. The stage's own code is in its hooks.
 */
export async function runAgentStage(run: RunContext, phase: Phase, hooks: StageHooks = {}) {
  const { config, app, workflow, stories, state, scope, deps, log } = run;
  const prompt = buildPrompt(app, workflow, phase, {
    config,
    links: run.links,
    scm: run.scm,
    scope: { stories, context: run.context, ...scope },
  });
  let snapshot = await runAgent(run, phase, prompt);
  if (hooks.refine) snapshot = await hooks.refine(snapshot);
  state.activePhase = undefined;

  const report = extractCompletion(snapshot.result ?? "");
  emitReport(report);
  rememberClaims(run, report);
  if (report) await shareScenarios(run, report);
  state.pullRequests = mergePullRequestRefs(state.pullRequests, pullRequestsFromRun(snapshot, report));
  await hooks.save?.(snapshot);

  if (commentsEnabled(workflow) && !hooks.ownComment) {
    const body = phaseComment(config.product.name, phase, snapshot.result ?? "");
    for (const story of stories) {
      await deps.tracker.addComment(subtaskFor(state, story.key, phase) ?? story.key, body);
    }
  }
  log(`Finished ${phase}.`);
}

/** Keeps what the agent says it changed and which criteria its code and tests cover. These are claims; the evidence graph checks them. */
export function rememberClaims(run: RunContext, report: ReturnType<typeof extractCompletion>) {
  if (!report) return;
  const { state, stories } = run;
  const claims = claimsFromReport(report, criteriaOf(stories));
  if (claims.length > 0) state.coverage = mergeClaims(state.coverage, claims);
  const changes = Array.isArray(report.whatChanged) ? report.whatChanged.map((item) => String(item).trim()).filter(Boolean) : [];
  if (changes.length > 0) state.changes = [...new Set([...(state.changes ?? []), ...changes])];
  const risks = Array.isArray(report.remainingRisks) ? report.remainingRisks.map((item) => String(item).trim()).filter(Boolean) : [];
  if (risks.length > 0) state.agentRisks = [...new Set([...(state.agentRisks ?? []), ...risks])];
  if (report.implementationSummary && report.implementationSummary !== "") state.agentSummary = String(report.implementationSummary).slice(0, 800);
}

export function emitReport(report: ReturnType<typeof extractCompletion>) {
  if (!report) return;
  const list = (value: unknown) => (Array.isArray(value) ? value.map(String) : []);
  emitRunEvent({
    type: "report",
    summary: String(report.implementationSummary ?? ""),
    filesChanged: list(report.filesChanged),
    testsExecuted: list(report.testsExecuted),
    testsAdded: list(report.testsAdded),
    testResults: String(report.testResults ?? ""),
    risks: list(report.remainingRisks),
    integrationResults: Array.isArray(report.integrationResults)
      ? report.integrationResults.map((item) => ({
          suite: String(item.suite ?? ""),
          command: String(item.command ?? ""),
          passed: Number(item.passed) || 0,
          failed: Number(item.failed) || 0,
          status: String(item.status ?? ""),
        }))
      : [],
  });
}

/**
 * Test data scenarios the agent created because the catalogue had none that fit. They are kept on the run, and
 * returned so they can be shared. Ids are made safe, and a scenario the run already reported is not reported twice.
 */
export function rememberScenarios(run: RunContext, report: NonNullable<ReturnType<typeof extractCompletion>>): NewScenario[] {
  const found = Array.isArray(report.newScenarios) ? report.newScenarios : [];
  const known = new Set((run.state.newScenarios ?? []).map((item) => item.id));
  const fresh: NewScenario[] = [];
  const list = (value: unknown, limit: number) => (Array.isArray(value) ? value.map((entry) => String(entry).trim()).filter(Boolean).slice(0, limit) : []);
  for (const item of found) {
    const id = String(item?.id ?? "").trim().toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
    if (id.length < 2 || known.has(id)) continue;
    known.add(id);
    fresh.push({ id, title: String(item.title ?? id).trim().slice(0, 120), description: String(item.description ?? "").trim().slice(0, 600), tags: list(item.tags, 12).map((tag) => tag.toLowerCase()), contains: list(item.contains, 20), how: String(item.how ?? "").trim().slice(0, 600), files: list(item.files, 20), at: new Date().toISOString() });
  }
  if (fresh.length > 0) run.state.newScenarios = [...(run.state.newScenarios ?? []), ...fresh];
  return fresh;
}

/**
 * Puts what the agent created into the shared catalogue as proposed (one that is already there is left alone, so two
 * runs that need the same data do not overwrite each other), and tells QA on the ticket about the ones that are new.
 */
export async function shareScenarios(run: RunContext, report: NonNullable<ReturnType<typeof extractCompletion>>) {
  const fresh = rememberScenarios(run, report);
  if (fresh.length === 0) return;
  const created: NewScenario[] = [];
  for (const item of fresh) {
    try {
      const result = run.deps.scenarios
        ? await run.deps.scenarios.add({ applicationId: run.app.id, id: item.id, title: item.title, description: item.description, status: "proposed", tags: item.tags, contains: item.contains, how: item.how, files: item.files, createdBy: run.state.storyKey })
        : { created: true };
      if (result.created) created.push(item);
      else run.log(`Test data scenario ${item.id} is already in the catalogue, so the agent's version was not added as a new entry. Its code is still in this pull request: QA should check the two agree.`);
    } catch (error) {
      run.log(`Could not add test data scenario ${item.id} to the catalogue: ${error instanceof Error ? error.message : String(error)}`);
      created.push(item);
    }
  }
  run.log(`New test data scenario${created.length === 1 ? "" : "s"} for QA to review: ${created.map((item) => item.id).join(", ") || "none, all already in the catalogue"}.`);
  if (created.length > 0 && run.workflow.tracker_updates) {
    const lines = created.map((item) => `- ${item.id}: ${item.title}${item.how ? ` (${item.how})` : ""}`);
    for (const story of run.stories.filter((entry) => !entry.local)) {
      await run.deps.tracker.addComment(story.key, `${run.config.product.name} created test data for this story that is not in the catalogue yet. QA, please review the code in the pull request, then accept it in the console under Test data:\n${lines.join("\n")}`).catch(() => {});
    }
  }
}
