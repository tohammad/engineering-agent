import fs from "node:fs";
import { guideOf } from "../../platform/policy/tickets.js";
import { planFields, ratingFromScore } from "./field-plan.js";
import { baseOf } from "../../platform/workspace/bases.js";
import { repositoriesNamed } from "../../platform/workspace/worktrees.js";
import { targetBranchFromDescription, targetBranchFromField } from "../intake/target-branch.js";
import path from "node:path";

import { templateFile } from "../../platform/config/index.js";
import { groomingReportFile } from "../../platform/config/paths.js";
import { reviewAgent, Runtime } from "../../runtime.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";
import { Application, Story } from "../../types.js";

import { groomFieldValues, writeFields } from "./fields.js";
import { withUsageContext } from "../../platform/usage/context.js";
import { IssueKind, kindOf, templateName } from "./kinds.js";
import { assessReadiness, groomStory, groomComment, groomMarkdown, GroomingReport, ReadinessPolicy } from "./groom.js";
import { refineStory, Refinement } from "./refine.js";

/** The readiness rules: the installation's score and mode, and what the application says a good ticket is. */
export function readinessPolicy(runtime: Runtime, app?: Application): ReadinessPolicy {
  const { grooming } = runtime.config.intake;
  return { minScore: grooming.minScore, minCriteria: grooming.minCriteria, minDescriptionChars: 40, analysis: grooming.analysis, ...(app?.policy ? { rules: app.policy.tickets } : {}) };
}

/** The application's story format: its own templates/jira-story.md, or the product's. */
export function storyTemplate(runtime: Runtime, app: Application, kind: IssueKind = "story") {
  // A kind without a template of its own is written in the story format.
  for (const name of kind === "story" ? ["jira-story.md"] : [templateName(kind), "jira-story.md"]) {
    try {
      return fs.readFileSync(templateFile(runtime.config, app, name), "utf8");
    } catch {
      continue;
    }
  }
  return undefined;
}

/**
 * Grooms a story with the agent of an account and saves the report under outputs.grooming. Posting it on the story is
 * left to the caller, because the intake posts its own comment and a person asking for a report may not want one.
 */
export async function groomWithRuntime(runtime: Runtime, app: Application, story: Story, options: { account?: string; log?: (message: string) => void } = {}): Promise<GroomingReport> {
  const log = options.log ?? (() => {});
  const tracker = trackerForApplication(runtime.config.tracker, app, runtime.tracker);
  const kind = kindOf(story.issueType, runtime.config.intake.grooming.issueKinds);
  const report = await withUsageContext({ runKey: story.key, applicationId: app.id }, () => groomStory(
    {
      agent: reviewAgent(runtime, options.account),
      app,
      policy: readinessPolicy(runtime, app),
      template: storyTemplate(runtime, app, kind),
      kind,
      findSimilar: tracker.findSimilar ? (item) => tracker.findSimilar!(app.projects, item.summary, item.key) : undefined,
      log,
    },
    story
  ));
  // The rating needs no rewrite: how much of the format the story followed is the score it was just given. A rating a person set is left alone.
  const rating = ratingFromScore(runtime.config.intake.fillFields ? app.policy?.fields : undefined, story, report.score);
  await writeFields(tracker, story.key, { ...groomFieldValues(report, runtime.config.intake.fields), ...(rating ? { [rating.name]: rating.value } : {}) }, log);
  const file = groomingReportFile(runtime.config.paths, story.key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, groomMarkdown(report));
  return report;
}

/** Rewrites a story in the application's format with the agent of an account. Changes nothing on the tracker: the caller applies or shows it. */
export async function refineWithRuntime(runtime: Runtime, app: Application, story: Story, options: { account?: string; log?: (message: string) => void; settled?: Array<{ question: string; decision: string }> } = {}): Promise<Refinement> {
  const kind = kindOf(story.issueType, runtime.config.intake.grooming.issueKinds);
  // The team's field conventions, when this application has them and filling is on. What the tracker offers is read once, so a choice is made
  // from what exists and nothing is invented.
  const plan = runtime.config.intake.fillFields ? app.policy?.fields : undefined;
  const tracker = trackerForApplication(runtime.config.tracker, app, runtime.tracker);
  const offered = plan && tracker.fieldOptions
    ? {
        verticals: plan.names.vertical ? await tracker.fieldOptions(story.key, plan.names.vertical).catch(() => undefined) : undefined,
        fixVersions: plan.names.fixVersions && plan.fixVersions.length > 0 ? await tracker.fieldOptions(story.key, plan.names.fixVersions).catch(() => undefined) : undefined,
        components: plan.names.components && plan.components.length > 0 ? await tracker.fieldOptions(story.key, plan.names.components).catch(() => undefined) : undefined,
      }
    : undefined;
  const result = await withUsageContext({ runKey: story.key, applicationId: app.id }, () => refineStory(
    {
      agent: reviewAgent(runtime, options.account),
      app,
      policy: readinessPolicy(runtime, app),
      template: storyTemplate(runtime, app, kind),
      kind,
      guide: guideOf(app.policy?.tickets, kind),
      skipIfConforming: runtime.config.intake.refine.skipIfConforming,
      maxQuestions: runtime.config.intake.refine.maxQuestions,
      settled: options.settled,
      screens: runtime.config.intake.refine.screenshots ? app.policy?.screens?.screens : undefined,
      sizing: plan && Object.keys(plan.sizes).length > 0 ? Object.entries(plan.sizes).map(([size, rule]) => ({ size, about: rule.about ?? "" })) : undefined,
      verticals: plan && offered?.verticals?.length ? offered.verticals.map((name) => ({ name, about: plan.verticals[name] ?? "" })) : undefined,
      log: options.log ?? (() => {}),
    },
    story
  ));
  // What to put in the tracker's fields: only empty ones, from the conventions, each with its reason.
  if (plan && result.outcome === "rewritten") {
    const field = runtime.config.intake.targetBranchField;
    const target = (field ? targetBranchFromField(story.fields?.[field.toLowerCase()] ?? "").branch : undefined) ?? targetBranchFromDescription(story.description).branch;
    const branches = target ? [target] : repositoriesNamed(result.description, app.repositories).map((repo) => baseOf(app, repo));
    result.fieldPlan = planFields({ plan, story, said: { size: result.size, value: result.value, vertical: result.vertical, writtenScore: { passed: result.before.score.passed, total: result.before.score.total } }, branches, text: result.description, offered });
  }
  // The fields hold how the story stands at the end: the rewrite if it is to be applied, otherwise the story as it is.
  result.fieldValues = formatFieldValues(runtime, app, result.kind, result.outcome === "rewritten" ? result : story);
  return result;
}

/** The Jira readiness fields for a title and description, from the same checks grooming uses and without the agent. */
export function formatFieldValues(runtime: Runtime, app: Application, kind: IssueKind, text: { summary: string; description: string }) {
  const report = assessReadiness({ key: "", summary: text.summary, description: text.description }, undefined, [], { ...readinessPolicy(runtime, app), analysis: "off" }, undefined, kind);
  return groomFieldValues(report, runtime.config.intake.fields);
}

export { groomComment, groomMarkdown };
