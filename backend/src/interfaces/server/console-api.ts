import { accountBilling, credentialLabel, resolveAccount } from "../../platform/config/accounts.js";
import { isStepName, resolveWorkflow, scmProviders, stepsOf } from "../../platform/config/index.js";
import { applicationToolChoices, toolPreview } from "../../platform/config/tools.js";
import { logsCatalog } from "../../connectors/logs/index.js";
import { buildCosts } from "./costs.js";
import { buildSecurity } from "./security.js";
import { parseArgs } from "../cli/args.js";
import { accountFromArgs } from "../../platform/config/run-account.js";
import { deliveryArgs } from "../../pipeline/delivery/options.js";
import { jenkinsCredentials } from "../../connectors/jenkins/client.js";
import { planPhases } from "../../platform/run/phases.js";
import { attachmentPath, maxAttachmentBytes, maxAttachments, maxNotesLength, maxTaggedFiles } from "../../pipeline/core/run-context.js";
import { validBranch } from "../../pipeline/intake/target-branch.js";
import { listStates } from "../../pipeline/core/state.js";
import type { Runtime } from "../../runtime.js";
import { scmFor } from "../../connectors/scm/index.js";
import { browseUrl } from "../../connectors/trackers/index.js";
import { CliOptions, Phase, RunProfile, RunState } from "../../types.js";

import { phaseLabels } from "../../platform/run/phases.js";
export { phaseLabels };

const modeLabels: Record<string, string> = {
  full: "Full",
  analysis: "Analysis only",
  "code-only": "Code only",
  integration: "Integration tests only",
  "manual-subtasks": "Manual subtasks",
  deploy: "Deploy only",
  story: "Story only",
  "investigate-bug": "Investigate bug",
  "resolve-bug": "Resolve bug",
  "pr-only": "Pull request only",
};

