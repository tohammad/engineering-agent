import fs from "node:fs";
import { baseOf } from "../../platform/workspace/bases.js";
import path from "node:path";

import { pullRequestFile } from "../../platform/config/paths.js";
import { RunContext } from "../core/deps.js";
import { ensureIssueLinks, pullRequestMarkdown } from "../core/pull-request-doc.js";
import { extractCompletion, markdownBeforeCompletion } from "../core/report.js";
import { testKitSection } from "../test-kits/generate.js";
import { AgentRunSnapshot, Application, PullRequestRef } from "../../types.js";

import { runAgentStage } from "./stage.js";

/** Writes the pull request description files the agent's report names. Returns the documents, written or not. */
export function describePullRequests(run: RunContext, snapshot: AgentRunSnapshot): PullRequestDocument[] {
  const documents = writePullRequestFiles(run, snapshot.result ?? "");
  for (const document of documents) {
    if (document.written) run.log(`PR description: ${document.file}`);
  }
  return documents;
}

/** Coder pushes the branch. The orchestrator then opens one pull request per changed repository. */
export async function pullRequestStage(run: RunContext) {
  await runAgentStage(run, "pull_request", {
    save: (snapshot) => openPullRequests(run, describePullRequests(run, snapshot)),
  });
}

interface PullRequestDocument {
  repository: string;
  branch: string;
  file: string;
  body: string;
  written: boolean;
}

function writePullRequestFiles(run: RunContext, result: string): PullRequestDocument[] {
  const { app, stories, state, scope, links, config } = run;
  const report = extractCompletion(result);
  const summary = report?.implementationSummary || markdownBeforeCompletion(result).slice(0, 1200);
  const targets =
    state.pullRequests.length > 0
      ? state.pullRequests
      : (report?.repositoriesChanged ?? []).map((repository) => ({ repository, branch: scope.branch, url: undefined }));
  const title = stories.map((story) => story.summary).join("; ");
  const storyKeys = stories.map((story) => story.key);
  const documents: PullRequestDocument[] = [];

  for (const pr of targets) {
    const repository = repositoryName(pr.repository, app);
    const branch = pr.branch || scope.branch;
    if (documents.some((item) => item.repository === repository && item.branch === branch)) continue;
    const file = pullRequestFile(config.paths, branch, repository);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    if (fs.existsSync(file)) {
      documents.push({ repository, branch, file, body: fs.readFileSync(file, "utf8"), written: false });
      continue;
    }
    const supplied = (report?.pullRequestBodies ?? []).find((item) => (item.repository ?? "").includes(repository))?.body?.trim();
    const changed = (report?.filesChanged ?? []).filter((filePath) => filePath.includes(repository));
    const files = (report?.whatChanged ?? []).filter((item) => item.includes(repository));
    const whatChanged = files.length > 0 ? files : changed.length > 0 ? changed : report?.filesChanged ?? [];
    const integration = state.integration?.suites.length
      ? `\n\nIntegration (${state.integration.passed ? "passed" : "failed"}):\n${state.integration.suites.map((suite) => `- ${suite.name}: ${suite.status}, ${suite.passed} passed, ${suite.failed} failed`).join("\n")}`
      : "";
    const testing = `${report?.testResults || (report?.testsExecuted ?? []).map((item) => `- ${item}`).join("\n") || "- Recorded in Developer Testing."}${integration}`;
    const body = supplied
      ? ensureIssueLinks(supplied, storyKeys, links)
      : pullRequestMarkdown({
          storyKeys,
          title,
          repository,
          branch,
          summary,
          whatChanged,
          why: report?.why || summary || title,
          testing,
          impact: report?.remainingRisks ?? report?.repositoriesChanged ?? [repository],
          prUrl: pr.url,
          links,
        });
    const text = body.endsWith("\n") ? body : `${body}\n`;
    fs.writeFileSync(file, text);
    documents.push({ repository, branch, file, body: text, written: true });
  }
  return documents;
}

async function openPullRequests(run: RunContext, documents: PullRequestDocument[]) {
  const { app, scm, stories, state, log } = run;
  const title = `${stories.map((story) => story.key).join(", ")}: ${stories.map((story) => story.summary).join("; ")}`;
  const problems: string[] = [];
  for (const document of documents) {
    const known = state.pullRequests.find(
      (pr) => pr.url && repositoryName(pr.repository, app) === document.repository && (pr.branch ?? document.branch) === document.branch
    );
    if (known) {
      log(`${capitalize(scm.requestNoun)} for ${document.repository}: ${known.url}`);
      continue;
    }
    if (!scm.canOpenPullRequests()) {
      const manual = scm.newPullRequestUrl(document.repository, document.branch, baseOf(app, document.repository));
      log(`Open the ${document.repository} ${scm.requestNoun} with ${document.file}: ${manual}`);
      problems.push(`The ${document.repository} ${scm.requestNoun} was not opened: ${scm.credentialHint} Or open it by hand: ${manual}`);
      continue;
    }
    try {
      const opened = await scm.openPullRequest({
        repository: document.repository,
        title,
        description: withTestKit(document.body, state.testKit),
        source: document.branch,
        destination: baseOf(app, document.repository),
      });
      state.pullRequests = mergePullRequestRefs(
        state.pullRequests.filter((pr) => !(repositoryName(pr.repository, app) === document.repository && !pr.url)),
        [{ repository: document.repository, url: opened.url, branch: document.branch }]
      );
      log(`${opened.existing ? `Existing ${scm.requestNoun}` : `Opened ${scm.requestNoun}`} for ${document.repository}: ${opened.url}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log(message);
      problems.push(message);
    }
  }
  // A review, a merge, or a deploy works on the pull request and its pushed branch. Going on without one would
  // review local files, or ask Jenkins to build a branch that does not exist.
  const { delivery } = run.workflow;
  if (problems.length > 0 && (delivery.review || delivery.merge || delivery.deploy)) {
    throw new Error(`${problems.join("\n")}\nThe review, merge, and deploy stages need the ${scm.requestNoun}, so the run stops here. Fix it, then try this step again.`);
  }
}

export function repositoryName(value: string, app: Application) {
  const match = app.repositories.find((repo) => value.endsWith(repo.name) || value.includes(repo.name));
  return match?.name ?? value.split("/").filter(Boolean).pop() ?? app.id;
}

export function mergePullRequestRefs(current: PullRequestRef[], incoming: PullRequestRef[]) {
  const next = [...current];
  for (const item of incoming) {
    const key = `${item.repository}|${item.url ?? ""}|${item.branch ?? ""}`;
    if (!next.some((existing) => `${existing.repository}|${existing.url ?? ""}|${existing.branch ?? ""}` === key)) {
      next.push(item);
    }
  }
  return next;
}

/** The test kit's results go under their own heading, once, whoever wrote the rest of the description. */
function withTestKit(body: string, testKit: RunContext["state"]["testKit"]) {
  if (!testKit?.file || body.includes("## Test kit")) return body;
  return `${body.trimEnd()}\n\n${testKitSection(testKit)}`;
}

function capitalize(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

/** Repositories this run changed, from its pull requests. A deploy-only run with no pull requests covers every repository. */
export function changedRepositories(run: RunContext) {
  const named = run.state.pullRequests.map((pr) => repositoryName(pr.repository, run.app));
  const unique = named.filter((name, index) => named.indexOf(name) === index);
  return unique.length ? unique : run.app.repositories.map((repo) => repo.name);
}
