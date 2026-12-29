import { writingStyle } from "../../platform/writing/style.js";
import fs from "node:fs";
import { describeBases, hasOwnBases } from "../../platform/workspace/bases.js";
import path from "node:path";
import { AgentConfig, templateFile } from "../../platform/config/index.js";
import { impactAnalysisFile, integrationReportFile, pullRequestFile, rootCauseFile, subtaskFile } from "../../platform/config/paths.js";
import { criteriaOf, criteriaPrompt } from "../evidence/criteria.js";
import { casesForCoder } from "../testing/plan.js";
import { workingDirectory } from "../integration/runner.js";
import type { ScmProvider } from "../../connectors/scm/types.js";
import { Application, Phase, PrMode, RunBrief, Story, TestPlan, Workflow } from "../../types.js";
import { subtaskShape } from "./document-quality.js";
import { IssueLinks, pullRequestDescriptionRules } from "./pull-request-doc.js";
import { subtasksMarker } from "./report.js";
import { designPromptSection, loadDesignSystem } from "../design/index.js";
import { briefPromptSection } from "./run-context.js";

export interface PromptScope {
  stories: Story[];
  context: Story[];
  prMode: PrMode;
  branch: string;
  batchKeys: string[];
  localWorkspace?: boolean;
  /** Set when the checkouts are worktrees made for this run, already on the run's branch. Lists the repositories that have one. */
  isolated?: { repositories: string[] };
  /** The branch the story branch was started from, when not the base (an epic built as a stack). */
  startFrom?: string;
  orchestratorOpensPr?: boolean;
  /** The orchestrator runs the configured integration suites after the agent's reply. */
  orchestratorRunsIntegration?: boolean;
  /** Notes, attachments, and tagged files from the operator. */
  brief?: RunBrief;
  /** Test data lives in collections with this prefix. Set by the application's integration_testing.test_data. */
  testData?: { prefixEnv: string; prefix: string; seed: string[] };
  /** How this application wants test data created and stamped, from its policy. */
  dataContract?: string;
  /** The designed test cases for the stories. The agents that write and run tests automate them. */
  testPlan?: TestPlan;
  /** The application's test data catalogue and the rules for using and proposing scenarios, for the agent that writes tests. */
  scenarios?: string;
  /** The root cause report of the bug this run is fixing. */
  rootCause?: { file: string; summary: string; confidence: string };
  /** Recent log lines found for a bug investigation, as evidence that may or may not be related. */
  logEvidence?: string;
  /** Live AWS settings read by the orchestrator for a story that talks about them. Empty when none were read. */
  awsEvidence?: string;
  /** Set when this run selected a database tool. The connection string stays in urlEnv. */
  database?: { label: string; driver: string; summary: string; urlEnv: string };
}

export interface PromptContext {
  config: Pick<AgentConfig, "paths">;
  links: IssueLinks;
  scm: Pick<ScmProvider, "label" | "location" | "requestNoun">;
  scope: PromptScope;
}