export function consoleCatalog(runtime: Runtime) {
  const { config, tracker } = runtime;
  const workflow = resolveWorkflow(config.workflowConfig, "full");
  const labels = phaseLabels(tracker.label);
  const titles = workflow.tracker.subtask_titles;
  const enabled = config.applications.filter((app) => app.enabled);
  const modeSummaries: Record<string, string> = {
    story: `Writes a ${tracker.label} story from the requirement and stops. Publish is optional. A story that stays local can still be implemented.`,
    full: `${titles.impact}, ${titles.development.toLowerCase()}, ${titles.testing.toLowerCase()}, ${titles.integration.toLowerCase()}, and a pull request. The pull request waits until you approve.`,
    analysis: `Writes the impact analysis and the ${titles.impact} subtask. Does not change product code.`,
    "code-only": `Implements the story and runs unit tests. Does not create ${tracker.label} subtasks or open a pull request.`,
    integration: `Adds end-to-end and integration tests for the story, runs every suite (Playwright included), and has the agent fix failures. Use it on a branch that already has the story's code.`,
    deploy: `Deploys a branch that is already pushed to the environment you choose in Review, merge, and deploy. Changes no code.`,
    "investigate-bug": `Reads the bug, the code, and the logs, and writes a root cause report: what is wrong, why, where in the code, how to reproduce it, and how to fix it. Changes no code.`,
    "resolve-bug": `Finds the root cause (with the report), then fixes it with a regression test, runs the related tests, and opens a pull request that carries the report.`,
    "pr-only": `Writes the code and its unit tests and opens the pull request. No analysis, sub-tasks or comments: nothing is written to ${tracker.label}. You review, merge and deploy.`,
    "manual-subtasks": `Runs the full workflow and writes subtask files locally. Does not create the subtasks in ${tracker.label}.`,
  };
  const modeIds = ["full", ...Object.keys(config.workflowConfig.commands ?? {}), "deploy"].filter((id, index, all) => all.indexOf(id) === index);
  let active = config.defaultAccountId;
  try {
    active = resolveAccount(config).id;
  } catch {
    // An unknown saved account falls back to the configured default.
  }

  return {
    product: { name: config.product.name },
    tracker: {
      label: tracker.label,
      keyPattern: config.tracker.keyPattern,
      keyExample: runtime.keys.keyExample ?? "PROJ-123",
      browseUrlTemplate: browseUrl(config.tracker, "{key}"),
      addComments: workflow.tracker.add_comments,
      updateStatus: workflow.tracker.update_status,
      createSubtasks: workflow.tracker.create_subtasks,
      issueTypes: workflow.tracker.subtask_issue_types,
      subtaskTitles: titles,
    },
    applications: enabled.map((app) => {
      // Every page lists the applications, before anyone has saved a key, so this only describes them.
      const scm = scmFor(app, undefined, { keyless: true });
      const accountId = accountFromArgs(app.intake?.args);
      return {
        id: app.id,
        name: app.name,
        projects: app.projects,
        provider: app.scm.provider,
        providerLabel: scmProviders[app.scm.provider],
        location: scm.location,
        requestNoun: scm.requestNoun,
        ...(app.home ? { home: app.home } : {}),
        opensPullRequests: scm.canOpenPullRequests(),
        credentialHint: scm.credentialHint,
        execution: app.execution,
        defaultBranch: app.default_branch,
        ...(accountId ? { accountId } : {}),
        browseUrlTemplate: browseUrl({ ...config.tracker, baseUrl: app.tracker?.baseUrl || config.tracker.baseUrl }, "{key}"),
        timesheet: Boolean(app.timesheet?.enabled),
        deploy: Boolean(app.commands?.commands.some((command) => command.menu === "deploy" && (command.services?.length ?? 0) > 0)),
        repositories: app.repositories.map((repo) => repo.name),
        integration: {
          suites: app.integration.suites.map((suite) => ({ name: suite.name, type: suite.type, repository: suite.repository ?? "" })),
          services: app.integration.services.map((service) => service.name),
          maxFixAttempts: app.integration.maxFixAttempts,
        },
        toolChoices: applicationToolChoices(app, config),
        delivery: {
          canMerge: Boolean(scm.pullRequestStatus && scm.mergePullRequest),
          reviewLevel: app.delivery.review.defaultLevel,
          secondOpinionAccount: app.delivery.review.secondOpinionAccount ?? "",
          mergeStrategy: app.delivery.merge.strategy,
          jenkinsReady: app.delivery.deploy.jenkins ? jenkinsCredentials(app.delivery.deploy.jenkins) !== null : false,
          environments: app.delivery.deploy.environments.map((environment) => ({
            id: environment.id,
            label: environment.label,
            requireApproval: environment.requireApproval,
            jobs: environment.jobs.map((job) => ({ job: job.job, repository: job.repository ?? "" })),
          })),
        },
      };
    }),
    // credential is "API key", "Claude subscription", or "" when backend/.env has neither.
    accounts: config.accounts.map((account) => ({ id: account.id, email: account.email, engine: account.engine, credential: credentialLabel(account), billing: accountBilling(account) })),
    defaultAccountId: active,
    phaseLabels: labels,
    context: { maxAttachmentBytes, maxAttachments, maxTaggedFiles, maxNotesLength },
    authRequired: Boolean(config.server.token) || config.server.sso.enabled,
    // What voice the console offers: dictation (the browser's speech service) and reading aloud.
    voice: config.ui?.voice ?? { enabled: true, dictation: true, readAloud: true },
    // The installation's own brand colour, if it set one. The console works out the shades.
    ...(config.ui && "theme" in config.ui && config.ui.theme ? { theme: config.ui.theme } : {}),
    tools: toolPreview(),
    logs: logsCatalog(config),
    costs: buildCosts(config),
    security: buildSecurity(config),
    gates: workflow.gates,
    modes: modeIds.map((id) => {
      const workflow = id === "deploy" ? undefined : resolveWorkflow(config.workflowConfig, id);
      return {
        id,
        label: modeLabels[id] ?? id,
        summary: modeSummaries[id] ?? `Runs the ${id} workflow from config/workflow.yaml.`,
        phases: (workflow ? planPhases(workflow) : (["deploy"] as Phase[])).map((phase) => ({ id: phase, label: labels[phase] })),
        // Which steps and sub-tasks this mode has on, so a person can tick or untick them for one run.
        steps: workflow ? stepsOf(workflow) : {},
      };
    }),
    reviewLevels: [
      { id: "off", label: "No review", summary: "The pull request is opened without an automated review." },
      { id: "mild", label: "Mild", summary: "Blocks only on bugs that break the story, security problems, data loss, and crashes." },
      { id: "standard", label: "Standard", summary: "Also blocks on unhandled edge cases, broken contracts, and missing tests for new logic." },
      { id: "strict", label: "Strict", summary: "Also blocks on maintainability, naming, documentation, scope creep, and weak tests." },
    ],
    mergeModes: [
      { id: "off", label: "Leave open", summary: "The pull request stays open for a person to merge." },
      { id: "approval", label: "Merge after approval", summary: "Stops at a gate. When you approve, the agent merges." },
      { id: "auto", label: "Merge automatically", summary: "Merges once the review and the build checks pass." },
    ],
    prModes: [
      { id: "separate", label: "Separate", summary: `Each story gets its own branch and pull request, named with the ${tracker.label} key.` },
      { id: "one", label: "One pull request", summary: "Every story in this run shares one branch and one pull request." },
    ],
    runtimes: [
      { id: "auto", label: "Configured", summary: "Uses each application's execution setting." },
      { id: "local", label: "Local workspace", summary: "Runs on this machine against the repositories already checked out here." },
      {
        id: "cloud",
        label: "Cursor Cloud Agent",
        summary: "Clones the repositories in Cursor's cloud. The source control host must be connected to the Cursor account. Not available for Claude accounts.",
      },
    ],
  };
}

