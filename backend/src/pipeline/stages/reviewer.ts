import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { reviewPullRequests, Reviewer } from "../delivery/review.js";

import { askOnce, finished } from "./agent.js";
import { changeBaseApp, inRunWorkspace } from "./workspace.js";
import { changedRepositories } from "./pull-request.js";

/** Reviewer: a fresh session, with editing off, checks the diff against the story and the application rules. */
export async function reviewStage(run: RunContext) {
  const { app, state, deps, log, delivery } = run;
  const level = delivery.review;
  if (level === "off") return;
  const repositories = changedRepositories(run);
  const reviewers: Reviewer[] = [
    { name: deps.agent.account?.id ?? deps.agent.engine, run: (prompt) => askOnce(run, deps.agent, "pr_review", prompt) },
  ];
  if (delivery.reviewAccount) {
    if (!deps.reviewerFor) throw new Error("A second reviewer needs the account setup of the server. Run this from the console or the CLI.");
    const second = inRunWorkspace(run, deps.reviewerFor(delivery.reviewAccount));
    reviewers.push({ name: second.account?.id ?? delivery.reviewAccount, run: (prompt) => askOnce(run, second, "pr_review", prompt) });
  }
  state.review = await reviewPullRequests({
    level,
    maxRounds: app.delivery.review.maxRounds,
    fixAfterLastRound: app.delivery.review.fixAfterLastRound,
    reviewers,
    prompt: {
      // The diff is taken against where the story started, so a stacked story is reviewed on its own change.
      app: changeBaseApp(run),
      stories: run.stories,
      branch: run.scope.branch,
      base: app.default_branch,
      repositories,
      workspaceRoot: run.config.paths.workspaceRoot,
      localWorkspace: run.scope.localWorkspace,
    },
    previous: state.review?.level === level ? state.review : undefined,
    fix: async (prompt) => {
      // The author's session fixes its own work. The orchestrator keeps the session id, not the stage, so the timeline stays on review.
      const launched = state.agentId ? await deps.agent.followUp(state.agentId, prompt, "development") : await deps.agent.launch(app, prompt, "development");
      state.agentId = launched.agentId;
      state.latestRunId = launched.runId;
      state.latestRunPhase = "development";
      saveState(run.config.paths.stateDir, state);
      finished(run, await deps.agent.waitForRun(launched.agentId, launched.runId));
    },
    comment: async (markdown) => {
      if (!run.scm.commentOnPullRequest) return;
      for (const pr of state.pullRequests.filter((item) => item.url)) await run.scm.commentOnPullRequest(pr.url!, markdown);
    },
    save: (review) => {
      state.review = review;
      saveState(run.config.paths.stateDir, state);
    },
    log,
  });
}