export function buildPrompt(app: Application, workflow: Workflow, phase: Phase, context: PromptContext) {
  const { config, scope } = context;
  const instructions = fs.readFileSync(path.join(config.paths.promptsDir, "agent.md"), "utf8");
  const impact = fs.readFileSync(templateFile(config, app, "impact-analysis.md"), "utf8");
  const testing = fs.readFileSync(templateFile(config, app, "developer-testing.md"), "utf8");
  const repos = app.repositories.map((repo) => `- ${repo.name} (${repo.stack}): ${repo.role}\n  ${repo.url}`).join("\n");
  const stories = scope.stories;
  const criteria = criteriaOf(stories);
  const batchKeys = scope.batchKeys.length ? scope.batchKeys : stories.map((item) => item.key);
  const brief = briefPromptSection(scope.brief, app, { localWorkspace: Boolean(scope.localWorkspace), workspaceRoot: config.paths.workspaceRoot });
  const design = designPromptSection(loadDesignSystem(app), { localWorkspace: Boolean(scope.localWorkspace) });

  return `${instructions}

${writingStyle(phase === "story_writing" ? "analyst" : "developer")}
${app.instructions?.trim() ? `\nAPPLICATION RULES:\n${app.instructions.trim()}\n` : ""}${design ? `\n${design}\n` : ""}
${storyPromptSections(stories, scope.context, scope.prMode, scope.branch, batchKeys)}
${brief ? `\n${brief}\n` : ""}
APPLICATION:
${app.name} (${app.id})

SOURCE CONTROL:
${context.scm.label}, ${context.scm.location}
${scope.database ? `\nDATABASE:\n${scope.database.label} (${scope.database.driver}). ${scope.database.summary}\nThe connection string is in ${scope.database.urlEnv}. Do not print it, and do not invent a host, user, or password.\n` : ""}
EXECUTION:
${scope.localWorkspace ? "local" : "cloud"}

DEFAULT BRANCH:
${hasOwnBases(app) ? describeBases(app) : app.default_branch}

REPOSITORIES:
${repos}

ACTIVE PHASE:
${phase}

WORKFLOW FLAGS:
${JSON.stringify(workflow, null, 2)}

SOURCE CONTROL RULES:
${sourceControlRules(app, context)}

PHASE INSTRUCTIONS:
${phaseInstructions(phase, app, workflow, context)}

IMPACT ANALYSIS TEMPLATE:
${impact}
${phase === "bug_investigation" ? `\nROOT CAUSE REPORT TEMPLATE:\n${fs.readFileSync(templateFile(config, app, "root-cause-report.md"), "utf8")}\n` : ""}
DEVELOPER TESTING TEMPLATE:
${testing}

COMPLETION REPORT:
End the reply with one json fence containing:
{
  "repositoriesChanged": [],
  "filesChanged": [],
  "implementationSummary": "",
  "testsAdded": [],
  "testsExecuted": [],
  "testResults": "",
  "remainingRisks": [],
  "pullRequests": [{ "repository": "", "url": "", "branch": "" }]${phase === "integration_testing" ? `,
  "integrationResults": [{ "suite": "", "command": "", "passed": 0, "failed": 0, "status": "passed | failed | pre-existing" }]` : ""}${codePhases.includes(phase) ? `,
  "whatChanged": ["one plain line per change a user or operator would notice"]${criteria.length ? `,
  "criteriaCoverage": [{ "id": "", "files": [], "tests": [], "note": "" }]` : ""}${scope.scenarios ? `,
  "newScenarios": [{ "id": "", "title": "", "description": "", "contains": [], "how": "", "files": [] }]` : ""}` : ""}
}
Do not invent pull request URLs. Leave url empty until the provider returns one.
${codePhases.includes(phase) && scope.testData ? `\n${testDataRules(scope.testData)}\n` : ""}${codePhases.includes(phase) && scope.dataContract ? `\n${dataContractRules(scope.dataContract)}\n` : ""}${codePhases.includes(phase) && scope.testPlan ? `\n${casesForCoder(scope.testPlan)}\n` : ""}${codePhases.includes(phase) && scope.scenarios ? `\n${scope.scenarios}\n` : ""}${codePhases.includes(phase) && criteria.length ? `
ACCEPTANCE CRITERIA TO COVER (use these ids in criteriaCoverage):
${criteriaPrompt(criteria)}
For each criterion, list in "files" the source files, relative to their repository, that implement it, and in "tests" the test files (or file::test name) that check it. Name only files you changed or added in this branch. Leave "tests" empty when no test covers the criterion: an empty list is honest, and a name that does not exist is checked against the pull request and counted against you. The orchestrator verifies this mapping; it is not taken on trust.
` : ""}`;
}

/** Test data belongs to the run that made it: stamped with its execution id, so it can be found, kept for a failure, or removed. */
export function dataContractRules(contract: string) {
  return `TEST DATA FOR THIS RUN:
The orchestrator runs your tests with these environment variables: QA_EXECUTION_ID (this run's id), QA_CREATED_BY and QA_IS_TEST_DATA. Every record your tests create must carry qaExecutionId (the value of QA_EXECUTION_ID), isTestData: true and createdBy: "autonomous-qa-agent". After the run the orchestrator counts and, when the tests pass, removes exactly the records carrying that id, so a record without it is left behind for someone else to clean up, and a record you cannot stamp should not be created.
- Create data through the repository's own factories or API calls, not by hand-writing documents, and give each test its own data.
- Never modify or delete a record you did not create in this run.
${contract}`;
}