/** Parses a console request. With config, uploaded attachment ids resolve to their saved files. */
export function optionsFromRequest(body: Record<string, unknown>, runtime: Pick<Runtime, "keys"> & { config?: Pick<Runtime["config"], "paths"> }): CliOptions {
  const writeStory = body.writeStory === true || body.intent === "write";
  const fromStory = String(body.fromStory ?? "").trim();
  const stories = writeStory || fromStory ? [] : textList(body.stories);
  const context = textList(body.context);
  const argv = [...stories];
  if (writeStory) argv.push("--write-story");
  if (fromStory) argv.push(`--from-story=${fromStory}`);
  if (body.publish === true) argv.push("--publish");
  if (body.implement === true) argv.push("--implement");
  const applicationId = String(body.applicationId ?? "").trim();
  if (applicationId) argv.push(`--app=${applicationId}`);
  const project = String(body.project ?? "").trim();
  if (project) argv.push(`--project=${project}`);
  const requirement = typeof body.requirement === "string" ? body.requirement.trim() : "";
  if (requirement) argv.push(`--requirement=${requirement}`);
  if (context.length > 0) argv.push(`--context=${context.join(",")}`);
  const pr = String(body.pr ?? "separate");
  if (pr && pr !== "separate") argv.push(`--pr=${pr}`);
  if (body.order === "parallel") argv.push("--parallel");
  const trackerTool = String(body.tracker ?? "").trim();
  if (trackerTool) argv.push(`--tracker=${trackerTool}`);
  const scmTool = String(body.scm ?? "").trim();
  if (scmTool) argv.push(`--scm=${scmTool}`);
  const databaseTool = String(body.database ?? "").trim();
  if (databaseTool) argv.push(`--database=${databaseTool}`);
  const branch = String(body.branch ?? "").trim();
  if (branch) argv.push(`--branch=${branch}`);
  const base = String(body.base ?? "").trim();
  if (base) argv.push(`--base=${base}`);
  const startFrom = String(body.startFrom ?? "").trim();
  if (startFrom) argv.push(`--start-from=${startFrom}`);
  for (const name of [branch, base, startFrom]) if (name && !validBranch(name)) throw new Error(`"${name}" is not a valid branch name.`);
  const account = String(body.account ?? "").trim();
  if (account) argv.push(`--account=${account}`);
  const delivery = (body.delivery ?? {}) as Record<string, unknown>;
  const review = String(delivery.review ?? "").trim();
  if (review && review !== "off") argv.push(`--review=${review}`);
  const reviewAccount = String(delivery.reviewAccount ?? "").trim();
  if (reviewAccount) argv.push(`--review-account=${reviewAccount}`);
  const mergeMode = String(delivery.merge ?? "").trim();
  if (mergeMode && mergeMode !== "off") argv.push(`--merge=${mergeMode}`);
  const mergeStrategy = String(delivery.mergeStrategy ?? "").trim();
  if (mergeStrategy) argv.push(`--merge-strategy=${mergeStrategy}`);
  const deployEnv = String(delivery.deployEnv ?? "").trim();
  if (deployEnv) {
    argv.push(`--deploy=${deployEnv}`);
    if (delivery.deployOrder === "before_merge") argv.push("--deploy-order=before-merge");
    if (delivery.deployRef === "base") argv.push("--deploy-ref=base");
  }
  const only = writeStory && body.implement !== true ? "story" : String(body.only ?? "full").trim();
  if (only && only !== "full") argv.push(`--only=${only}`);
  const runtimeChoice = String(body.runtime ?? "auto");
  if (runtimeChoice === "local") argv.push("--local");
  if (runtimeChoice === "cloud") argv.push("--cloud");
  if (body.approve === true) argv.push("--approve");
  if (body.planOnly === true) argv.push("--plan-only");
  if (body.updateStatus === true) argv.push("--update-status");
  if (body.fresh === true) argv.push("--fresh");
  if (body.skipSubtasks === true || body.skipJiraTasks === true) argv.push("--skip-subtasks");
  // Stages to switch on for this run, such as test-design. parseArgs refuses a name it does not know.
  const stages = textList(body.with).filter((name) => /^[a-z][a-z-]{1,30}$/.test(name));
  if (stages.length) argv.push(`--with=${stages.join(",")}`);
  // Steps and sub-tasks the person unticked for this run.
  const skipped = textList(body.skip).filter(isStepName);
  if (skipped.length) argv.push(`--skip=${skipped.join(",")}`);
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  if (notes.length > maxNotesLength) throw new Error(`Notes are limited to ${maxNotesLength.toLocaleString()} characters.`);
  if (notes) argv.push(`--notes=${notes}`);
  const ids = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
  if (ids.length > maxAttachments) throw new Error(`Attach at most ${maxAttachments} files.`);
  if (ids.length && runtime.config) {
    for (const id of ids) {
      const file = attachmentPath(runtime.config.paths.outputs.attachments, id);
      if (!file) throw new Error("An attached file is no longer on the server. Remove it and attach it again.");
      argv.push(`--attach=${file}`);
    }
  }
  const files = Array.isArray(body.files)
    ? body.files.map((item) => (typeof item === "string" ? item : `${(item as { repository?: string }).repository}/${(item as { path?: string }).path}`))
    : [];
  if (files.length > maxTaggedFiles) throw new Error(`Tag at most ${maxTaggedFiles} files.`);
  for (const file of files) argv.push(`--files=${file}`);
  return parseArgs(argv, runtime.keys);
}

