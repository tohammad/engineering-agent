import type { Phase } from "../../types.js";

/** One thing in the engineering agent that does work, described so a person can see what it is for and what it may touch. */
export interface AboutAgent {
  id: string;
  name: string;
  /** pipeline: a stage of a story's run. assistant: work started on its own screen or label. */
  group: "pipeline" | "assistant";
  purpose: string;
  trigger: string;
  /** agent: an AI session does the work. script: code only. mixed: code does the checks and an agent does the judgement. */
  how: "agent" | "script" | "mixed";
  /** The phase it runs as. Whether it may edit code is read from the program, never typed here. */
  phase?: Phase;
  /** For an agent with no phase, what it may do. A phase's access is worked out from the phase. */
  access?: string;
  reads: string;
  produces: string;
  guardrails: string[];
  /** Files under backend/src (or ui/src) that implement it. A test checks each one exists. */
  where: string[];
}

export const agents: AboutAgent[] = [
  {
    id: "story-writer", name: "Story writer", group: "pipeline", phase: "story_writing", how: "agent",
    purpose: "Writes the story in the application's own format before any code is touched, when a run starts from a brief and not from a ready story.",
    trigger: "A run asked to write the story first.",
    reads: "The brief, the application's story template and its ticket rules.", produces: "A story (user story, why it matters, context, acceptance criteria, out of scope) for a person to read.",
    guardrails: ["Read-only: it has no editing tools.", "A secret in the brief is masked or the run is stopped, by the application's security policy."],
    where: ["pipeline/core/stories.ts"],
  },
  {
    id: "investigator", name: "Investigator", group: "pipeline", phase: "bug_investigation", how: "agent",
    purpose: "Finds the root cause of a bug without changing anything, and says how sure it is.",
    trigger: "A bug run in investigate mode, or a story with the investigate-bug label.",
    reads: "The bug, the code, logs when the application has a log source, and live AWS settings when the bug talks about them and the application has aws.yaml.", produces: "A root cause report with a confidence level, and a comment on the bug.",
    guardrails: ["Read-only.", "No target branch is needed: it opens no pull request."],
    where: ["pipeline/stages/investigator.ts"],
  },
  {
    id: "planner", name: "Planner", group: "pipeline", phase: "impact_analysis", how: "agent",
    purpose: "Reads the story and the code and writes the impact analysis, with one sub-task for each change a repository needs.",
    trigger: "The first stage of a story's run.",
    reads: "The story, the repositories' code, the application's instructions, and live AWS settings (read-only, masked) when the story talks about them.", produces: "The impact analysis file and the sub-tasks in the tracker.",
    guardrails: ["Read-only.", "A thin analysis is sent back once for a full rewrite against the template."],
    where: ["pipeline/stages/planner.ts"],
  },
  {
    id: "test-designer", name: "Test designer", group: "pipeline", phase: "test_design", how: "mixed",
    purpose: "Turns each acceptance criterion into test cases (positive and negative, the level to automate each at, the data each needs) and lists the existing tests the change could break.",
    trigger: "Runs with test design on (the qa, controlled and full-qa labels).",
    reads: "The story's acceptance criteria and the application's test scenarios.", produces: "A test plan. A criterion with no negative case is asked for once more, then reported as a gap.",
    guardrails: ["Read-only.", "The plan is checked by code, not trusted."],
    where: ["pipeline/stages/test-design.ts"],
  },
  {
    id: "coder", name: "Coder", group: "pipeline", phase: "development", how: "agent",
    purpose: "Implements the story on a branch and adds unit tests for the logic it changes.",
    trigger: "After the impact analysis, when the implementation gate allows it.",
    reads: "The story, the impact analysis, the repositories.", produces: "Commits on the run's own branch, in its own worktree.",
    guardrails: ["Works in a worktree of its own, never the main checkout.", "A commit message must start with the Jira key.", "Secrets and personal data are masked before the prompt leaves the machine."],
    where: ["pipeline/stages/coder.ts", "platform/workspace/worktrees.ts"],
  },
  {
    id: "developer-tester", name: "Developer tester", group: "pipeline", phase: "developer_testing", how: "mixed",
    purpose: "Runs the unit tests, build, lint and relevant checks of every changed repository and records the results.",
    trigger: "After the code is written.",
    reads: "The changed files and the application's testing settings.", produces: "Results kept with the run, and a report on the story.",
    guardrails: ["Only the tests related to the change run by default.", "A failure that also fails on the base branch is reported, not blamed on the change."],
    where: ["pipeline/stages/tester.ts"],
  },
  {
    id: "integration-tester", name: "Integration tester", group: "pipeline", phase: "integration_testing", how: "mixed",
    purpose: "Adds Playwright and integration tests, runs every suite itself, and sends failures back to the coder for a limited number of fix attempts.",
    trigger: "After developer testing, when the run's profile includes it.",
    reads: "The suites in the application's testing.yaml, and the services they need.", produces: "Suite results, evidence for each acceptance criterion, a report.",
    guardrails: ["The suites are run by the orchestrator, so a result is evidence and not the agent's word.", "Services start on isolated ports and a test database, under a lock so two runs do not collide."],
    where: ["pipeline/stages/tester.ts", "pipeline/integration/runner.ts"],
  },
  {
    id: "test-kit", name: "Test kit writer", group: "pipeline", phase: "test_kit", how: "mixed",
    purpose: "Writes the story's test kit (the messages to send and the log lines that prove each step), runs it on the local services, and puts the results in the pull request.",
    trigger: "After the tests, when the run includes the Test kit step.",
    reads: "The branch's diff, the application's services, Kafka topics and log services.", produces: "test-kits/<KEY>.yaml in the application's folder, local results, a results table in the pull request.",
    guardrails: ["The kit is checked by the same parser the Test kits page uses before it is saved.", "It runs only on this machine's own services, never sends to a cluster that asks for a typed confirmation, and is skipped when the run works in its own worktree."],
    where: ["pipeline/stages/test-kit.ts", "pipeline/test-kits/runner.ts"],
  },
  {
    id: "pull-request", name: "Pull request writer", group: "pipeline", phase: "pull_request", how: "mixed",
    purpose: "The coder pushes the branch and writes the description; the orchestrator opens one pull request for each changed repository.",
    trigger: "After the tests, when the pull request gate allows it.",
    reads: "The diff, the story, the evidence.", produces: "Pull requests into each repository's base branch (or the story's Target branch).",
    guardrails: ["A pull request is opened by code, with the source control tool's own credentials.", "The base branch is the repository's own base_branch unless the story names another."],
    where: ["pipeline/stages/pull-request.ts", "platform/workspace/bases.ts"],
  },
  {
    id: "reviewer", name: "Reviewer", group: "pipeline", phase: "pr_review", how: "agent",
    purpose: "A fresh session, with editing off, checks the diff against the story and the application's rules. Can be asked for a second opinion from another engine.",
    trigger: "After the pull request, at the review level the run chose (off, mild, strict).",
    reads: "The diff and the story.", produces: "Findings, a pass or block, and fix rounds for the coder.",
    guardrails: ["Read-only, and in a new session so it does not share the coder's assumptions.", "A block sends the findings back to the coder, up to a limit."],
    where: ["pipeline/stages/reviewer.ts"],
  },
  {
    id: "release", name: "Release controller", group: "pipeline", how: "script", access: "No agent. Merges and deploys through the source control tool and Jenkins.",
    purpose: "Merges a pull request once the review and the build checks allow it, then checks the environment's policy and calls Jenkins to deploy.",
    trigger: "After review, when the merge and deploy gates allow it. Many stories are labelled no-deploy.",
    reads: "The review result, branch policy, the environment's rules.", produces: "A merge, a Jenkins build and its result.",
    guardrails: ["Nothing is merged unless the review passed.", "An environment can require a person's approval, and a label can add one but never remove one.", "A branch must be on the environment's allowed list."],
    where: ["pipeline/stages/releaser.ts", "pipeline/delivery/deploy.ts", "connectors/jenkins/client.ts"],
  },
  {
    id: "deploy-tester", name: "Deploy tester", group: "pipeline", phase: "deploy_tests", how: "mixed",
    purpose: "Runs the environment's chosen suites against the branch that was just deployed, before it is merged, and may fix a failure and deploy again.",
    trigger: "After a deploy, when the environment names test suites.",
    reads: "The deployed environment's address and the suites.", produces: "A report; with fix attempts, another deploy.",
    guardrails: ["Fix attempts are limited.", "Without them a failure stops the run with the report."],
    where: ["pipeline/stages/deploy-tests.ts"],
  },
  {
    id: "closeout", name: "Close-out", group: "pipeline", phase: "tracker_closeout", how: "script", access: "No agent. Writes to the tracker.",
    purpose: "Writes the release notes and the evidence report, moves the story's status, comments the result and stamps the end date.",
    trigger: "The last stage of a run.",
    reads: "The run's state.", produces: "An evidence report, a Jira comment, the End Date field.",
    guardrails: ["The report is written even when tracker updates are off.", "A tracker problem is logged and never undoes a finished run."],
    where: ["pipeline/stages/closeout.ts", "pipeline/grooming/dates.ts"],
  },
  {
    id: "grooming", name: "Readiness check (grooming)", group: "assistant", phase: "grooming", how: "mixed",
    purpose: "Decides whether a story is ready to build. Code checks the format (sections, acceptance criteria, vague words, a branch); an agent reads for ambiguities.",
    trigger: "A story moved to AI Implementation; the console; npm run groom.",
    reads: "The story and the application's ticket rules.", produces: "A score out of 100, the story's rating, and questions. A story that is not ready is returned to Needs Info with the questions.",
    guardrails: ["Read-only.", "The agent's questions can lower the score only when the installation lets them block.", "It never decides who may see or change data, permissions, payments or deletions: those stay questions for a person."],
    where: ["pipeline/grooming/groom.ts", "pipeline/intake/intake.ts"],
  },
  {
    id: "refine", name: "Refine story", group: "assistant", access: "Reads the code; changes a story's text only after the agent's rewrite is applied.", how: "mixed",
    purpose: "Rewrites a story in the application's format, asks the questions it cannot answer, and fills the tracker fields (size, points, rating, vertical, components).",
    trigger: "The refine-story label, or the Refine story screen.",
    reads: "The story, the code it names, the application's field plan.", produces: "A rewritten story, a list of questions, and field values with the reason for each.",
    guardrails: ["Only an empty field is ever filled.", "A value the tracker does not offer is left out.", "With auto-answer on it decides what is safe to decide and records the decision under Assumptions."],
    where: ["pipeline/grooming/refine.ts", "pipeline/grooming/refine-jobs.ts", "pipeline/grooming/field-plan.ts"],
  },
  {
    id: "epic-planner", name: "Epic planner", group: "assistant", access: "Reads a document; creates stories in the tracker only when publishing is on.", how: "agent",
    purpose: "Turns a requirement document (a page, a deck, a spreadsheet, text) into a draft of stories for an epic, in the application's format.",
    trigger: "The create-stories label on an epic, the Epics screen, or npm run epic.",
    reads: "The epic's attachments and description, and the stories already under it.", produces: "A draft for a person to edit, and then stories under the epic.",
    guardrails: ["Everything it creates is labelled, so a pilot can be found and removed as one epic.", "A requirement that looks like it holds a secret is not sent to the agent when the policy forbids it.", "At most the policy's maximum number of stories."],
    where: ["features/epics/service.ts", "features/epics/from-epic.ts", "features/epics/publish.ts"],
  },
  {
    id: "pr-report", name: "Pull request review report", group: "assistant", phase: "pr_report", how: "mixed",
    purpose: "Reads a pull request and judges it against a profile (a standard change, a one-time script, a prototype, a hot path, security-sensitive), producing a report with findings.",
    trigger: "The Review PRs screen, or npm run pr-review.",
    reads: "The diff of someone else's pull request.", produces: "A report; with a person's say-so, comments on the pull request.",
    guardrails: ["A pull request is written by someone else, so reading it gets no network, no web and only read-only git commands.", "A second opinion from another engine is asked for only on request unless the installation turns it on."],
    where: ["features/pr-report/review.ts", "features/pr-report/profile.ts"],
  },
  {
    id: "data-guide", name: "Data guide", group: "assistant", access: "Read-only questions on the application's database, through a guarded query runner.", how: "mixed",
    purpose: "Answers questions about the application's data: what a field means, where it comes from, and live counts.",
    trigger: "The Data guide screen, or a Jira comment starting with ask data.",
    reads: "The data dictionary and, when configured, the database.", produces: "An answer with the query used and its counts.",
    guardrails: ["Only the collections and fields the policy lists; fields marked sensitive are refused anywhere in a path.", "Totals only unless rows are allowed; row and time limits; read preference secondary.", "No write operators."],
    where: ["features/data-guide/index.ts", "features/data-guide/query.ts"],
  },
  {
    id: "adhoc", name: "Ad hoc change", group: "assistant", access: "Edits code on one chosen branch, in its own copy.", how: "mixed",
    purpose: "Makes a small change straight on a branch (for example one used by a sandbox), asks for approval, pushes, and can deploy it.",
    trigger: "The Ad hoc screen, or a task with the adhoc-change label.",
    reads: "The request and the branch.", produces: "A diff for approval, a push, and optionally a deploy.",
    guardrails: ["Only branches the delivery settings list may be pushed.", "Nothing is pushed until a person on the approvers list approves.", "The commit starts with the Jira key."],
    where: ["features/adhoc/index.ts", "features/adhoc/jira.ts"],
  },
  {
    id: "ui-audit", name: "UI design audit", group: "assistant", access: "Edits style files in its own worktree; the diff is checked by code.", how: "mixed",
    purpose: "Finds what departs from the design system, fixes it on a branch of its own, runs the build and tests, and fixes again until they pass.",
    trigger: "The UI design audit screen, or a task with the ui-audit label.",
    reads: "The design system's tokens and recipes, and the interface's style files.", produces: "A branch, a report, before and after counts, and a pull request when a person approves.",
    guardrails: ["No library change, no functional change and no breaking change, checked on the diff: a file that breaks one is put back.", "Only the audit's own branch is ever pushed, never the one it started from.", "Files the tests leave behind are not part of the change."],
    where: ["features/ui-audit/index.ts", "features/ui-audit/gates.ts", "features/design-system/index.ts"],
  },
  {
    id: "roadmap", name: "Epic roadmap", group: "assistant", how: "script", access: "No agent. Reads the tracker and edits one comment and one panel.",
    purpose: "Draws an epic as a plan: progress, waves from the Blocks links, a timeline, the expected finish and what needs a person.",
    trigger: "The Roadmap screen; the roadmap label; an epic in a development status or with work in progress (only for epics made after it was switched on).",
    reads: "The epic's issues, their history and links.", produces: "A comment and a summary panel at the top of the epic's description, edited in place.",
    guardrails: ["Dates ahead are estimates and are labelled so.", "Only the one panel is replaced; the rest of the description is untouched.", "Epics that existed before it was switched on are left alone."],
    where: ["features/roadmap/model.ts", "features/roadmap/index.ts", "features/roadmap/report.ts"],
  },
  {
    id: "intake", name: "Jira intake", group: "assistant", how: "script", access: "No agent. Polls Jira and starts runs.",
    purpose: "Finds the stories that are waiting (by status or label), checks them, and starts the right run; keeps the story's comment and fields up to date.",
    trigger: "Polling and webhooks, while the server runs.",
    reads: "Jira statuses, labels and comments.", produces: "Runs, comments, status moves and field values.",
    guardrails: ["A webhook is never trusted: the tracker is asked for the status.", "An approver list decides who may approve a push or a deploy.", "Readiness comes last of the cheap checks, so a story already refused never pays for an agent session."],
    where: ["pipeline/intake/intake.ts", "pipeline/intake/settings.ts"],
  },
];