/** What an agent that runs the application or a test against the shared database must do. */
export function testDataRules(data: NonNullable<PromptScope["testData"]>) {
  return `TEST DATA:
Test data lives in the same database as the real data, in collections whose names start with ${data.prefix}. The application uses that prefix only when the environment variable ${data.prefixEnv}=${data.prefix} is set.
- Whenever you start the application, a service, a script, or a test that can reach the database, set ${data.prefixEnv}=${data.prefix} first. Without it you would be reading and writing real collections.
- Never write to, update, or delete a collection whose name does not start with ${data.prefix}. Never drop a database or a collection you did not create.
- Load data with the seed commands (${data.seed.length ? data.seed.join("; ") : "none are configured: add a seed script in the repository and use it"}). Data is synthetic: no real customer data, emails, or secrets.
- Remove what your tests create, or make each test create its own and use unique ids.`;
}

const codePhases: Phase[] = ["development", "developer_testing", "integration_testing", "pull_request"];

export function storyPromptSections(
  stories: Story[],
  context: Story[],
  prMode: PrMode,
  branch: string,
  batchKeys: string[] = stories.map((story) => story.key)
) {
  const others = batchKeys.filter((key) => !stories.some((story) => story.key === key));
  const pullRequest =
    prMode === "one"
      ? `Branch: ${branch}\nOpen one pull request on this branch covering every story under STORIES TO IMPLEMENT.`
      : `Branch: ${branch}\nOpen one pull request for ${stories.map((story) => story.key).join(", ")} only.${
          others.length ? ` These stories use their own branches and must not be committed here: ${others.join(", ")}.` : ""
        }`;

  return `STORIES TO IMPLEMENT:
${stories.map(formatStory).join("\n\n")}

PREVIOUS STORY CONTEXT:
These issues are background only. Do not implement them unless a story above requires a change that already lives in that work.
${context.length ? context.map(formatStory).join("\n\n") : "(none)"}

BRANCH AND PULL REQUEST:
${pullRequest}`;
}

/** The commit message format with the first story filled in, such as "PROJ-123: Add CSV export". */
export function commitExample(app: Application, story: Pick<Story, "key" | "summary">) {
  return app.conventions.commitMessage.replaceAll("{key}", story.key).replaceAll("{message}", story.summary || "Describe the change");
}

function formatStory(story: Story) {
  return `${story.key} - ${story.summary}

DESCRIPTION:
${clip(story.description || "(empty)")}

COMMENTS:
${clip(story.comments.join("\n---\n") || "(none)")}`;
}

function clip(text: string, limit = 4000) {
  if (text.length <= limit) return text;
  return `${text.slice(0, limit)}\n[truncated]`;
}

/** The branch the work is cut from: the run's start point when it has one, otherwise the base its pull request goes into. */
function startOf(app: Application, scope: PromptContext["scope"], prefix = "") {
  return scope.startFrom ? `${prefix}${scope.startFrom} (in a repository without that branch: ${describeBases(app, prefix)})` : describeBases(app, prefix);
}

function sourceControlRules(app: Application, context: PromptContext) {
  const { scope, scm, config } = context;
  const branch = scope.branch;
  const commits = `Commit messages use the format "${app.conventions.commitMessage}", for example "${commitExample(app, scope.stories[0])}".`;
  const shared = `Return ${scm.requestNoun} URLs in the completion report only when one exists. Do not add impact-analysis or pull request markdown inside a product repository.
Branch from ${startOf(app, scope)}. Use ${branch} as the branch name. ${commits}`;
  if (scope.localWorkspace && scope.isolated) {
    const checkouts = app.repositories
      .filter((repo) => scope.isolated!.repositories.includes(repo.name))
      .map((repo) => `- ${repo.name}: ${path.join(config.paths.workspaceRoot, repo.path)}`)
      .join("\n");
    const startedFrom = scope.startFrom
      ? `created from origin/${scope.startFrom} (a repository without that branch starts from ${describeBases(app, "origin/")}). The work already on it is not part of this run: build on it, do not redo it. The pull request goes to ${describeBases(app)}`
      : `created from origin/${app.default_branch}`;
    return `The repositories are hosted on ${scm.label} (${scm.location}). This run has its own checkout of each repository it changes, in a git worktree that is already on ${branch}, ${startedFrom}:
${checkouts}
Work only in those directories. Do not switch branches, and do not touch any other checkout on this machine.
Repositories of ${app.name} that are not listed are not part of this run. If the story needs one of them, stop and name it in the report.
This run is an agent on this machine.
${shared}`;
  }
  if (scope.localWorkspace) {
    const checkouts = app.repositories
      .map((repo) => `- ${repo.name}: ${path.join(config.paths.workspaceRoot, repo.path)}`)
      .join("\n");
    return `The repositories are hosted on ${scm.label} (${scm.location}) and already checked out on this machine:
${checkouts}
Edit those directories in place. Clone with the URLs above only when a repository directory is missing.
Before switching a repository to ${branch}, run git status. Stash nothing and discard nothing: if the checkout has uncommitted changes that are not yours, stop and report it.
Fetch origin and create ${branch} from ${startOf(app, scope, "origin/")}.
This run is an agent on this machine.
${shared}`;
  }
  return `The repositories are hosted on ${scm.label} (${scm.location}). This run is a Cursor Cloud Agent with the repositories above.
${shared}`;
}

