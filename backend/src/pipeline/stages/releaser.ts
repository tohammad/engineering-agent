import fs from "node:fs";
import { baseOf } from "../../platform/workspace/bases.js";
import path from "node:path";

import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { BuildFailedError, deploy, resolveEnvironment } from "../delivery/deploy.js";
import { classifyBuildFailure, diagnosisFor, diagnosisMarkdown, logExcerpt, selfHealPrompt } from "../delivery/self-heal.js";
import { verifyDeployment } from "../delivery/verify.js";
import { assessRisk } from "../evidence/risk.js";
import { mergePullRequests } from "../delivery/merge.js";
import { checkRelease } from "../delivery/release.js";
import { createJenkins } from "../../connectors/jenkins/client.js";
import { Application, BuildDiagnosis, DeploymentRecord } from "../../types.js";
import { branchOnRemote } from "../../platform/workspace/git.js";

import { followUpAgent } from "./agent.js";
import { commentsEnabled } from "./comments.js";
import { changedRepositories, repositoryName } from "./pull-request.js";
import { cleanupWorkspace } from "./workspace.js";

/** Release controller, merge: merges every pull request once the review and the build checks allow it. */
export async function mergeStage(run: RunContext) {
  const { app, state, delivery } = run;
  if (run.workflow.delivery.review && !state.review?.passed) {
    throw new Error("The review has not passed, so nothing is merged.");
  }
  await mergePullRequests({
    scm: run.scm,
    pullRequests: state.pullRequests,
    strategy: delivery.mergeStrategy ?? app.delivery.merge.strategy,
    closeSourceBranch: app.delivery.merge.closeSourceBranch,
    waitForChecksMinutes: app.delivery.merge.waitForChecksMinutes,
    previous: state.merges ?? [],
    record: (merge) => {
      state.merges = [...(state.merges ?? []).filter((item) => item.url !== merge.url), merge];
      saveState(run.config.paths.stateDir, state);
    },
    log: run.log,
  });
  await cleanupWorkspace(run);
}

/** Release controller, deploy: checks the environment's policy, then calls Jenkins and waits for the build. */
export async function deployStage(run: RunContext, options: { rebuild?: boolean } = {}) {
  const { app, state, delivery, deps } = run;
  const environment = run.environment ?? resolveEnvironment(app, delivery.deployEnv ?? "");
  const jenkins = deps.jenkinsFor ? deps.jenkinsFor(app) : createJenkins(requireJenkins(app));
  // Each repository's pull request goes into its own base branch, and each must be one the environment allows.
  const bases = [...new Set((state.workspace?.repositories ?? app.repositories.map((repo) => repo.name)).map((name) => baseOf(app, name)))];
  for (const base of bases.length ? bases : [app.default_branch]) await checkRelease({ environment, base, review: state.review, pullRequests: state.pullRequests, scm: run.scm });
  const ref = delivery.deployRef === "base" ? app.default_branch : run.scope.branch;
  await assertBranchesPushed({ workspaceRoot: run.config.paths.workspaceRoot, app, repositories: state.pullRequests.map((pr) => repositoryName(pr.repository, app)), ref });
  const commit = state.merges?.find((merge) => merge.commit)?.commit;
  const context = { branch: ref, key: run.stories[0].key, environment: environment.id, commit };
  const record = (deployment: DeploymentRecord) => {
    const others = (state.deployments ?? []).filter((item) => !(item.environment === deployment.environment && item.job === deployment.job && item.build === deployment.build));
    state.deployments = [...others, deployment];
    saveState(run.config.paths.stateDir, state);
  };
  const deployOnce = () =>
    deploy({
      environment,
      context,
      changedRepositories: changedRepositories(run),
      jenkins,
      // A rebuild starts a new build even though the last one succeeded: the code changed after it.
      previous: options.rebuild ? [] : run.deployOnly ? (state.deployments ?? []).filter((item) => item.result === "RUNNING") : state.deployments ?? [],
      record,
      log: run.log,
    });

  // A failed build is diagnosed every time. When the environment allows it, the agent that wrote the code is asked to
  // fix a code problem and the build starts again; anything else stops here with the diagnosis.
  let results: DeploymentRecord[];
  for (;;) {
    try {
      results = await deployOnce();
      break;
    } catch (error) {
      if (!(error instanceof BuildFailedError)) throw error;
      if (!(await healBuild(run, environment.id, error))) throw error;
    }
  }

  const verification = await verifyDeployment({ environment, context, log: run.log, fetchImpl: deps.fetch, sleepMs: deps.fetch ? async () => {} : undefined });
  if (verification) {
    for (const item of results) record({ ...item, verification });
    if (!verification.passed) {
      const failed = verification.checks.filter((check) => !check.ok).map((check) => `${check.name} (${check.detail})`).join("; ");
      const advice = assessRisk({ files: [], deployments: state.deployments, environment: environment.id }).rollback;
      throw new Error(`${environment.label} built but failed its health check: ${failed}. ${advice} Fix it and resume to check again; the build is not repeated.`);
    }
  }
}