/** Rebuilds the command for a saved run so resume and retry continue the unfinished stage. */
export function optionsForResume(state: RunState, keys: Parameters<typeof parseArgs>[1]): CliOptions {
  const local = state.storyKey.startsWith("draft-");
  const stories = state.batchKeys?.length ? state.batchKeys : state.storyKeys?.length ? state.storyKeys : [state.storyKey];
  const argv = local ? [`--from-story=${state.storyKey}`] : [...stories];
  const prMode = state.launch?.prMode ?? (state.storyKey.includes("+") ? "one" : "separate");
  if (prMode === "one") argv.push("--pr=one");
  if (state.branch && prMode === "one") argv.push(`--branch=${state.branch}`);
  if (state.base) argv.push(`--base=${state.base}`);
  if (state.startFrom) argv.push(`--start-from=${state.startFrom}`);
  if (state.mode && state.mode !== "full") argv.push(`--only=${state.mode}`);
  if (state.launch?.account) argv.push(`--account=${state.launch.account}`);
  if (state.launch?.runtime === "local") argv.push("--local");
  if (state.launch?.runtime === "cloud") argv.push("--cloud");
  if (state.launch?.updateStatus) argv.push("--update-status");
  if (state.launch?.skipSubtasks) argv.push("--skip-subtasks");
  if (state.tools?.tracker) argv.push(`--tracker=${state.tools.tracker}`);
  if (state.tools?.scm) argv.push(`--scm=${state.tools.scm}`);
  if (state.tools?.database) argv.push(`--database=${state.tools.database}`);
  argv.push(...deliveryArgs(state.launch?.delivery));
  argv.push(...profileArgs(state.launch?.profile));
  if (state.brief?.notes) argv.push(`--notes=${state.brief.notes}`);
  for (const file of state.brief?.files ?? []) argv.push(`--files=${file.repository}/${file.path}`);
  return parseArgs(argv, keys);
}