function phaseInstructions(phase: Phase, app: Application, workflow: Workflow, context: PromptContext) {
  const { scope, links, scm, config } = context;
  const { stories, branch, prMode } = scope;
  const keys = stories.map((story) => story.key).join(", ");
  const titles = workflow.tracker.subtask_titles;
  const prRules = pullRequestDescriptionRules(stories.map((story) => story.key), links, scm.label);
  const relative = (file: string) => path.relative(config.paths.workspaceRoot, file);
  const analysisFile = relative(impactAnalysisFile(config.paths, stories.length === 1 ? stories[0].key : branch));
  const subtaskDocument = relative(subtaskFile(config.paths, "<story key>"));
  const prDocument = relative(pullRequestFile(config.paths, branch, "<repository>"));

  switch (phase) {
    case "impact_analysis":
      return `Perform impact analysis only. Do not change product code.
Follow the impact analysis template. Write it as the developer would, in plain words a reviewer understands at once: short, and only about what the story changes.
Name the files, functions, routes and data you read in the code. Name only repositories from the ${app.name} registry.
Cover ${keys}. The ${links.label} link for each story:
${stories.map((story) => `- ${story.key}: ${links.browseUrl(story.key)}`).join("\n")}
Start the reply with the analysis heading. Do not add remarks about how you wrote it.
Return the full analysis in the reply. The orchestrator saves it as ${analysisFile} and copies that text onto the ${titles.impact} ${links.label} subtask.
After the analysis, output a line containing only ${subtasksMarker}.
Then write the full markdown for ${subtaskDocument}, one document per story, each starting with "# <story key> – Story & Sub Tasks".
Each subtask title must name the repository and the change, for example "<repository>/<module> – <specific change>".
${subtaskShape(titles)}
The orchestrator creates one ${links.label} subtask per heading and copies this description onto it.
These files belong in the workspace folders above, not inside a product repository.${awsPromptSection(scope.awsEvidence)}`;
    case "bug_investigation": {
      const reportFile = relative(rootCauseFile(config.paths, stories.length === 1 ? stories[0].key : branch));
      return `Investigate the bug ${keys} and find its root cause. Do not change product code, and do not create branches or commits.
Read the bug (its steps, expected and actual behaviour, environment, comments, and attachments), then the code: start from the screen, route, job, or message the bug names and follow the data to where it goes wrong. Use git log and git blame on the suspect lines to find when and why they changed. If a checkout is not on the branch the bug was found on, read that branch with git show origin/<branch>:<path>.
Find the cause, not only the symptom. Check whether the same mistake is made in other places. Say which of your findings you verified by reading the code or running something, and which you infer.
If the bug cannot be reproduced or the cause cannot be found, say so and what you tried. Do not guess a cause and present it as found.
${awsPromptSection(scope.awsEvidence)}${scope.logEvidence ? `\nRECENT LOGS (searched by the orchestrator; they may be unrelated to this bug, so use them only where they match the symptom):\n${scope.logEvidence}\n` : ""}
Return the full root cause report in the reply, following the root cause report template exactly. The orchestrator saves it as ${reportFile} and posts a summary on the ${links.label} bug.
In the completion report json, set "implementationSummary" to the one-sentence root cause, and add these keys:
"rootCause": { "summary": "the root cause in one or two sentences", "confidence": "high | medium | low", "suspectFiles": ["repository/path:line"], "proposedFix": "the recommended change in one or two sentences" }`;
    }
    case "development":
      if (scope.rootCause) {
        return `Fix the bug ${keys} on branch ${branch}. The root cause was found already: read the root cause report in ${relative(scope.rootCause.file)} first.
Root cause (${scope.rootCause.confidence} confidence): ${scope.rootCause.summary}
Create the branch from ${startOf(app, scope)} and commit the fix there even if a pull request cannot be opened.
Fix the root cause, not the symptom, and keep the change as small as the cause allows. If the report's proposed fix is wrong once you read the code, fix it properly and say why in implementationSummary.
Write the regression test first: it must fail without your fix and pass with it. Name the test so it says what the bug was. Do not weaken or delete other tests.
Fix the same mistake in the other places the report lists, or say why you left them.
Do not start with a fresh impact analysis document. Do not open a ${scm.requestNoun} in this phase.
List every changed repository in repositoriesChanged. For each repository, set pullRequestBodies to the full pull request markdown. Start each body with a "Root cause" section taken from the report (what was wrong, why, and how this fixes it) and a "How it was tested" section.
${prRules}
The orchestrator writes ${prDocument} from that list. Do not open the ${scm.requestNoun} in this phase.${awsPromptSection(scope.awsEvidence)}`;
      }
      return `Implement the acceptance criteria for ${keys} on branch ${branch}.
Create that branch from ${startOf(app, scope)} and commit the code there even if a pull request cannot be opened.
Add unit tests for new or changed business logic.
Do not start with a fresh impact analysis document.
Do not open a ${scm.requestNoun} in this phase.
Stay inside repositories these stories actually affect.
Previous story context is background. Do not re-implement those issues.
List every changed repository in repositoriesChanged. For each repository, set pullRequestBodies to the full pull request markdown.
${prRules}
The orchestrator writes ${prDocument} from that list. Do not open the ${scm.requestNoun} in this phase.${awsPromptSection(scope.awsEvidence)}`;
    case "developer_testing":
      return `Run the strongest practical validation in each changed repository.
Follow the developer testing template exactly. A one-line or placeholder document is not acceptable.
Read the handler, the UI copy, and any notification or event payload before you write a case. Every case names the route or screen, the action, and the status, text, or row a tester checks.
When the change sends email, chat, an in-app notification, or an audit event, write a Notifications section: who receives each message, the template or event name, the payload fields, and who must not receive a second message. A rejected request sends none of them. When the change sends nothing, say so and name the function you checked.
Do not describe a control, a charge, or a message the code does not implement.
Write both files the template names. The Jira paste file carries the same cases, not a shorter list.
Record exact commands and outcomes. Do not write that a command passed unless you ran it in this session.
Do not weaken or delete tests to force a pass.
Do not open a ${scm.requestNoun} in this phase.
Leave the commits on branch ${branch}.`;
    case "pull_request":
      return `The commits for ${keys} must already be on branch ${branch}, created from ${startOf(app, scope)}. The ${scm.requestNoun} goes into ${describeBases(app)}.
Push ${branch} to origin in every changed repository with git push -u origin ${branch}.
${
  scope.orchestratorOpensPr
    ? `Do not open the ${scm.requestNoun} yourself. The orchestrator opens ${prMode === "one" ? `one ${scm.requestNoun} per repository` : `the ${scm.requestNoun}`} on ${scm.label} with the pullRequestBodies you return.`
    : `Do not open the ${scm.requestNoun} yourself. ${scm.label} API credentials are not configured, so the operator opens it from the markdown the orchestrator writes.`
}
${prMode === "one" ? `The ${scm.requestNoun} covers ${keys}.` : `The ${scm.requestNoun} covers ${keys} only.`}
${prRules}
The orchestrator writes ${prDocument} for each repository in repositoriesChanged and pullRequests. Put pull request markdown in the workspace folder, not inside a product repository.
If the push fails, do not revert or delete the branch. Leave the code changes committed and give the reason in the completion report.
List every pushed repository in repositoriesChanged and in pullRequests with an empty url and the branch name.
Include pullRequestBodies in the completion report. The body is the markdown submitted on the ${scm.requestNoun}.`;
    case "integration_testing":
      return integrationInstructions(app, context);
    default:
      return "Follow the active phase only.";
  }
}