export interface AboutEngine {
  id: string;
  name: string;
  library: string;
  purpose: string;
  notes: string[];
  where: string[];
}

export const engines: AboutEngine[] = [
  {
    id: "claude", name: "Claude Agent SDK", library: "@anthropic-ai/claude-agent-sdk",
    purpose: "Runs a Claude agent session in a folder, with tools, and returns its result and usage.",
    notes: ["The tools a session gets are an allow-list: read tools always, editing tools only for a phase that may change code, and a narrower list again for reading a pull request.", "Permission mode is dontAsk: a tool that is not listed is refused, because nobody is there to approve a prompt.", "The model comes from CLAUDE_MODEL and the effort from CLAUDE_EFFORT or a run's own setting.", "The environment holds exactly one Claude credential, so an empty key cannot shadow the subscription."],
    where: ["connectors/engines/claude.ts"],
  },
  {
    id: "cursor", name: "Cursor agents (cloud and local)", library: "@cursor/sdk",
    purpose: "The same work through a Cursor cloud agent, or a Cursor agent running on this machine.",
    notes: ["Chosen by the account's engine. A cloud agent clones the repositories itself, so a run is limited to the repositories it can clone."],
    where: ["connectors/engines/cursor-cloud.ts", "connectors/engines/cursor-local.ts"],
  },
  {
    id: "masking", name: "Masking layer", library: "(own code)",
    purpose: "Wraps every engine: each prompt and follow-up is checked, and personal and secret values are replaced by stand-ins before the text reaches a model provider.",
    notes: ["Applied once, around the engines, so nothing reaches an agent without passing it.", "Counts are kept per piece of work, never the values."],
    where: ["connectors/engines/masking.ts", "platform/privacy/masker.ts"],
  },
  {
    id: "recording", name: "Usage recording", library: "(own code)",
    purpose: "Records each finished call against its account and the story it was for, so cost can be seen by account, kind of work and story.",
    notes: ["Never changes what the agent returns and never fails a run."],
    where: ["connectors/engines/recording.ts", "platform/usage/store.ts"],
  },
];

