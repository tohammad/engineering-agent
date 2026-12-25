import fs from "node:fs";
import path from "node:path";

import { rootCauseFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { extractCompletion } from "../core/report.js";
import { investigateLogs } from "../../connectors/logs/index.js";
import { redactSecrets } from "../../platform/security/secrets.js";
import { securityFor } from "../../platform/security/settings.js";
import { environmentHasSources, logEnvironments } from "../../connectors/logs/settings.js";
import { AgentRunSnapshot, RootCause } from "../../types.js";

import { runAgentStage } from "./stage.js";
import { gatherAwsEvidence } from "./aws-evidence.js";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The reply without its closing completion-report json: that is the report to keep. */
export function reportBody(reply: string) {
  const blocks = [...reply.matchAll(/```json\s*[\s\S]*?```/g)];
  const last = blocks.at(-1);
  if (!last || last.index === undefined) return reply.trim();
  const after = reply.slice(last.index + last[0].length).trim();
  return after ? reply.trim() : reply.slice(0, last.index).trim();
}

const confidences = ["high", "medium", "low"] as const;

/** The root cause the agent reported, checked. Missing or odd fields fall back to what the report alone can say. */
export function readRootCause(reply: string, file: string, now = new Date()): RootCause {
  const completion = extractCompletion(reply) as (Record<string, unknown> & { rootCause?: Record<string, unknown> }) | null;
  const found = completion?.rootCause ?? {};
  const text = (value: unknown) => String(value ?? "").trim();
  const confidence = text(found.confidence).toLowerCase();
  return {
    file,
    summary: text(found.summary) || text(completion?.implementationSummary) || "The agent did not give a one-line root cause. Read the report.",
    confidence: (confidences as readonly string[]).includes(confidence) ? (confidence as RootCause["confidence"]) : "low",
    suspectFiles: Array.isArray(found.suspectFiles) ? found.suspectFiles.map(text).filter(Boolean).slice(0, 20) : [],
    proposedFix: text(found.proposedFix),
    at: now.toISOString(),
  };
}

/** The comment on the bug, in markdown: the root cause up front, then the full report. */
export function rootCauseComment(productName: string, key: string, cause: RootCause, report: string) {
  return [
    `## Root cause found: ${key}`,
    `**Confidence: ${cause.confidence}.** ${cause.summary}`,
    cause.proposedFix ? `**Proposed fix:** ${cause.proposedFix}` : "",
    cause.suspectFiles.length ? `**Look at:**\n${cause.suspectFiles.map((file) => `- \`${file}\``).join("\n")}` : "",
    `_Written by ${productName}. The full report follows, and is also attached to this bug as ROOT_CAUSE_${key}.md._`,
    "---",
    report,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * Recent error lines from the application's log provider, for the agent to weigh. Best effort: a missing key, an
 * environment with no query, or a failed search leaves the investigation without them and says why in the log.
 */
export async function recentLogEvidence(run: RunContext): Promise<string | undefined> {
  const { app, config, log } = run;
  const logs = app.logs;
  if (!logs) return undefined;
  const environment = logEnvironments.find((name) => environmentHasSources(logs.environments[name], logs.provider));
  if (!environment) return undefined;
  try {
    const result = await investigateLogs(config, app.id, { environment, view: "error", text: "", minutes: 1440, groups: [], services: [], codes: [] });
    if (result.events.length === 0) return undefined;
    // Log lines carry tokens and personal data. They are masked before the agent, and so the model provider, sees them.
    const extra = securityFor([app], app.id).extraPatterns;
    let masked = 0;
    const lines = result.events.slice(0, 30).map((hit) => {
      const clean = redactSecrets(hit.message.replace(/\s+/g, " ").slice(0, 300), extra);
      masked += clean.count;
      return `${hit.timestamp} ${hit.service || hit.group} ${clean.text}`;
    });
    if (masked > 0) log(`Masked ${masked} secret-like value${masked === 1 ? "" : "s"} in the log lines before the agent saw them.`);
    log(`Found ${result.events.length} error lines in ${result.provider} (${environment}, last 24 hours). ${lines.length} are given to the agent.`);
    return `${result.provider}, ${environment}, errors in the last 24 hours (${result.events.length} found, newest first):\n${lines.join("\n")}`;
  } catch (error) {
    log(`Log evidence skipped: ${message(error)}`);
    return undefined;
  }
}

/**
 * Bug investigator: reads the bug, the code, the history, and recent logs, and writes the root cause report. Changes no
 * code. What it finds is kept in the run so a fix reads it, and posted on the bug.
 */
export async function investigateBugStage(run: RunContext) {
  const { config, stories, scope, state, deps, workflow, log } = run;
  const key = stories.length === 1 ? stories[0].key : scope.branch;
  const file = rootCauseFile(config.paths, key);
  scope.logEvidence = await recentLogEvidence(run);
  await gatherAwsEvidence(run);

  let snapshot: AgentRunSnapshot | undefined;
  await runAgentStage(run, "bug_investigation", {
    ownComment: true,
    save: (done) => {
      snapshot = done;
    },
  });
  const reply = snapshot?.result ?? "";
  const raw = reportBody(reply);
  if (!raw) throw new Error("The agent returned no root cause report. Run the investigation again.");
  // The report is kept on disk and posted on the ticket, where more people can read it than saw the agent session.
  const cleaned = redactSecrets(raw, securityFor([run.app], run.app.id).extraPatterns);
  const report = cleaned.text;
  if (cleaned.count > 0) log(`Masked ${cleaned.count} secret-like value${cleaned.count === 1 ? "" : "s"} in the root cause report before it was saved and posted.`);

  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${report}\n`);
  const cause = readRootCause(reply, file);
  state.rootCause = cause;
  scope.rootCause = { file, summary: cause.summary, confidence: cause.confidence };
  saveState(config.paths.stateDir, state);
  log(`Root cause (${cause.confidence} confidence): ${cause.summary}`);
  log(`Root cause report: ${path.relative(config.paths.workspaceRoot, file)}`);

  // The report is what this run is for, so it is posted whether or not the installation posts stage comments.
  if (workflow.tracker_updates) {
    for (const story of stories.filter((item) => !item.local)) {
      const comment = rootCauseComment(config.product.name, story.key, cause, report);
      try {
        if (deps.tracker.addRichComment) await deps.tracker.addRichComment(story.key, comment);
        else await deps.tracker.addComment(story.key, comment);
        log(`Root cause report posted on ${story.key}.`);
      } catch (error) {
        log(`Could not post the root cause on ${story.key}: ${message(error)}`);
      }
      if (deps.tracker.addAttachment) {
        await deps.tracker.addAttachment(story.key, path.basename(file), Buffer.from(`${report}\n`)).then(
          () => log(`Root cause report attached to ${story.key}.`),
          (error) => log(`Could not attach the report to ${story.key}: ${message(error)}`)
        );
      }
    }
  }
}