function integrationInstructions(app: Application, context: PromptContext) {
  const { scope, config } = context;
  const { stories, branch } = scope;
  const keys = stories.map((story) => story.key).join(", ");
  const settings = app.integration;
  const where = (repository?: string, dir?: string) =>
    scope.localWorkspace ? workingDirectory({ app, workspaceRoot: config.paths.workspaceRoot }, repository, dir) : [repository, dir].filter(Boolean).join("/") || "(workspace root)";
  const services = settings.services
    .map((service) => `- ${service.name}: \`${service.command}\` in ${where(service.repository, service.dir)}${service.readyUrl ? `, ready at ${service.readyUrl}` : ""}`)
    .join("\n");
  const suites = settings.suites
    .map((suite) => `- ${suite.name} (${suite.type}): \`${suite.command}\` in ${where(suite.repository, suite.dir)}${suite.baseUrl ? ` against ${suite.baseUrl}` : ""}`)
    .join("\n");
  const playwright = settings.suites.some((suite) => suite.type === "playwright");
  const report = path.relative(config.paths.workspaceRoot, integrationReportFile(config.paths, stories.length === 1 ? stories[0].key : branch));

  const write = settings.writeTests
    ? `Add or update integration and end-to-end tests on branch ${branch} so that every acceptance criterion of ${keys} is exercised through the running application:
- User-facing flows: Playwright tests that drive the UI the way a user does. Use role, label, and text locators, and web-first assertions such as expect(locator).toBeVisible(). Do not use fixed waits.
- APIs, events, and data: integration tests against the running service, following the repository's existing integration test layout.
- Cover the failure and permission paths the acceptance criteria name, not only the happy path.
Put each test beside the repository's existing integration or end-to-end tests and follow their naming.${
        playwright
          ? `
Where a Playwright suite is configured and the repository has no Playwright setup, add @playwright/test and a playwright.config that reads its base URL from process.env.PLAYWRIGHT_BASE_URL, following the repository's package manager and TypeScript settings.`
          : ""
      }