export interface AboutIntegration {
  id: string;
  name: string;
  purpose: string;
  how: string;
  where: string[];
}

export const integrations: AboutIntegration[] = [
  { id: "jira", name: "Jira Cloud", purpose: "Stories, sub-tasks, comments, fields, labels, links, status moves.", how: "REST API through the agent's own client (no Jira library). Comments and descriptions are written in Jira's document format, converted from a small markdown dialect.", where: ["connectors/trackers/jira/client.ts", "connectors/trackers/jira/markdown.ts"] },
  { id: "scm", name: "Bitbucket, GitHub, GitLab, CodeCommit", purpose: "Branches, pull requests, merges, review comments.", how: "REST APIs through own clients; CodeCommit uses the AWS SDK, loaded only when that provider is chosen.", where: ["connectors/scm/index.ts", "connectors/scm/bitbucket.ts"] },
  { id: "jenkins", name: "Jenkins", purpose: "Builds and deploys a branch to an environment, and waits for the result.", how: "Jenkins' HTTP API with the credentials in the environment.", where: ["connectors/jenkins/client.ts"] },
  { id: "logs", name: "Datadog and CloudWatch Logs", purpose: "Evidence for bug investigation.", how: "Datadog over its REST API; CloudWatch through the AWS SDK, loaded on demand.", where: ["connectors/logs/datadog.ts", "connectors/logs/cloudwatch.ts"] },
  { id: "aws", name: "AWS (read-only inspector)", purpose: "Live Cognito user pool and app client settings, and CloudTrail events, as evidence for stories and bugs that talk about them.", how: "The orchestrator calls an allowlist of Describe, List and Lookup operations through the AWS SDK, loaded on demand, with each environment's own read-only key. The agent gets a masked summary and never holds the keys.", where: ["connectors/aws/index.ts", "connectors/aws/client.ts", "pipeline/stages/aws-evidence.ts"] },
  { id: "ledger", name: "Hedera (delivery receipts)", purpose: "Lets someone outside the company check that the record of a finished run was not changed. Off unless agent.yaml turns it on.", how: "Only a fingerprint of the receipt is published, to a Hedera Consensus Service topic, through the Hedera SDK loaded on demand. Verifying reads the public mirror node over HTTP. The agent never holds the key.", where: ["connectors/ledger/hedera.ts", "pipeline/receipts/index.ts", "pipeline/receipts/verify.ts"] },
  { id: "chat", name: "WhatsApp and Microsoft Teams", purpose: "Alerts, a morning summary, and commands from an allowed person.", how: "Meta's Graph API for WhatsApp (voice notes can be transcribed with OpenAI, only when configured) and the Bot Framework for Teams, with the token verified by this code.", where: ["interfaces/chat/bot.ts", "interfaces/whatsapp/inbound.ts", "platform/teams/auth.ts"] },
  { id: "sso", name: "Single sign-on", purpose: "Who may open the console.", how: "SAML, through @node-saml/node-saml; otherwise an access token.", where: ["platform/auth/index.ts"] },
  { id: "stores", name: "History, usage and settings stores", purpose: "Where run history, usage and people's settings are kept.", how: "Files by default; MongoDB or PostgreSQL when configured, with the driver loaded on demand.", where: ["platform/history/mongodb.ts", "platform/usage/store.ts", "platform/usersettings/store.ts"] },
  { id: "tests", name: "The application's test suites", purpose: "Unit, integration and browser (Playwright) tests the agent runs and reads.", how: "Commands named in the application's testing.yaml, run by the orchestrator in an isolated stack; the agent does not run its own result.", where: ["pipeline/integration/runner.ts", "pipeline/testing/related.ts"] },
];

