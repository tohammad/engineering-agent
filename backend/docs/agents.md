# What the engineering agent is made of

Generated from `backend/src/features/about/catalog.ts` and the package.json files, and shown on the console's **How it works** screen. Edit the catalogue, not this file; a test fails when they differ.

## Principles

- The orchestrator is ordinary code. An agent does one bounded piece of judgement or writing at a time, and code decides what happens next.
- Claims are checked by code, not taken from an agent: the diff is read for guardrails, the test suites are run by the orchestrator, and a pull request is opened by code.
- Layers only depend downwards (interfaces, features, pipeline, connectors, platform). A test enforces it.
- Anything that changes the outside world (a push, a merge, a deploy) can wait for a person; a label can add an approval and never remove one.
- Sensitive data is masked before it reaches a model, once, around every engine.
- At most a fixed number of agent sessions run at once (work.max_concurrent); the rest wait in a queue that shows on the All tasks board.
- No web framework, no database server and no LLM orchestration framework is needed to run it: the HTTP server is Node's own, state is files by default, and the stages are plain TypeScript.

## Layers

| Layer | Folder | What it is for |
|---|---|---|
| Interfaces | `interfaces/` | How people and other systems reach the agent: the console server and its API, the command line, WhatsApp, Teams. |
| Features | `features/` | Whole capabilities with their own screen or label: epics, ad hoc, data guide, UI audit, roadmap, PR review. |
| Pipeline | `pipeline/` | A story's run: intake from Jira, the stages, grooming, testing, delivery, evidence. |
| Connectors | `connectors/` | The outside: the AI engines, Jira, source control, Jenkins, logs, read-only AWS. |
| Platform | `platform/` | What everything shares: configuration, policy, security and masking, the work queue, workspaces, history, usage, notifications. |

## A story's run, stage by stage

story_writing (read-only) → bug_investigation (read-only) → impact_analysis (read-only) → gate_implementation → test_design (read-only) → development → developer_testing → integration_testing → test_kit → gate_pr → pull_request → pr_review (read-only) → gate_merge → merge → gate_deploy → deploy → deploy_tests → tracker_closeout

## Stage agents

### Story writer

Writes the story in the application's own format before any code is touched, when a run starts from a brief and not from a ready story.

- **How:** an AI session
- **Access:** Read-only: it is given no editing tools.
- **Starts:** A run asked to write the story first.
- **Reads:** The brief, the application's story template and its ticket rules.
- **Produces:** A story (user story, why it matters, context, acceptance criteria, out of scope) for a person to read.
- **Guardrails:** Read-only: it has no editing tools. A secret in the brief is masked or the run is stopped, by the application's security policy.
- **Code:** `pipeline/core/stories.ts`

### Investigator

Finds the root cause of a bug without changing anything, and says how sure it is.

- **How:** an AI session
- **Access:** Read-only: it is given no editing tools.
- **Starts:** A bug run in investigate mode, or a story with the investigate-bug label.
- **Reads:** The bug, the code, logs when the application has a log source, and live AWS settings when the bug talks about them and the application has aws.yaml.
- **Produces:** A root cause report with a confidence level, and a comment on the bug.
- **Guardrails:** Read-only. No target branch is needed: it opens no pull request.
- **Code:** `pipeline/stages/investigator.ts`

### Planner

Reads the story and the code and writes the impact analysis, with one sub-task for each change a repository needs.

- **How:** an AI session
- **Access:** Read-only: it is given no editing tools.
- **Starts:** The first stage of a story's run.
- **Reads:** The story, the repositories' code, the application's instructions, and live AWS settings (read-only, masked) when the story talks about them.
- **Produces:** The impact analysis file and the sub-tasks in the tracker.
- **Guardrails:** Read-only. A thin analysis is sent back once for a full rewrite against the template.
- **Code:** `pipeline/stages/planner.ts`

### Test designer

Turns each acceptance criterion into test cases (positive and negative, the level to automate each at, the data each needs) and lists the existing tests the change could break.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Read-only: it is given no editing tools.
- **Starts:** Runs with test design on (the qa, controlled and full-qa labels).
- **Reads:** The story's acceptance criteria and the application's test scenarios.
- **Produces:** A test plan. A criterion with no negative case is asked for once more, then reported as a gap.
- **Guardrails:** Read-only. The plan is checked by code, not trusted.
- **Code:** `pipeline/stages/test-design.ts`

### Coder

Implements the story on a branch and adds unit tests for the logic it changes.