Commit the tests on ${branch} with the commit message format above.`
    : `Do not write new tests in this phase. The existing suites are the check.`;

  const run = scope.orchestratorRunsIntegration
    ? `After your reply the orchestrator starts these services and runs every suite below. Failures come back to you to fix${
        settings.maxFixAttempts ? `, up to ${settings.maxFixAttempts} times` : ""
      }.
${services ? `Services:\n${services}\n` : ""}Suites:
${suites}
You may run the suites yourself first. Stop any server you start before you reply, so its port is free.`
    : `Run every integration and end-to-end suite that covers the changed repositories${suites ? `, including:\n${suites}` : ", including Playwright suites where the repository has them"}.
${services ? `Start these services first, and stop them when you are done:\n${services}\n` : "Start the services the suites need, and stop them when you are done.\n"}Record each suite's exact command and its passed and failed counts in integrationResults, and the full outcome in testResults.
When a suite fails, fix the cause and run it again. Do not skip, delete, or weaken tests.
If a failure is unrelated to this story, prove it: run the same command on ${describeBases(app, "origin/")} without your changes, for example in a separate git worktree, and leave your branch untouched. Only when it fails the same way there, set that suite's status to "pre-existing" and say what you ran in testResults. A pre-existing suite does not stop the story; any other failure does.`;

  return `Integration testing for ${keys} on branch ${branch}. Switch each changed repository to ${branch} first.
${write}
${run}
The orchestrator writes ${report}. Do not open a ${context.scm.requestNoun} in this phase.`;
}

/** The prompt section for live AWS facts the orchestrator read, or nothing. */
export function awsPromptSection(evidence: string | undefined) {
  if (!evidence) return "";
  return `\nLIVE AWS SETTINGS (read by the orchestrator with a read-only key; you cannot call AWS yourself). Base claims about the deployed configuration on these, and say when something you need is not here. Write any change to AWS as a runbook of exact commands for a person to review and run; never run it yourself:\n${evidence}\n`;
}