export function agentCommand(options: CliOptions) {
  const parts = ["npm run agent --"];
  if (options.writeStory) {
    parts.push("--write-story", `--app=${options.applicationId ?? ""}`);
    if (options.project) parts.push(`--project=${options.project}`);
    if (options.requirement) parts.push(`--requirement=${shellQuote(options.requirement)}`);
    if (options.publish) parts.push("--publish");
    if (options.implement) parts.push("--implement");
  } else if (options.fromStory) {
    parts.push(`--from-story=${options.fromStory}`);
    if (options.publish) parts.push("--publish");
  } else {
    parts.push(...options.storyKeys);
  }
  if (options.contextKeys.length > 0) parts.push(`--context=${options.contextKeys.join(",")}`);
  if (options.prMode === "one") parts.push("--pr=one");
  if (options.order === "parallel" && options.storyKeys.length > 1 && options.prMode !== "one") parts.push("--parallel");
  if (options.tracker) parts.push(`--tracker=${options.tracker}`);
  if (options.scm) parts.push(`--scm=${options.scm}`);
  if (options.database) parts.push(`--database=${options.database}`);
  if (options.branch) parts.push(`--branch=${options.branch}`);
  if (options.base) parts.push(`--base=${options.base}`);
  if (options.startFrom) parts.push(`--start-from=${options.startFrom}`);
  if (options.account) parts.push(`--account=${options.account}`);
  if (options.only && options.only !== "full") parts.push(`--only=${options.only}`);
  if (options.runtime === "local") parts.push("--local");
  if (options.runtime === "cloud") parts.push("--cloud");
  parts.push(...deliveryArgs(options.delivery));
  parts.push(...profileArgs(options));
  if (options.approve) parts.push("--approve");
  if (options.planOnly) parts.push("--plan-only");
  if (options.updateStatus) parts.push("--update-status");
  if (options.fresh) parts.push("--fresh");
  if (options.skipSubtasks) parts.push("--skip-subtasks");
  if (options.notes) parts.push(`--notes=${shellQuote(options.notes)}`);
  if (options.attachments?.length) parts.push(`--attach=${shellQuote(options.attachments.join(","))}`);
  if (options.files?.length) parts.push(`--files=${shellQuote(options.files.join(","))}`);
  return parts.join(" ");
}

/** The flags that rebuild a run's profile, for the printed command and for resuming a saved run. */
export function profileArgs(profile: RunProfile | undefined): string[] {
  if (!profile) return [];
  const args: string[] = [];
  if (profile.effort) args.push(`--effort=${profile.effort}`);
  if (profile.enable?.length) args.push(`--with=${profile.enable.join(",")}`);
  for (const gate of profile.gates ?? []) args.push(`--gate=${gate}`);
  if (profile.withSuites?.length) args.push(`--with-suite=${profile.withSuites.join(",")}`);
  if (profile.skipSuites?.length) args.push(`--skip-suite=${profile.skipSuites.join(",")}`);
  if (profile.tiers?.length) args.push(`--tier=${profile.tiers.join(",")}`);
  if (profile.skip?.length) args.push(`--skip=${profile.skip.join(",")}`);
  if (profile.writeTests) args.push("--write-tests");
  if (profile.fixAttempts !== undefined) args.push(`--fix-attempts=${profile.fixAttempts}`);
  return args;
}

function shellQuote(value: string) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