- **How:** an AI session
- **Access:** Can edit files, in the run's own worktree.
- **Starts:** After the impact analysis, when the implementation gate allows it.
- **Reads:** The story, the impact analysis, the repositories.
- **Produces:** Commits on the run's own branch, in its own worktree.
- **Guardrails:** Works in a worktree of its own, never the main checkout. A commit message must start with the Jira key. Secrets and personal data are masked before the prompt leaves the machine.
- **Code:** `pipeline/stages/coder.ts`, `platform/workspace/worktrees.ts`

### Developer tester

Runs the unit tests, build, lint and relevant checks of every changed repository and records the results.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Can edit files, in the run's own worktree.
- **Starts:** After the code is written.
- **Reads:** The changed files and the application's testing settings.
- **Produces:** Results kept with the run, and a report on the story.
- **Guardrails:** Only the tests related to the change run by default. A failure that also fails on the base branch is reported, not blamed on the change.
- **Code:** `pipeline/stages/tester.ts`

### Integration tester

Adds Playwright and integration tests, runs every suite itself, and sends failures back to the coder for a limited number of fix attempts.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Can edit files, in the run's own worktree.
- **Starts:** After developer testing, when the run's profile includes it.
- **Reads:** The suites in the application's testing.yaml, and the services they need.
- **Produces:** Suite results, evidence for each acceptance criterion, a report.
- **Guardrails:** The suites are run by the orchestrator, so a result is evidence and not the agent's word. Services start on isolated ports and a test database, under a lock so two runs do not collide.
- **Code:** `pipeline/stages/tester.ts`, `pipeline/integration/runner.ts`

### Test kit writer

Writes the story's test kit (the messages to send and the log lines that prove each step), runs it on the local services, and puts the results in the pull request.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Can edit files, in the run's own worktree.
- **Starts:** After the tests, when the run includes the Test kit step.
- **Reads:** The branch's diff, the application's services, Kafka topics and log services.
- **Produces:** test-kits/<KEY>.yaml in the application's folder, local results, a results table in the pull request.
- **Guardrails:** The kit is checked by the same parser the Test kits page uses before it is saved. It runs only on this machine's own services, never sends to a cluster that asks for a typed confirmation, and is skipped when the run works in its own worktree.
- **Code:** `pipeline/stages/test-kit.ts`, `pipeline/test-kits/runner.ts`

### Pull request writer

The coder pushes the branch and writes the description; the orchestrator opens one pull request for each changed repository.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Can edit files, in the run's own worktree.
- **Starts:** After the tests, when the pull request gate allows it.
- **Reads:** The diff, the story, the evidence.
- **Produces:** Pull requests into each repository's base branch (or the story's Target branch).
- **Guardrails:** A pull request is opened by code, with the source control tool's own credentials. The base branch is the repository's own base_branch unless the story names another.
- **Code:** `pipeline/stages/pull-request.ts`, `platform/workspace/bases.ts`

### Reviewer

A fresh session, with editing off, checks the diff against the story and the application's rules. Can be asked for a second opinion from another engine.

- **How:** an AI session
- **Access:** Read-only: it is given no editing tools.
- **Starts:** After the pull request, at the review level the run chose (off, mild, strict).
- **Reads:** The diff and the story.
- **Produces:** Findings, a pass or block, and fix rounds for the coder.
- **Guardrails:** Read-only, and in a new session so it does not share the coder's assumptions. A block sends the findings back to the coder, up to a limit.
- **Code:** `pipeline/stages/reviewer.ts`

### Release controller

Merges a pull request once the review and the build checks allow it, then checks the environment's policy and calls Jenkins to deploy.

- **How:** code only, no AI
- **Access:** No agent. Merges and deploys through the source control tool and Jenkins.
- **Starts:** After review, when the merge and deploy gates allow it. Many stories are labelled no-deploy.
- **Reads:** The review result, branch policy, the environment's rules.
- **Produces:** A merge, a Jenkins build and its result.
- **Guardrails:** Nothing is merged unless the review passed. An environment can require a person's approval, and a label can add one but never remove one. A branch must be on the environment's allowed list.
- **Code:** `pipeline/stages/releaser.ts`, `pipeline/delivery/deploy.ts`, `connectors/jenkins/client.ts`

### Deploy tester

Runs the environment's chosen suites against the branch that was just deployed, before it is merged, and may fix a failure and deploy again.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Can edit files, in the run's own worktree.
- **Starts:** After a deploy, when the environment names test suites.
- **Reads:** The deployed environment's address and the suites.
- **Produces:** A report; with fix attempts, another deploy.
- **Guardrails:** Fix attempts are limited. Without them a failure stops the run with the report.
- **Code:** `pipeline/stages/deploy-tests.ts`

### Close-out