export interface AboutLibrary {
  name: string;
  /** backend or ui, and whether it is needed to run, only on demand, or only to build. */
  area: "backend" | "ui";
  kind: "runtime" | "on demand" | "build";
  purpose: string;
}

/** What each package is for. A test checks that every package in the two package.json files is described here. */
export const libraries: Record<string, { kind: AboutLibrary["kind"]; purpose: string }> = {
  "@anthropic-ai/claude-agent-sdk": { kind: "runtime", purpose: "Runs Claude agent sessions." },
  "@cursor/sdk": { kind: "runtime", purpose: "Runs Cursor cloud and local agents." },
  "@node-saml/node-saml": { kind: "runtime", purpose: "SAML single sign-on for the console." },
  yaml: { kind: "runtime", purpose: "Reads the YAML configuration files (agent.yaml, an application's application.yaml, policy.yaml, testing.yaml)." },
  kafkajs: { kind: "runtime", purpose: "Kafka client for the console's Kafka page: topics, consumer groups, reading and sending messages." },
  ws: { kind: "runtime", purpose: "WebSocket client the Flow traces probes use to talk to a Node service's debugger." },
  mongodb: { kind: "on demand", purpose: "MongoDB for history, usage and settings, and for the Data guide's read-only queries. Installed only where used." },
  pg: { kind: "on demand", purpose: "PostgreSQL for history, usage and settings. Installed only where used." },
  "@aws-sdk/client-codecommit": { kind: "on demand", purpose: "AWS CodeCommit as the source control provider." },
  "@aws-sdk/client-cloudwatch-logs": { kind: "on demand", purpose: "CloudWatch Logs as a log source for bug investigation." },
  "@aws-sdk/client-cognito-identity-provider": { kind: "on demand", purpose: "Reads Cognito user pools and app clients for the read-only AWS inspector." },
  "@hiero-ledger/sdk": { kind: "on demand", purpose: "Publishes delivery receipts to a Hedera topic, when receipts are on." },
  "@aws-sdk/client-cloudtrail": { kind: "on demand", purpose: "Looks up CloudTrail events for the read-only AWS inspector." },
  typescript: { kind: "build", purpose: "The language, and type checking." },
  tsx: { kind: "build", purpose: "Runs the TypeScript directly in development and for the commands." },
  "@types/ws": { kind: "build", purpose: "Type definitions for ws." },
  "@types/node": { kind: "build", purpose: "Type definitions for Node.js." },
  react: { kind: "runtime", purpose: "The console's interface." },
  "react-dom": { kind: "runtime", purpose: "Draws the console in the browser." },
  "@fontsource/ibm-plex-sans": { kind: "runtime", purpose: "The console's text font, served with the app." },
  "@fontsource/ibm-plex-mono": { kind: "runtime", purpose: "The console's code font, served with the app." },
  vite: { kind: "build", purpose: "Builds and serves the console." },
  "@vitejs/plugin-react": { kind: "build", purpose: "React support in the build." },
  tailwindcss: { kind: "build", purpose: "The console's styling." },
  "@tailwindcss/vite": { kind: "build", purpose: "Tailwind in the build." },
  "@types/react": { kind: "build", purpose: "Type definitions for React." },
  "@types/react-dom": { kind: "build", purpose: "Type definitions for React DOM." },
};