/** Diagnoses a failed build and, when the environment's policy allows it, has the agent fix it. True means the caller should build again. */
async function healBuild(run: RunContext, environmentId: string, failure: BuildFailedError) {
  const { app, state, log, workflow, stories, deps } = run;
  const policy = resolveEnvironment(app, environmentId).selfHeal;
  const classification = classifyBuildFailure(failure.log || failure.message);
  const spent = (state.buildFailures ?? []).filter((item) => item.environment === environmentId && item.action === "fix_sent").length;
  const action: BuildDiagnosis["action"] = !classification.codeFixable
    ? "diagnosed"
    : !policy?.enabled || !policy.categories.includes(classification.category)
      ? "not_permitted"
      : spent >= policy.maxAttempts
        ? "attempts_spent"
        : "fix_sent";
  const diagnosis = diagnosisFor(failure.record, classification, action);
  state.buildFailures = [...(state.buildFailures ?? []), diagnosis];
  saveState(run.config.paths.stateDir, state);
  log(`Build failure classified as ${classification.category}: ${classification.summary}`);
  if (commentsEnabled(workflow)) {
    for (const story of stories) await deps.tracker.addComment(story.key, diagnosisMarkdown(diagnosis)).catch((error) => log(`Could not post the diagnosis: ${error instanceof Error ? error.message : String(error)}`));
  }
  if (action !== "fix_sent" || !policy) return false;

  log(`Asking the agent to fix the build (attempt ${spent + 1} of ${policy.maxAttempts}). This pushes to ${run.scope.branch}.`);
  await followUpAgent(run, "development", selfHealPrompt({ branch: run.scope.branch, environment: environmentId, diagnosis, log: logExcerpt(failure.log), attempt: spent + 1, maxAttempts: policy.maxAttempts }));
  if (state.review) log("The fix is new code that the review did not see. Run the review again before merging if it matters.");
  return true;
}

function requireJenkins(app: Application) {
  const settings = app.delivery.deploy.jenkins;
  if (!settings) throw new Error(`Application ${app.id} has no delivery.deploy.jenkins settings.`);
  return settings;
}


/**
 * Jenkins builds a branch by name, so the branch must be on the remote. Checked before the build is started, for the
 * repositories this run changed, so a branch that was never pushed fails here with the reason and not in Jenkins.
 */
export async function assertBranchesPushed(check: { workspaceRoot: string; app: Pick<Application, "repositories">; repositories: string[]; ref: string }) {
  const missing: string[] = [];
  for (const name of [...new Set(check.repositories)]) {
    const repo = check.app.repositories.find((item) => item.name === name);
    const dir = repo ? path.join(check.workspaceRoot, repo.path) : "";
    if (!repo || !fs.existsSync(path.join(dir, ".git"))) continue;
    if ((await branchOnRemote(dir, check.ref)) === false) missing.push(name);
  }
  if (missing.length > 0) {
    throw new Error(
      `Branch ${check.ref} is not on the remote for ${missing.join(", ")}, so Jenkins could not check it out. It was never pushed. Run the pull request stage again (it pushes the branch), then deploy.`
    );
  }
}