export function listRunStates(stateDir: string) {
  return listStates(stateDir)
    .map((state) => ({
      storyKey: state.storyKey,
      // Who started it (email), so the list can be cut to a person's own runs. Empty for a run nobody started from the console.
      owner: (state.launch?.startedBy ?? "").trim().toLowerCase(),
      applicationId: state.applicationId,
      branch: state.branch ?? state.storyKey,
      storyKeys: state.storyKeys ?? state.storyKey.split("+"),
      summary: state.summary ?? "",
      mode: state.mode ?? "",
      issueType: state.issueType ?? "",
      // The steps this run changed from its mode, so the console can show and change them.
      steps: { with: state.launch?.profile?.enable ?? [], skip: state.launch?.profile?.skip ?? [], skipSubtasks: Boolean(state.launch?.skipSubtasks) },
      base: state.base ?? "",
      plannedPhases: state.plannedPhases ?? [],
      completedPhases: state.completedPhases ?? [],
      activePhase: state.activePhase ?? "",
      pendingGate: state.pendingGate ?? "",
      hold: state.hold ?? "",
      error: state.error ?? "",
      updatedAt: state.updatedAt,
      subtasks: Object.values({ [state.storyKey]: state.subtasks ?? {}, ...(state.storySubtasks ?? {}) })
        .flatMap((group) => [
          { kind: "impact", key: group.impactAnalysis ?? "" },
          { kind: "development", key: group.development ?? "" },
          { kind: "testing", key: group.developerTesting ?? "" },
          { kind: "integration", key: group.integrationTesting ?? "" },
        ])
        .filter((item, index, all) => item.key && all.findIndex((other) => other.key === item.key) === index),
      integration: state.integration ?? null,
      // The report itself is read on request (GET /api/root-cause); the run view only needs what to show above it.
      newScenarios: state.newScenarios?.map((item) => ({ id: item.id, title: item.title, description: item.description, contains: item.contains, how: item.how, files: item.files })) ?? [],
      rootCause: state.rootCause ? { summary: state.rootCause.summary, confidence: state.rootCause.confidence, suspectFiles: state.rootCause.suspectFiles, proposedFix: state.rootCause.proposedFix } : null,
      delivery: state.launch?.delivery ?? null,
      review: state.review ?? null,
      merges: state.merges ?? [],
      deployments: (state.deployments ?? []).map((item) => ({ ...item, verification: item.verification ? { passed: item.verification.passed, checks: item.verification.checks.length, failed: item.verification.checks.filter((check) => !check.ok).map((check) => check.name) } : undefined })),
      evidence: state.evidence ? { summary: state.evidence.summary, risk: state.evidence.risk, criteria: state.evidence.criteria, report: state.evidence.report ?? "", generatedAt: state.evidence.generatedAt } : null,
      receipt: state.receipt ?? null,
      buildFailures: (state.buildFailures ?? []).map((item) => ({ environment: item.environment, build: item.build, category: item.category, summary: item.summary, action: item.action })),
      pullRequests: (state.pullRequests ?? []).map((pr) => ({ repository: pr.repository, url: pr.url ?? "", branch: pr.branch ?? "" })),
      brief: state.brief
        ? {
            notes: state.brief.notes,
            attachments: state.brief.attachments.map((file) => ({ name: file.name, size: file.size, type: file.type })),
            files: state.brief.files,
          }
        : null,
    }))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

/**
 * The steps a person chose when changing a run: the names to switch on and to leave out, against the run's mode. Undefined when the
 * request does not change the steps.
 */
export function stepChangeFrom(value: unknown): { with: string[]; skip: string[] } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const names = (list: unknown) => (Array.isArray(list) ? list.map(String) : []);
  const change = { with: names((value as { with?: unknown }).with), skip: names((value as { skip?: unknown }).skip) };
  const unknown = [...change.with, ...change.skip].filter((name) => !isStepName(name));
  if (unknown.length) throw new Error(`Unknown step ${unknown.join(", ")}.`);
  return change;
}

function textList(value: unknown) {
  return String(value ?? "")
    .split(/[\s,]+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

export type Catalog = ReturnType<typeof consoleCatalog>;