Writes the release notes and the evidence report, moves the story's status, comments the result and stamps the end date.

- **How:** code only, no AI
- **Access:** No agent. Writes to the tracker.
- **Starts:** The last stage of a run.
- **Reads:** The run's state.
- **Produces:** An evidence report, a Jira comment, the End Date field.
- **Guardrails:** The report is written even when tracker updates are off. A tracker problem is logged and never undoes a finished run.
- **Code:** `pipeline/stages/closeout.ts`, `pipeline/grooming/dates.ts`

## Assistants and services

### Readiness check (grooming)

Decides whether a story is ready to build. Code checks the format (sections, acceptance criteria, vague words, a branch); an agent reads for ambiguities.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Read-only: it is given no editing tools.
- **Starts:** A story moved to AI Implementation; the console; npm run groom.
- **Reads:** The story and the application's ticket rules.
- **Produces:** A score out of 100, the story's rating, and questions. A story that is not ready is returned to Needs Info with the questions.
- **Guardrails:** Read-only. The agent's questions can lower the score only when the installation lets them block. It never decides who may see or change data, permissions, payments or deletions: those stay questions for a person.
- **Code:** `pipeline/grooming/groom.ts`, `pipeline/intake/intake.ts`

### Refine story

Rewrites a story in the application's format, asks the questions it cannot answer, and fills the tracker fields (size, points, rating, vertical, components).

- **How:** code does the checks, an AI session does the judgement
- **Access:** Reads the code; changes a story's text only after the agent's rewrite is applied.
- **Starts:** The refine-story label, or the Refine story screen.
- **Reads:** The story, the code it names, the application's field plan.
- **Produces:** A rewritten story, a list of questions, and field values with the reason for each.
- **Guardrails:** Only an empty field is ever filled. A value the tracker does not offer is left out. With auto-answer on it decides what is safe to decide and records the decision under Assumptions.
- **Code:** `pipeline/grooming/refine.ts`, `pipeline/grooming/refine-jobs.ts`, `pipeline/grooming/field-plan.ts`

### Epic planner

Turns a requirement document (a page, a deck, a spreadsheet, text) into a draft of stories for an epic, in the application's format.

- **How:** an AI session
- **Access:** Reads a document; creates stories in the tracker only when publishing is on.
- **Starts:** The create-stories label on an epic, the Epics screen, or npm run epic.
- **Reads:** The epic's attachments and description, and the stories already under it.
- **Produces:** A draft for a person to edit, and then stories under the epic.
- **Guardrails:** Everything it creates is labelled, so a pilot can be found and removed as one epic. A requirement that looks like it holds a secret is not sent to the agent when the policy forbids it. At most the policy's maximum number of stories.
- **Code:** `features/epics/service.ts`, `features/epics/from-epic.ts`, `features/epics/publish.ts`

### Pull request review report

Reads a pull request and judges it against a profile (a standard change, a one-time script, a prototype, a hot path, security-sensitive), producing a report with findings.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Read-only, with no network and only read-only git commands.
- **Starts:** The Review PRs screen, or npm run pr-review.
- **Reads:** The diff of someone else's pull request.
- **Produces:** A report; with a person's say-so, comments on the pull request.
- **Guardrails:** A pull request is written by someone else, so reading it gets no network, no web and only read-only git commands. A second opinion from another engine is asked for only on request unless the installation turns it on.
- **Code:** `features/pr-report/review.ts`, `features/pr-report/profile.ts`

### Data guide

Answers questions about the application's data: what a field means, where it comes from, and live counts.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Read-only questions on the application's database, through a guarded query runner.
- **Starts:** The Data guide screen, or a Jira comment starting with ask data.
- **Reads:** The data dictionary and, when configured, the database.
- **Produces:** An answer with the query used and its counts.
- **Guardrails:** Only the collections and fields the policy lists; fields marked sensitive are refused anywhere in a path. Totals only unless rows are allowed; row and time limits; read preference secondary. No write operators.
- **Code:** `features/data-guide/index.ts`, `features/data-guide/query.ts`

### Ad hoc change

Makes a small change straight on a branch (for example one used by a sandbox), asks for approval, pushes, and can deploy it.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Edits code on one chosen branch, in its own copy.
- **Starts:** The Ad hoc screen, or a task with the adhoc-change label.
- **Reads:** The request and the branch.
- **Produces:** A diff for approval, a push, and optionally a deploy.
- **Guardrails:** Only branches the delivery settings list may be pushed. Nothing is pushed until a person on the approvers list approves. The commit starts with the Jira key.
- **Code:** `features/adhoc/index.ts`, `features/adhoc/jira.ts`