/** Packages the backend loads only when a feature needs them, so they are not in its package.json. */
export const onDemand = ["mongodb", "pg", "@aws-sdk/client-codecommit", "@aws-sdk/client-cloudwatch-logs", "@aws-sdk/client-cognito-identity-provider", "@aws-sdk/client-cloudtrail", "@hiero-ledger/sdk"];

export const layers: Array<{ id: string; name: string; purpose: string; where: string }> = [
  { id: "interfaces", name: "Interfaces", purpose: "How people and other systems reach the agent: the console server and its API, the command line, WhatsApp, Teams.", where: "interfaces/" },
  { id: "features", name: "Features", purpose: "Whole capabilities with their own screen or label: epics, ad hoc, data guide, UI audit, roadmap, PR review.", where: "features/" },
  { id: "pipeline", name: "Pipeline", purpose: "A story's run: intake from Jira, the stages, grooming, testing, delivery, evidence.", where: "pipeline/" },
  { id: "connectors", name: "Connectors", purpose: "The outside: the AI engines, Jira, source control, Jenkins, logs, read-only AWS.", where: "connectors/" },
  { id: "platform", name: "Platform", purpose: "What everything shares: configuration, policy, security and masking, the work queue, workspaces, history, usage, notifications.", where: "platform/" },
];

export const principles: string[] = [
  "The orchestrator is ordinary code. An agent does one bounded piece of judgement or writing at a time, and code decides what happens next.",
  "Claims are checked by code, not taken from an agent: the diff is read for guardrails, the test suites are run by the orchestrator, and a pull request is opened by code.",
  "Layers only depend downwards (interfaces, features, pipeline, connectors, platform). A test enforces it.",
  "Anything that changes the outside world (a push, a merge, a deploy) can wait for a person; a label can add an approval and never remove one.",
  "Sensitive data is masked before it reaches a model, once, around every engine.",
  "At most a fixed number of agent sessions run at once (work.max_concurrent); the rest wait in a queue that shows on the All tasks board.",
  "No web framework, no database server and no LLM orchestration framework is needed to run it: the HTTP server is Node's own, state is files by default, and the stages are plain TypeScript.",
];
