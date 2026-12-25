import fs from "node:fs";
import path from "node:path";

import { templateFile } from "../../platform/config/index.js";
import { impactAnalysisFile, subtaskFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { analysisSections, detailRewritePrompt, documentWriteTarget, impactDocumentsAreDetailed } from "../core/document-quality.js";
import { splitWorkspaceDocuments, subtasksByStory } from "../core/report.js";
import { emitRunEvent } from "../../platform/run/events.js";
import { publishDetailedSubtasks } from "../core/subtask-docs.js";
import { AgentRunSnapshot } from "../../types.js";

import { followUpAgent } from "./agent.js";
import { runAgentStage, templateRelative } from "./stage.js";
import { ensureSubtasks } from "./subtasks.js";
import { gatherAwsEvidence } from "./aws-evidence.js";

/** Planner: reads the story and the code, then writes the impact analysis and one subtask per repository change. Changes no code. */
export async function planStage(run: RunContext) {
  const { app, workflow, stories } = run;
  const keys = stories.map((story) => story.key).join(", ");
  await ensureSubtasks(
    run,
    "impact",
    workflow.create_impact_analysis_subtask,
    `Analyze ${keys} against ${app.name}. Follow ${templateRelative(run, "impact-analysis.md")}. Cover scope, current behavior, impacted repositories, solution, risks, and acceptance criteria.`
  );
  if (!workflow.impact_analysis) return;
  await gatherAwsEvidence(run);
  await runAgentStage(run, "impact_analysis", {
    refine: (snapshot) => insistOnDetail(run, snapshot),
    save: (snapshot) => saveAnalysis(run, snapshot),
  });
}

/** A thin analysis is sent back once for a full rewrite against the template. */
async function insistOnDetail(run: RunContext, snapshot: AgentRunSnapshot) {
  const { config, app, workflow, stories, log } = run;
  const sections = analysisSections(fs.readFileSync(templateFile(config, app, "impact-analysis.md"), "utf8"));
  if (impactDocumentsAreDetailed(snapshot.result ?? "", sections)) return snapshot;
  log("Impact analysis was not detailed enough. Asking for the full template and per-repository subtasks.");
  const again = await followUpAgent(run, "impact_analysis", detailRewritePrompt(stories.map((story) => story.key), sections, workflow.tracker.subtask_titles));
  if (!impactDocumentsAreDetailed(again.result ?? "", sections)) {
    log("Impact analysis is still missing sections, file names, or subtask acceptance criteria.");
  }
  return again;
}

/** Writes the analysis and the subtask documents, and creates the tracker subtasks from them. */
async function saveAnalysis(run: RunContext, snapshot: AgentRunSnapshot) {
  const { config, workflow, stories, scope, deps, log } = run;
  const { tracker } = deps;
  const { paths } = config;
  const fileKey = stories.length === 1 ? stories[0].key : scope.branch;
  const documents = splitWorkspaceDocuments(snapshot.result ?? "");
  log(`Impact analysis: ${writeImpactAnalysis(run, fileKey, documents.analysis)}`);
  for (const file of writeSubtaskDocuments(run, documents.subtasks)) {
    log(`${tracker.label} subtasks: ${file}`);
  }
  if (!documents.subtasks) {
    log(`${tracker.label} subtasks were not in the impact analysis reply. Expected ${stories.map((story) => subtaskFile(paths, story.key)).join(", ")}.`);
  } else if (workflow.tracker_updates && workflow.tracker.create_subtasks && tracker.updateDescription) {
    const workItems = await publishDetailedSubtasks({
      stories,
      analysis: documents.analysis,
      subtasksMarkdown: documents.subtasks,
      workflow,
      updateDescription: tracker.updateDescription,
      createSubtask: async (parent, summary, ...rest) => {
        const created = await tracker.createSubtask(parent, summary, ...rest);
        emitRunEvent({ type: "subtask", key: created.key, title: summary });
        return created;
      },
      log,
    });
    run.state.workItemSubtasks = { ...run.state.workItemSubtasks, ...workItems };
  }
}

function writeImpactAnalysis(run: RunContext, key: string, analysis: string) {
  const canonical = impactAnalysisFile(run.config.paths, key);
  const sibling = canonical.replace(/\.md$/, ".agent.md");
  const existing = fs.existsSync(canonical) ? fs.readFileSync(canonical, "utf8") : null;
  const target = documentWriteTarget(existing, analysis, canonical, sibling);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, analysis ? `${analysis}\n` : "");
  return target;
}

function writeSubtaskDocuments(run: RunContext, markdown: string) {
  const sections = subtasksByStory(markdown, run.stories.map((story) => story.key));
  const written: string[] = [];
  for (const story of run.stories) {
    const body = sections.get(story.key);
    if (!body) continue;
    const canonical = subtaskFile(run.config.paths, story.key);
    const sibling = subtaskFile(run.config.paths, story.key, ".agent");
    const existing = fs.existsSync(canonical) ? fs.readFileSync(canonical, "utf8") : null;
    const file = documentWriteTarget(existing, body, canonical, sibling);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${body}\n`);
    written.push(file);
  }
  return written;
}