### UI design audit

Finds what departs from the design system, fixes it on a branch of its own, runs the build and tests, and fixes again until they pass.

- **How:** code does the checks, an AI session does the judgement
- **Access:** Edits style files in its own worktree; the diff is checked by code.
- **Starts:** The UI design audit screen, or a task with the ui-audit label.
- **Reads:** The design system's tokens and recipes, and the interface's style files.
- **Produces:** A branch, a report, before and after counts, and a pull request when a person approves.
- **Guardrails:** No library change, no functional change and no breaking change, checked on the diff: a file that breaks one is put back. Only the audit's own branch is ever pushed, never the one it started from. Files the tests leave behind are not part of the change.
- **Code:** `features/ui-audit/index.ts`, `features/ui-audit/gates.ts`, `features/design-system/index.ts`

### Epic roadmap

Draws an epic as a plan: progress, waves from the Blocks links, a timeline, the expected finish and what needs a person.

- **How:** code only, no AI
- **Access:** No agent. Reads the tracker and edits one comment and one panel.
- **Starts:** The Roadmap screen; the roadmap label; an epic in a development status or with work in progress (only for epics made after it was switched on).
- **Reads:** The epic's issues, their history and links.
- **Produces:** A comment and a summary panel at the top of the epic's description, edited in place.
- **Guardrails:** Dates ahead are estimates and are labelled so. Only the one panel is replaced; the rest of the description is untouched. Epics that existed before it was switched on are left alone.
- **Code:** `features/roadmap/model.ts`, `features/roadmap/index.ts`, `features/roadmap/report.ts`

### Jira intake

Finds the stories that are waiting (by status or label), checks them, and starts the right run; keeps the story's comment and fields up to date.

- **How:** code only, no AI
- **Access:** No agent. Polls Jira and starts runs.
- **Starts:** Polling and webhooks, while the server runs.
- **Reads:** Jira statuses, labels and comments.
- **Produces:** Runs, comments, status moves and field values.
- **Guardrails:** A webhook is never trusted: the tracker is asked for the status. An approver list decides who may approve a push or a deploy. Readiness comes last of the cheap checks, so a story already refused never pays for an agent session.
- **Code:** `pipeline/intake/intake.ts`, `pipeline/intake/settings.ts`

## AI engines

### Claude Agent SDK

Runs a Claude agent session in a folder, with tools, and returns its result and usage. Library: `@anthropic-ai/claude-agent-sdk`.

- The tools a session gets are an allow-list: read tools always, editing tools only for a phase that may change code, and a narrower list again for reading a pull request.
- Permission mode is dontAsk: a tool that is not listed is refused, because nobody is there to approve a prompt.
- The model comes from CLAUDE_MODEL and the effort from CLAUDE_EFFORT or a run's own setting.
- The environment holds exactly one Claude credential, so an empty key cannot shadow the subscription.

Code: `connectors/engines/claude.ts`

### Cursor agents (cloud and local)

The same work through a Cursor cloud agent, or a Cursor agent running on this machine. Library: `@cursor/sdk`.

- Chosen by the account's engine. A cloud agent clones the repositories itself, so a run is limited to the repositories it can clone.

Code: `connectors/engines/cursor-cloud.ts`, `connectors/engines/cursor-local.ts`

### Masking layer

Wraps every engine: each prompt and follow-up is checked, and personal and secret values are replaced by stand-ins before the text reaches a model provider. Library: `(own code)`.

- Applied once, around the engines, so nothing reaches an agent without passing it.
- Counts are kept per piece of work, never the values.

Code: `connectors/engines/masking.ts`, `platform/privacy/masker.ts`

### Usage recording

Records each finished call against its account and the story it was for, so cost can be seen by account, kind of work and story. Library: `(own code)`.

- Never changes what the agent returns and never fails a run.

Code: `connectors/engines/recording.ts`, `platform/usage/store.ts`

## Outside systems

