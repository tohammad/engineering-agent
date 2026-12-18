import { notifier } from "../../platform/notify/notifier.js";
import { reviewDoneMessage } from "../../platform/notify/cards.js";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import { createScmProvider } from "../../connectors/scm/index.js";
import type { ScmProvider } from "../../connectors/scm/types.js";
import { Application, ScmSettings } from "../../types.js";
import { git } from "../../platform/workspace/git.js";
import { budgetDiff } from "./budget.js";
import { applyProfile, ReviewRequest } from "./profile.js";
import { buildPrReviewPrompt } from "./prompt.js";
import { parsePrReport, PrReport, PrReviewRecord, ratePullRequest, reportMarkdown } from "./report.js";
import { parsePullRequestReference, PullRequestTarget } from "./reference.js";
import { agentQueue } from "../../platform/work/queue.js";
import { withUsageContext } from "../../platform/usage/context.js";
import { agreementSummary, mergeOpinions, reviewerLabels } from "./second.js";
import { newReviewId, PrReviewStore } from "./store.js";

export interface PrReviewDeps {
  /** Enabled applications. The first one launches the agent for a repository no application owns. */
  applications: Application[];
  workspaceRoot: string;
  agent: AgentRunners;
  /** A different agent that reads the same pull request on its own, for a second opinion. Absent: no second opinion. */
  secondAgent?: AgentRunners;
  store: PrReviewStore;
  log: (message: string) => void;
  scmFor?: (settings: ScmSettings) => ScmProvider;
}

export interface PrReviewOptions {
  /** The text the reviewer typed, kept with the review. */
  input: string;
  /** Who asked for it (their signed-in identity), so they are the one told when it is done. */
  requestedBy?: string;
  account?: string;
  /** Post the report as a comment on the pull request. Off unless asked. */
  post?: boolean;
  /** What kind of change this is and how much each dimension matters. Without it the application's rules, then its default, decide. */
  review?: ReviewRequest;
}

/**
 * Starts a review and returns its id at once. The record is saved as it goes, so the console can follow it,
 * and `done` settles when it ends. It never rejects: a failure is in the record.
 */
export function startPrReview(deps: PrReviewDeps, target: PullRequestTarget, options: PrReviewOptions) {
  const scm = (deps.scmFor ?? createScmProvider)(target.settings);
  const record: PrReviewRecord = {
    id: newReviewId(),
    status: "running",
    stage: "Starting",
    createdAt: new Date().toISOString(),
    input: options.input,
    ...(options.requestedBy ? { requestedBy: options.requestedBy } : {}),
    target: {
      provider: target.provider,
      providerLabel: scm.label,
      namespace: target.settings.namespace,
      repository: target.repository,
      id: target.id,
      url: target.url,
      application: target.application?.id,
    },
    account: options.account ?? deps.agent.account?.id,
    engine: deps.agent.engine,
  };
  deps.store.save(record);
  const update = (stage: string) => {
    record.stage = stage;
    deps.log(`${record.target.repository} #${record.target.id}: ${stage}`);
    deps.store.save(record);
  };
  // What the agents use for this review is counted against it.
  // It waits for a free agent slot when several are going, and its stage says so.
  const job = { id: record.id, kind: "review" as const, title: `Review ${record.target.repository} #${record.target.id}`, ...(options.requestedBy ? { owner: options.requestedBy } : {}) };
  const done = agentQueue
    .run(job, () => withUsageContext({ runKey: `pr:${record.target.repository}#${record.target.id}` }, () => run(deps, scm, target, options, record, update)), (position) => update(`Waiting for a free agent slot (${position} ahead)`))
    .then(
    () => {
      record.status = "done";
      record.stage = "Done";
    },
    (error) => {
      record.status = "failed";
      record.stage = "Failed";
      record.error = error instanceof Error ? error.message : String(error);
    }
  ).then(() => {
    record.finishedAt = new Date().toISOString();
    deps.store.save(record);
    // Whoever asked for it is told when it is done, with what they need to decide what to do with the pull request.
    void notifier.send(reviewDoneMessage({ id: record.id, requestedBy: record.requestedBy, status: record.status === "done" ? "done" : "failed", repository: record.target.repository, pullRequestId: record.target.id, title: record.pr?.title, author: record.pr?.author, files: record.pr?.files, additions: record.pr?.additions, deletions: record.pr?.deletions, error: record.error, rating: record.rating ? { score: record.rating.score, label: record.rating.label, verdict: record.rating.verdict, bar: record.rating.bar, meetsBar: record.rating.meetsBar } : undefined, issues: record.report?.issues }), `review:${record.id}`);
    return record;
  });
  return { id: record.id, done };
}

async function run(deps: PrReviewDeps, scm: ScmProvider, target: PullRequestTarget, options: PrReviewOptions, record: PrReviewRecord, update: (stage: string) => void) {
  if (!scm.pullRequestDetails) throw new Error(`Reading ${scm.requestNoun}s is not supported for ${scm.label} yet.`);
  update(`Reading the ${scm.requestNoun} on ${scm.label}`);
  const details = await scm.pullRequestDetails(target.repository, target.id);
  if (!details.diff.trim() && details.files.length === 0) throw new Error(`${scm.label} returned no changes for this ${scm.requestNoun}.`);

  // Decided once the changed files are known, so an application's rule (every file under scripts/, say) can pick the profile.
  const profile = applyProfile(target.application?.policy?.reviews, options.review ?? {}, details.files.map((file) => file.path));
  record.profile = profile;
  update(`Reviewing as: ${profile.label}`);

  const budget = budgetDiff(details.diff);
  // What was reviewed, so a second opinion later can tell whether the pull request has changed since.
  record.diffHash = diffHash(details.diff);
  record.pr = {
    title: details.title,
    author: details.author,
    ...(details.authorMention ? { mention: details.authorMention } : {}),
    state: details.state,
    source: details.source,
    destination: details.destination,
    files: details.files.length,
    additions: details.files.reduce((sum, file) => sum + file.additions, 0),
    deletions: details.files.reduce((sum, file) => sum + file.deletions, 0),
    comments: details.comments.length,
    omitted: budget.omitted,
  };

  const checkout = localCheckout(deps.workspaceRoot, target.application, target.repository);
  // The destination branch gives the agent the code around the change. A failed fetch only means it may be a little behind.
  if (checkout) await git(checkout, ["fetch", "origin", details.destination]);
  const prompt = buildPrReviewPrompt({
    details,
    repository: target.repository,
    providerLabel: scm.label,
    provider: target.provider,
    diff: budget.text,
    omitted: budget.omitted,
    checkout,
    application: target.application,
    profile,
  });

  const launcher = target.application ?? deps.applications[0];
  if (!launcher) throw new Error("No application is enabled, so there is nothing to launch the reviewing agent with.");
  // In the checkout, the agent's own file and git tools see the repository. Without one it works from the diff alone.
  const agent = checkout && deps.agent.inWorkspace ? deps.agent.inWorkspace(checkout) : deps.agent;
  // A second reviewer gets the same prompt and does not see the first's answer, so the two opinions are independent.
  const secondAgent = deps.secondAgent;
  const secondRunner = secondAgent ? (checkout && secondAgent.inWorkspace ? secondAgent.inWorkspace(checkout) : secondAgent) : undefined;
  const labels = secondAgent ? reviewerLabels({ id: record.account ?? deps.agent.engine, engine: deps.agent.engine }, { id: secondAgent.account?.id ?? secondAgent.engine, engine: secondAgent.engine }) : undefined;
  update(labels ? `Reviewing the change (${labels.first} and ${labels.second})` : "Reviewing the change");
  const readReport = async (runner: AgentRunners) => {
    let found = parsePrReport(await ask(runner, launcher, prompt));
    if (!found) found = parsePrReport(await ask(runner, launcher, `${prompt}\n\nYour last reply had no readable json block. Reply again with the report in the json format above and nothing after it.`));
    return found;
  };
  const [firstResult, secondResult] = await Promise.allSettled([readReport(agent), secondRunner ? readReport(secondRunner) : Promise.resolve(null)]);
  if (firstResult.status === "rejected") throw firstResult.reason;
  const report = firstResult.value;
  if (!report) throw new Error("The reviewing agent did not return a readable report twice. Try again, or use a different account.");
  record.report = report;
  record.rating = ratePullRequest(report, profile);

  if (secondAgent && labels) {
    const base = { account: secondAgent.account?.id ?? secondAgent.engine, engine: secondAgent.engine, by: labels.second };
    if (secondResult.status === "rejected" || !secondResult.value) {
      const error = secondResult.status === "rejected" ? (secondResult.reason instanceof Error ? secondResult.reason.message : String(secondResult.reason)) : `${labels.second} did not return a readable report twice.`;
      record.second = { ...base, status: "failed", error };
      deps.log(`${record.target.repository} #${record.target.id}: the second opinion from ${labels.second} failed: ${error}`);
    } else {
      applySecondOpinion(record, secondResult.value, labels, base);
    }
  }

  if (options.post) {
    update(`Posting the report on the ${scm.requestNoun}`);
    try {
      if (!scm.commentOnPullRequest) throw new Error(`Commenting is not supported for ${scm.label} yet.`);
      await scm.commentOnPullRequest(target.url, reportMarkdown(record, { maxIssues: 25 }));
      record.posted = { ok: true, message: `Posted on ${target.url}` };
    } catch (error) {
      record.posted = { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
}

async function ask(agent: AgentRunners, app: Application, prompt: string) {
  const launched = await agent.launch(app, prompt, "pr_report");
  const snapshot = await agent.waitForRun(launched.agentId, launched.runId);
  if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
  return snapshot.result ?? "";
}

export function localCheckout(workspaceRoot: string, app: Application | undefined, repository: string) {
  const repo = app?.repositories.find((item) => item.name === repository);
  if (!repo) return undefined;
  const dir = path.join(workspaceRoot, repo.path);
  return fs.existsSync(path.join(dir, ".git")) ? dir : undefined;
}

/** A short fingerprint of a diff. Two reads of an unchanged pull request give the same one. */
export function diffHash(diff: string) {
  return crypto.createHash("sha256").update(diff).digest("hex").slice(0, 16);
}

/**
 * Puts a second reviewer's report beside the first's. The first reviewer's own rating is not changed. What both found is
 * listed together, the first's findings keeping their places and what only the second found added after them, so anything
 * already chosen or posted by position still means the same finding.
 */
export function applySecondOpinion(record: PrReviewRecord, secondReport: PrReport, labels: { first: string; second: string }, base: { account: string; engine: string; by: string }) {
  const first = record.report!;
  const rating = record.rating!;
  const secondRating = ratePullRequest(secondReport, record.profile);
  const merged = mergeOpinions(first, secondReport, labels);
  record.second = { ...base, status: "done", report: secondReport, rating: secondRating };
  record.opinion = { labels, summary: agreementSummary(merged.comparison, labels), comparison: merged.comparison };
  rating.secondOpinion = { by: labels.second, score: secondRating.score, label: secondRating.label, verdict: secondRating.verdict, stricter: merged.comparison.verdicts.stricter === secondRating.verdict && !merged.comparison.verdicts.same };
  record.report = { ...first, issues: merged.issues, questions: merged.questions };
}

export interface SecondOpinionDeps {
  applications: Application[];
  workspaceRoot: string;
  /** The agent that gives the second opinion. */
  secondAgent: AgentRunners;
  store: PrReviewStore;
  log: (message: string) => void;
  scmFor?: (settings: ScmSettings) => ScmProvider;
}

/**
 * Asks a different agent to read a pull request that has already been reviewed, when the person wants another view: it costs
 * tokens, so it only happens on request. It reads the same prompt, with the same profile, as the first review did, and it
 * refuses if the pull request has changed since, because it would be reading different code. It returns at once and never
 * rejects: the outcome is in `record.second`, and a failure leaves the first review exactly as it was.
 */
export function startSecondOpinion(deps: SecondOpinionDeps, record: PrReviewRecord) {
  if (record.status !== "done" || !record.report || !record.rating || !record.profile) throw Object.assign(new Error("Only a finished review can get a second opinion."), { status: 409 });
  if (record.second?.status === "running") throw Object.assign(new Error("A second opinion is already being made for this review."), { status: 409 });
  if (record.opinion) throw Object.assign(new Error("This review already has a second opinion."), { status: 409 });
  const secondAgent = deps.secondAgent;
  const labels = reviewerLabels({ id: record.account ?? record.engine ?? "first", engine: record.engine ?? "" }, { id: secondAgent.account?.id ?? secondAgent.engine, engine: secondAgent.engine });
  const base = { account: secondAgent.account?.id ?? secondAgent.engine, engine: secondAgent.engine, by: labels.second };
  record.second = { ...base, status: "running" };
  deps.store.save(record);
  const fail = (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    record.second = { ...base, status: "failed", error: message };
    deps.log(`${record.target.repository} #${record.target.id}: the second opinion from ${labels.second} failed: ${message}`);
  };
  const done = withUsageContext({ runKey: `pr:${record.target.repository}#${record.target.id}` }, async () => {
    try {
      const target = parsePullRequestReference(record.target.url, deps.applications, record.target.application);
      const scm = (deps.scmFor ?? createScmProvider)(target.settings);
      if (!scm.pullRequestDetails) throw new Error(`Reading ${scm.requestNoun}s is not supported for ${scm.label} yet.`);
      const details = await scm.pullRequestDetails(target.repository, target.id);
      if (record.diffHash && diffHash(details.diff) !== record.diffHash) throw new Error(`The ${scm.requestNoun} has changed since this review (new commits), so a second opinion would read different code from the first. Run a new review instead.`);
      const budget = budgetDiff(details.diff);
      const checkout = localCheckout(deps.workspaceRoot, target.application, target.repository);
      if (checkout) await git(checkout, ["fetch", "origin", details.destination]);
      const prompt = buildPrReviewPrompt({ details, repository: target.repository, providerLabel: scm.label, provider: target.provider, diff: budget.text, omitted: budget.omitted, checkout, application: target.application, profile: record.profile });
      const launcher = target.application ?? deps.applications[0];
      if (!launcher) throw new Error("No application is enabled, so there is nothing to launch the reviewing agent with.");
      const runner = checkout && secondAgent.inWorkspace ? secondAgent.inWorkspace(checkout) : secondAgent;
      let found = parsePrReport(await ask(runner, launcher, prompt));
      if (!found) found = parsePrReport(await ask(runner, launcher, `${prompt}\n\nYour last reply had no readable json block. Reply again with the report in the json format above and nothing after it.`));
      if (!found) throw new Error(`${labels.second} did not return a readable report twice.`);
      applySecondOpinion(record, found, labels, base);
    } catch (error) {
      fail(error);
    }
    deps.store.save(record);
    return record;
  });
  return { done };
}