| System | For | How it is reached |
|---|---|---|
| Jira Cloud | Stories, sub-tasks, comments, fields, labels, links, status moves. | REST API through the agent's own client (no Jira library). Comments and descriptions are written in Jira's document format, converted from a small markdown dialect. |
| Bitbucket, GitHub, GitLab, CodeCommit | Branches, pull requests, merges, review comments. | REST APIs through own clients; CodeCommit uses the AWS SDK, loaded only when that provider is chosen. |
| Jenkins | Builds and deploys a branch to an environment, and waits for the result. | Jenkins' HTTP API with the credentials in the environment. |
| Datadog and CloudWatch Logs | Evidence for bug investigation. | Datadog over its REST API; CloudWatch through the AWS SDK, loaded on demand. |
| AWS (read-only inspector) | Live Cognito user pool and app client settings, and CloudTrail events, as evidence for stories and bugs that talk about them. | The orchestrator calls an allowlist of Describe, List and Lookup operations through the AWS SDK, loaded on demand, with each environment's own read-only key. The agent gets a masked summary and never holds the keys. |
| Hedera (delivery receipts) | Lets someone outside the company check that the record of a finished run was not changed. Off unless agent.yaml turns it on. | Only a fingerprint of the receipt is published, to a Hedera Consensus Service topic, through the Hedera SDK loaded on demand. Verifying reads the public mirror node over HTTP. The agent never holds the key. |
| WhatsApp and Microsoft Teams | Alerts, a morning summary, and commands from an allowed person. | Meta's Graph API for WhatsApp (voice notes can be transcribed with OpenAI, only when configured) and the Bot Framework for Teams, with the token verified by this code. |
| Single sign-on | Who may open the console. | SAML, through @node-saml/node-saml; otherwise an access token. |
| History, usage and settings stores | Where run history, usage and people's settings are kept. | Files by default; MongoDB or PostgreSQL when configured, with the driver loaded on demand. |
| The application's test suites | Unit, integration and browser (Playwright) tests the agent runs and reads. | Commands named in the application's testing.yaml, run by the orchestrator in an isolated stack; the agent does not run its own result. |

## External libraries

| Package | Where | Kind | Version | For |
|---|---|---|---|---|
| `@anthropic-ai/claude-agent-sdk` | backend | runtime | ^0.3.291 | Runs Claude agent sessions. |
| `@cursor/sdk` | backend | runtime | ^1.0.18 | Runs Cursor cloud and local agents. |
| `@node-saml/node-saml` | backend | runtime | 5.2.0 | SAML single sign-on for the console. |
| `kafkajs` | backend | runtime | ^2.2.4 | Kafka client for the console's Kafka page: topics, consumer groups, reading and sending messages. |
| `ws` | backend | runtime | ^8.23.0 | WebSocket client the Flow traces probes use to talk to a Node service's debugger. |
| `yaml` | backend | runtime | ^2.8.1 | Reads the YAML configuration files (agent.yaml, an application's application.yaml, policy.yaml, testing.yaml). |
| `@aws-sdk/client-cloudtrail` | backend | on demand | on demand | Looks up CloudTrail events for the read-only AWS inspector. |
| `@aws-sdk/client-cloudwatch-logs` | backend | on demand | on demand | CloudWatch Logs as a log source for bug investigation. |
| `@aws-sdk/client-codecommit` | backend | on demand | on demand | AWS CodeCommit as the source control provider. |
| `@aws-sdk/client-cognito-identity-provider` | backend | on demand | on demand | Reads Cognito user pools and app clients for the read-only AWS inspector. |
| `@hiero-ledger/sdk` | backend | on demand | on demand | Publishes delivery receipts to a Hedera topic, when receipts are on. |
| `mongodb` | backend | on demand | on demand | MongoDB for history, usage and settings, and for the Data guide's read-only queries. Installed only where used. |
| `pg` | backend | on demand | on demand | PostgreSQL for history, usage and settings. Installed only where used. |
| `@types/node` | backend | build | ^22.15.21 | Type definitions for Node.js. |
| `@types/ws` | backend | build | ^8.18.2 | Type definitions for ws. |
| `tsx` | backend | build | ^4.20.3 | Runs the TypeScript directly in development and for the commands. |
| `typescript` | backend | build | ^5.8.3 | The language, and type checking. |
| `@fontsource/ibm-plex-mono` | ui | runtime | ^5.3.0 | The console's code font, served with the app. |
| `@fontsource/ibm-plex-sans` | ui | runtime | ^5.3.0 | The console's text font, served with the app. |
| `react` | ui | runtime | ^19.1.0 | The console's interface. |
| `react-dom` | ui | runtime | ^19.1.0 | Draws the console in the browser. |
| `@tailwindcss/vite` | ui | build | ^4.3.3 | Tailwind in the build. |
| `@types/react` | ui | build | ^19.1.0 | Type definitions for React. |
| `@types/react-dom` | ui | build | ^19.1.0 | Type definitions for React DOM. |
| `@vitejs/plugin-react` | ui | build | ^4.5.2 | React support in the build. |
| `tailwindcss` | ui | build | ^4.3.3 | The console's styling. |
| `typescript` | ui | build | ^5.8.3 | The language, and type checking. |
| `vite` | ui | build | ^6.3.5 | Builds and serves the console. |

