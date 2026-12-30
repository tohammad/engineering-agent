# Architecture

## Flow

```text
Requirement
    |
    v
Story draft (outputs/stories/<id>/STORY.md)
    |
    +-- publish --> tracker story (PROJECT-123)
    |
    v
Orchestrator  --  config/applications/<id>  (selected by project key, or by --app when the story is local)
    |
    +-- issue tracker   trackers/   Jira
    +-- source control  scm/        Bitbucket | GitHub | GitLab | CodeCommit
    +-- agent engine    engines/    Cursor local | Cursor Cloud Agent | Claude Agent SDK
    |
    v
Impact analysis -> implementation and unit tests -> developer testing -> integration testing -> push -> pull request
    |
    v
Tracker subtasks, status, and comments
```

The orchestrator owns tracker subtasks, approval gates, and pull requests. The agent owns repository edits, test commands, commits, and the push. Every outside system sits behind an interface, so the orchestrator in `src/pipeline/core/` has no Jira, Bitbucket, or product names in it.

| Interface | File | Implementations |
|-----------|------|-----------------|
| `IssueTracker` | `src/connectors/trackers/types.ts` | `connectors/trackers/jira/client.ts` |
| `ScmProvider` | `src/connectors/scm/types.ts` | `connectors/scm/bitbucket.ts`, `connectors/scm/github.ts`, `connectors/scm/gitlab.ts`, `connectors/scm/codecommit.ts` |
| `AgentRunners` | `src/connectors/engines/index.ts` | `connectors/engines/cursor-local.ts`, `connectors/engines/cursor-cloud.ts`, `connectors/engines/claude.ts` |
| `RunHistoryStore` | `src/platform/history/types.ts` | `platform/history/postgres.ts`, `platform/history/mongodb.ts` |
## The console

The console is a chat-style single page: a left column and one working area, light and responsive (the column becomes a drawer on a phone, and it follows the system light or dark theme).

- **New task** is a home screen with one box and four chips under it. The chip says what the box does: **Start story** (story keys, started now with the settings of the full form, which "More options" opens), **Review a PR** (a pull request URL or `repository#123`), **Schedule** (story keys and a start time) and **Investigate logs** (a question, which opens the log search).
- **Several tasks at once.** Every task you start keeps running on the server. The left column lists them with a status dot (running, needs approval, stopped, completed) and you switch between them without losing any; the home screen shows the ones in progress. Pull request reviews run in the background the same way.
- **Schedule** starts stories later. `POST /api/schedules` takes the same request as `POST /api/runs` plus `at` (an ISO time, up to 90 days ahead); `GET /api/schedules` lists them and `DELETE /api/schedules?id=` cancels one that has not started. They are kept in `<state.dir>/schedules.json`, checked every 15 seconds, and a schedule is marked started before its run is asked for, so it cannot run twice. One missed while the server was down starts when it is back. A run that cannot start (a story key the tracker does not know, for example) is marked "Did not start" with the reason. Only stories that already exist in the tracker can be scheduled, and the saved audit trail says the run was `scheduled`.
- The full run form, the list of all tasks, and each task's detail (stages, tests, saved results, changes, output) are the same screens as before, opened from the left column.

## Where an application's context lives

The agent follows an application's rules from three places. Put each thing at the narrowest place that is true of it.

| What | Where | Who reads it |
|---|---|---|
| How one repository is built, tested, and written (layout, commands, naming, lint, commit format) | that repository's `CLAUDE.md` and `.claude/rules/`, with an `AGENTS.md` that points to it | The Claude agent loads them from the folder it works in. The Cursor reviewer reads `AGENTS.md` and `.cursor/rules`. They travel with the code and are reviewed in pull requests. They reach a run only once merged into the branch the run starts from. |
| Rules across the application's repositories (build order of shared libraries, Node version, compatibility, security) | `<config>/applications/<id>/instructions.md` | Added to every stage's prompt as APPLICATION RULES |
| Ticket formats: `templates/jira-story.md`, `jira-bug.md`, `jira-task.md`, and the impact analysis and developer testing templates | `<config>/applications/<id>/templates/` (the product's `templates/` is the fallback) | The grooming check, the author guide, the agent that writes a story, and the impact analysis |
| What the orchestrator enforces: repositories and their roles, conventions, suites, environments, Jenkins jobs, labels, Jira field names, issue types | `application.yaml` and `agent.yaml` | The orchestrator |
| Behaviour for every application | the product's `prompts/` and `templates/` | Every run. It names no application. |

**Ticket kinds.** A ticket is a story, a bug, or a task, by its Jira issue type (`intake.grooming.issue_types` in `agent.yaml` lists the names of bugs and tasks; any other type is a story). Each kind has its own template and its own readiness check:

- **Story**: acceptance criteria that can be tested.
- **Bug**: steps to reproduce, expected behavior, actual behavior (required), where it happens (advice), and acceptance criteria that say when it is fixed.
- **Task**: a "Done when" list. A "Definition of done" or "Completion criteria" heading counts the same.

A kind with no template of its own is written in the story format. `GET /api/story-guide?app=<id>&type=bug|task|story` returns the template and the guide for one kind. The skills a repository keeps under `.claude/skills/` are not used: the Claude agent's tool list does not include the Skill tool, so put that knowledge in `CLAUDE.md` or `.claude/rules/`.


## Choosing the application

1. The story's project key (`PROJ` in `PROJ-123`) is matched against `projects` in each enabled application.
2. When none matches, `routing_keywords` are matched against the story's project, summary, and description.
3. Several stories in one run must resolve to the same application.

The application supplies the repositories, the source control host, the default branch, the branch and commit conventions, and `instructions.md`. Nothing in the product names a particular application. Those names, repositories, and credentials live in that application's folder.

## Tools for a run

Before a story runs, the operator chooses the tools that run may use. The console lists them in three groups, and the command line uses `--tracker`, `--scm`, and `--database`.

| Group | Choices | Default |
|-------|---------|---------|
| Issue tracker | Jira, or no tracker updates | Jira, when a site URL is configured |
| Source control | Bitbucket, GitHub, GitLab, AWS CodeCommit | The provider in the application's `application.yaml` |
| Database | PostgreSQL, MongoDB, or none | None, unless `tools.database` names one |

A host or database that the application does not configure stays visible and cannot be selected. Add `applications/<id>/tools/<tool>.yaml` (starters are in `examples/tools/`) and restart the listener. Turning the tracker off still reads the story, and skips new issues, subtasks, comments, and status changes. A selected database is described to the agent by its driver and the environment variable that holds the connection string. The string itself is not sent.

Selecting a different source control host uses a tool file in that application's folder and rebuilds clone URLs from the repository names. Repository roles and instructions stay in the application folder.

## Log investigation

The console's Investigate tab reads CloudWatch Logs for one application and one environment (`dev`, `uat`, or `prod`). The application's `logs.yaml` names the region, the environment variables that hold the AWS key and secret, and each environment's log groups or a group-name prefix. The product does not store the key. Views keep errors, warnings, memory failures (out of memory, OOM, heap), or gateway timeouts (504 and upstream timeout). A text box narrows the lines further. Datadog is a provider name in that file and is not connected yet; it will use the same tab.

## Stages

0. Write a story, when the run starts from a requirement. The agent drafts the summary, description, and acceptance criteria and saves them under `outputs.stories`. `--publish` creates the tracker issue. Without it, later stages implement the local file and do not create tracker issues. `--from-story=<id>` starts those stages from a story that was already written.
1. Read the story and its subtasks from the tracker. A local story is read from its file instead.
2. Resolve the application, the source control host, and where the agent runs.
3. Create the impact analysis subtask when it is missing.
4. Impact analysis. The reply is checked against the template's numbered sections and sent back once for a full rewrite when it is thin. The analysis and per-repository subtasks are saved under `outputs` and copied to the tracker.
5. Create the development subtask when it is missing and the story has no per-repository subtasks.
6. Implementation and unit tests.
7. Create the developer testing subtask when it is missing.
8. Developer testing.
9. Create the integration testing subtask when it is missing.
10. Integration testing. The agent adds Playwright and integration tests for the acceptance criteria. The orchestrator starts the application's services, runs every suite, and sends failures back to the agent until they pass or `max_fix_attempts` runs out. Still-failing suites stop the run before the pull request unless `on_failure: continue`.
11. Push and pull request, after approval when that gate is on. With credentials the orchestrator opens one pull request per changed repository, or reuses the open one for that branch. Without them it logs a link to open it by hand.
12. Review, merge, and deploy, when the run asks for them (see below).
13. Tracker closeout: status and comments, when enabled.

`config/workflow.yaml` turns each stage on or off, and its `commands` define the `--only` modes. Subtasks titled as in `tracker.subtask_titles` are reused. Several stories run one after another by default, each on its own branch, and the next one waits if the current story stops for approval. `--parallel` starts them at the same time, each as its own run. That needs Cursor Cloud, because a local checkout cannot be used by more than one story at once. `--pr=one` keeps them together on one branch instead.

Gates stop the process and log the wait:

- `approve_before_implementation`
- `approve_before_pr` (on by default)

Continue with `--approve` for the next gate, or `--approve-all` for every remaining gate.

## The prompt

Each stage sends the agent one prompt built from:

1. `prompts/agent.md`, the rules every application shares.
2. The application's `instructions.md`, under APPLICATION RULES.
3. The stories, background stories, branch, and pull request scope.
4. The repositories with their roles, clone URLs, and local checkout paths.
5. Source control rules: the host, the branch, and the commit message convention.
6. Stage instructions, the impact analysis and developer testing templates, and the completion report format.

The agent ends each reply with a JSON completion report. The orchestrator reads changed repositories, pull request bodies, and test results from it.

## Where the agent runs

| Account engine | `execution: local`, or `--local` | `execution: cloud`, or `--cloud` |
|----------------|----------------------------------|----------------------------------|
| Cursor | Cursor SDK agent edits the checkouts in `workspace.root` | Cursor Cloud Agent clones the repositories. The host must be connected to the Cursor account. At most 20 repositories |
| Claude | Claude Agent SDK edits the checkouts in `workspace.root` | Not available |

In local mode the agent runs `git status` before switching branches. If a checkout has uncommitted work that is not the agent's, it stops instead of stashing or discarding that work.

The Claude engine runs with the Claude Code system prompt and the project `CLAUDE.md` files. It signs in with the account's API key (`ANTHROPIC_API_KEY`), or, when that is empty, with a Claude subscription token from `claude setup-token` in `CLAUDE_CODE_OAUTH_TOKEN`; the agent receives only the one it uses, and the run log names which. Its model is `CLAUDE_MODEL`, default `claude-opus-5-5`, and its effort is `CLAUDE_EFFORT`, default `high`. No one is present to approve a tool, so it runs with `permissionMode: dontAsk`. Impact analysis gets read, search, and Bash, without Edit or Write. Later stages also get Edit and Write.

## Run state

Each run is saved to `<state.dir>/<KEY>.json`, or `<KEY>+<KEY>.json` for a shared pull request. A re-run continues from the first unfinished stage, and resumes the agent run that was in progress when the process stopped. A saved run remembers its engine and where it ran. Switching either starts a new agent session. `--fresh` ignores the saved state.

## Run history

When `history.driver` is `postgres` or `mongodb`, each attempt is also written to that database. The file under `state.dir` remains the copy the orchestrator resumes from. The database row is the record to read later: the account id and email, the sign-in profile (API key or Claude subscription), start and finish times, the application, branch, and mode, a snapshot of each story (summary, description, and, for a story written here, the requirement and acceptance criteria), context stories, operator notes and tagged files, files changed, test results, subtasks, pull requests, and integration results. A resume after a gate is a new attempt of the same run key. `GET /api/history` lists these rows, and `?key=` returns one run. `history.driver: off` does not connect.

## Documents

| Document | Path |
|----------|------|
| Story | `<outputs.stories>/<draft-id>/STORY.md`, with `story.json` beside it |
| Impact analysis | `<outputs.impact_analysis>/IMPACT_ANALYSIS_<KEY>.md` |
| Subtasks | `<outputs.subtasks>/<KEY>/<KEY>_SUBTASKS.md` |
| Pull request description | `<outputs.pull_requests>/<branch>/<repository>/<branch>.md` |
| Integration report | `<outputs.integration_tests>/<KEY>/INTEGRATION_TESTS_<KEY>.md`, with each suite's output and Playwright HTML report beside it |

A short existing document is replaced. A detailed one is kept, and the new copy is written beside it with `.agent.md`. Every pull request description starts with one `## JIRA ID: <browse URL>` line per story.

`--skip-subtasks` writes the subtask document without creating tracker issues. `npm run publish-docs -- <KEY>` copies those files to the tracker later.


## Review, merge, and deploy

After the pull request, a run can review it, merge it, and deploy a branch to an environment through Jenkins. Each is off unless the run asks (`--review`, `--merge`, `--deploy`, or the console's "Review, merge, and deploy" section).

```text
pull request -> review -> [deploy first] -> merge -> [deploy] -> closeout
```

| Option | Values | Notes |
|--------|--------|-------|
| `--base=<branch>` | any branch | The branch the pull request targets. Already existed. |
| `--review=` | `mild`, `standard`, `strict` | A fresh agent session reads `git diff origin/<base>...origin/<branch>` with edit tools off and returns findings as json. Blocking severity: mild = blocker, standard = blocker and major, strict = blocker, major, and minor. |
| `--review-account=<id>` | an account in accounts.yaml | A second reviewer on another account, usually the other engine. Both read the same diff. Either one can block. |
| `--merge=` | `approval`, `auto` | `approval` stops at a gate and merges when you approve. `auto` merges when review and build checks pass. Bitbucket only for now. |
| `--merge-strategy=` | `merge`, `squash`, `fast-forward` | Default from `delivery.merge.strategy`. |
| `--deploy=<env>` | an id from `delivery.deploy.environments` | Starts the environment's Jenkins job(s) and waits for the build. |
| `--deploy-order=` | `after-merge` (default), `before-merge` | `before-merge` deploys and tests the feature branch first, so a broken change never lands on the base branch. |
| `--deploy-ref=` | `branch` (default), `base` | Deploy the feature branch, or the base branch that holds the merged change. |
| `--only=deploy --deploy=<env>` | | Deploys a branch that is already pushed. Changes no code. Runs as its own run, `KEY.deploy-<env>`, and starts a new build every time. |

When a review blocks, the findings go to the implementing agent's own session, which fixes them, runs the unit tests, commits, and pushes. The review then runs again, up to `delivery.review.max_rounds` rounds. Each round is posted as a comment on the pull request. If something still blocks, the run stops with the findings; fix them and resume, or choose a milder level. With `delivery.review.fix_after_last_round: true`, the agent fixes the last round's findings too and the run goes on without another review; merge and deploy still refuse a review that has not passed.

An environment with `require_approval: true` always stops at a deploy gate, even for a run that asked for full automation. Use it for UAT and production.

A merge refuses a pull request whose build checks failed, waits up to `delivery.merge.wait_for_checks_minutes` for checks still running, and treats a pull request that is already merged as done, so merging by hand and resuming works. Bitbucket's own merge checks (approvals, branch restrictions) still apply.

A deploy checks that the Jenkins job really has the branch parameter before it builds. A build that is still running when the run is resumed is followed, not started again. Credentials are only ever sent to the host in `delivery.deploy.jenkins.base_url`; a job URL on another host is refused.

Configure it in `applications/<id>/application.yaml` under `delivery:`. Put `JENKINS_USER` and `JENKINS_API_TOKEN` in `backend/.env`. Check the Jenkins side without building anything:

```bash
npm run jenkins -- check --app=<id>
```

| Interface | File | Implementations |
|-----------|------|-----------------|
| `Jenkins` | `src/connectors/jenkins/client.ts` | `createJenkins` |
| `ScmProvider.pullRequestStatus`, `mergePullRequest`, `commentOnPullRequest` | `src/connectors/scm/types.ts` | `connectors/scm/bitbucket.ts` |
## Only the tests related to the change

A suite can run just the tests that relate to what a story changed, instead of the whole suite. Add `related` to the suite in `application.yaml`:

```yaml
- name: api-unit
  repository: api
  command: npm test                      # the whole suite, used when the change is not known or touches shared files
  related:
    mode: tests                          # the orchestrator picks the test files
    command: TESTING=test npx mocha {tests} --exit
    sources: ["node/**"]                 # what counts as source, relative to the suite's folder
    tests: ["test/unit/**/*.spec.js"]
    full_when: ["package.json", "config/**", "test/utils/**"]   # a change here runs everything
- name: web-ui-unit
  repository: api
  dir: ui
  command: npm test -- --ci --verbose
  related:
    mode: files                          # the command finds related tests itself (Jest)
    command: npx craco test --no-watch --ci --verbose --passWithNoTests --findRelatedTests {files}
    sources: ["src/**"]
```

- **Which files changed** comes from `git diff origin/<base>` in the run's checkouts (committed, modified, and new files), relative to each repository, then to the suite's `dir`.
- **`mode: files`** hands the changed source files to the command as `{files}`; a changed test file is handed over too. Use it for runners that can find related tests themselves, such as Jest's `--findRelatedTests`.
- **`mode: tests`** is for runners that cannot, such as Mocha. The orchestrator lists the test files (`tests` globs) and picks those that were changed or that mention a changed module in a `require` or `import` path, by file name (an `index` file by its folder name). Their paths go into `{tests}`, quoted.
- **Nothing relates** to the change: the suite is skipped and listed as left out, with the reason in the log. **The change is not known**, or a `full_when` file changed: the whole `command` runs.
- A suite's `when` rules still apply first. The results record the command that actually ran, so a saved result shows which tests were run.
- This is a heuristic on names, not a dependency graph. A test that reaches a changed module only indirectly is not picked; `mode: files` with Jest is the more accurate of the two, and `full_when` is the safety valve for files everything depends on.

## Run profiles: how fast or careful a story runs

The console's Labels screen (`/api/labels`, built from the loaded configuration by `features/labels`) lists every label the agent reacts to, so a renamed label shows under its new name.

A story's labels can reshape its run. The labels are written in `agent.yaml` under `intake.label_args`: each label adds flags to the application's defaults. An installation can define labels such as these:

| Label | What the run does |
|---|---|
| *(none)* — **fast**, the default | Related tests only, test design and developer testing off, one Claude run at medium effort, AI review by both reviewers, no PR gate, deploy to sandbox |
| `urgent` | Effort low, mild review by one reviewer only, no impact analysis |
| `super-urgent` | The least: effort low, no review, no integration tests, no sub-tasks. Code, pull request, deploy |
| `controlled` | The most careful: effort high, test design and developer testing on, strict review by both reviewers, and a stop for approval before the pull request and before the deploy |
| `ui-e2e` | Adds the Playwright check of the web UI served from the run's branch (the UI is built first, about 2 minutes) |
| `deploy-<env>`, `approve-deploy`, `auto-approve-deploy`, `no-deploy` | Where it deploys and whether a person approves (see Intake) |

The flags behind the labels can also be given on the command line or by a console run:

- `--effort=low|medium|high|xhigh|max`: the coding agent's reasoning effort for this run only (the installation's `CLAUDE_EFFORT` otherwise).
- `--with=test-design,developer-testing`: switch a stage on. `--skip=` still wins over it.
- `--gate=implementation|pr|merge|deploy`: add an approval gate. A run can add a gate but never remove one the defaults require.
- `--with-suite=<name>` and `--skip-suite=<name>`: a suite marked `optional: true` in `integration_testing.suites` runs only when asked for; any suite can be left out.
- In `label_args`, an entry `"!--review-account"` takes a default flag out (one reviewer instead of two). A label may not set an approval flag, change the base branch, or remove a gate.

The run keeps its profile in `state.launch.profile`, so a resumed run is started with the same flags. Several profile labels on one story are applied in the order the story lists them, and a later flag replaces an earlier one of the same name, except flags that add up (`--skip`, `--gate`, `--with`, `--with-suite`, `--skip-suite`).

**Branch-served browser test.** `ui-e2e-isolated` (label `ui-e2e`) is an optional suite. It starts the monolith from the run's worktree on port 3100 against `shop_test`, builds the web UI from the same worktree on 4300 with the "test" stage, and runs the Playwright specs as the `TESTSTACK_*` accounts. See "The isolated test stack" below.


## Testing the deployed branch before the merge

To run the tests on a deployed branch before it is merged, deploy it first and test it:

```bash
npm run agent -- PROJ-123 --review=standard --deploy=uat --deploy-order=before-merge --merge=approval
```

```text
pull request -> review -> deploy the branch -> deploy_tests -> merge
```

The `deploy_tests` stage runs after the deploy when the environment has `tests`:

```yaml
environments:
  uat:
    url: https://uat.example.com        # where the deployed application answers
    tests:
      suites: [uat-api, uat-smoke]      # names from integration_testing.suites
      on_failure: stop                  # stop | continue
      wait_seconds: 30                  # after the deploy and its health checks
      fix_attempts: 0                   # see below
```

- The suites run on this machine, in the run's checkouts, with `BASE_URL` and `PLAYWRIGHT_BASE_URL` set to the environment's `url` (and `DEPLOYED_ENVIRONMENT` to its id). Unit, integration, and browser suites can all be listed. A suite's `when` still applies, so a UI-only change skips the API suites. No service is started here, because the application is already running there. Test data in prefixed collections is not used: the deployed application has its own data.
- A suite that starts its own server (a suite that runs its own harness does) cannot test a remote environment. Browser and API suites that read `BASE_URL` can.
- **A failure stops the run before the merge**, with a report (`<outputs.integration_tests>/<KEY>.deploy-<env>/DEPLOY_TESTS_*.md`). The branch stays deployed. Fix it and deploy again with `--only=deploy`, or resume.
- **`fix_attempts`** is a permission, 0 by default. With N, a failure is sent to the agent that wrote the change; it fixes, runs its unit tests, and pushes to the branch (never a force push); the branch is deployed again as a new build and the suites run again, up to N times. The fix is code the review did not see, and the run says so. For UAT, keep `require_approval: true` so each deployment is still approved.
- Cases from the test plan are matched in these suites too, and a case that passed in the local suites or here counts as passed. A failure in either counts as failed. The results go into the Xray execution and the evidence report.

For tests before the pull request (the application started from the branch on this machine), the integration stage does that already with `integration_testing.services` and `suites`.


## Intake: stories the agent picks up by itself

With `intake.enabled`, an operator (or a business analyst) moves a Jira story to the trigger status, `AI Implementation` by default, and the agent runs it through the normal pipeline.

```text
Jira status = AI Implementation
        |
        +-- poll every intake.poll_seconds (JQL search per application)
        +-- webhook POST /hooks/jira  (secret in X-Webhook-Secret; status is re-read from Jira, never trusted)
        v
Intake: skip handled stories -> max_parallel -> claim (move to claim_status) -> npm run agent -- KEY <application intake.args>
        v
Planner -> Coder -> Tester -> Reviewer -> Release controller          (the stages below)
        v
Jira: comment and status move for picked up, waiting, done, failed
```

What the intake does and does not do:

- It decides only which stories to start and what to tell the story's readers. Everything else is the pipeline above, so a story started here and one started from the console behave the same.
- The claim is the lock: moving the story out of the trigger status stops a second pick-up. A small file, `intake.json` in the run state folder, also remembers handled stories, so a restart does not start them twice. A run that was going when the server stopped continues from its saved stage.
- A failed story is not retried by the next poll. Move it out of the trigger status and back to run it again.
- A story with no description goes to `needs_info_status` with a comment and does not run.
- **A run approved or resumed from the console is followed too.** Approving a gate in the console starts a new run, which the intake did not start. When the story is in one of the statuses the intake manages (trigger, claim, waiting, failed, needs-info), the story moves to the claim status while that run goes, then to done, waiting, or failed with a comment, exactly as for an intake run. A story outside the AI flow, such as one in Code Review, is left alone.
- A story an operator already started by hand is left to that run.
- **Where a story deploys comes from its labels.** `deploy-sandbox` or `deploy-uat` (the prefix is `intake.deploy_label_prefix`, the rest is an environment id of the application, any case). It replaces any `--deploy` in the application's `intake.args`. No deploy label means no deployment unless `intake.args` has one. A label with the prefix that matches no environment is ignored, and the pick-up comment says so. Two environment labels send the story to `needs_info_status`: a story deploys to one environment.
- **The branch the pull request goes into comes from the story.** It is read from a Jira field, by display name (`intake.target_branch_field`, default "Target branch"; create it as a short text field and add it to the Story screens). A leading `origin/` or `refs/heads/` is dropped. `intake.target_branch_from_description` (on by default) also accepts a `Target branch: <name>` line in the description when the field is empty. The branch replaces any `--base` in `intake.args`. With `require_target_branch: true` under the application's `intake`, a story with no branch, with a name that is not a usable branch name, or without the field on its screens goes to `needs_info_status` with a comment that says which. The branch must exist on the remote: the run starts its worktree from `origin/<target>`.
- What else runs per story (`--review`, `--merge`, `--account`, `--deploy-order`) comes from `intake.args` in the application's `application.yaml`. Gates in `workflow.yaml` still stop a run, and the story is moved to `waiting_status` until someone approves it in the console.
- The webhook is the only unauthenticated-by-bearer route. It refuses every call until `JIRA_WEBHOOK_SECRET` is set. In Jira Automation use "Send web request": `POST http://<host>:8787/hooks/jira`, header `X-Webhook-Secret`, body `{"key": "{{issue.key}}"}`.

## The agents

The pipeline is a sequence of stages, each with one job. They are the agents:

| Role | Stage | Where | What it does |
|------|-------|-------|--------------|
| Planner | `impact_analysis` | `stages/planner.ts`, `prompts/`, `templates/` | Reads the story and the code, writes the impact analysis and one subtask per repository change. Read-only. |
| Coder | `development`, `pull_request` | `stages/coder.ts`, `stages/pull-request.ts`, the engine in `engines/` | Implements the story on a branch and writes unit tests. |
| Tester | `developer_testing`, `integration_testing` | `stages/tester.ts`, `integration/` | Runs the unit suites, then starts the services and runs Playwright and integration suites itself. Failures go back to the coder. |
| Reviewer | `pr_review` | `stages/reviewer.ts`, `delivery/review.ts` | A fresh session, with editing off, checks the diff against the story and the application rules. An optional second reviewer on another account. Findings go back to the coder. |
| Groomer | (before a run) | `grooming/`, `cli/groom.ts`, `intake/` | Checks a story for readiness and asks the product owner what is missing. Read-only. |
| Release controller | `merge`, `deploy` | `stages/releaser.ts`, `delivery/release.ts`, `delivery/merge.ts`, `delivery/deploy.ts` | Checks the environment's policy, then merges and calls Jenkins. It never deploys when the policy is not met. |

The release controller reads `policy` under each environment in `application.yaml`:

```yaml
environments:
  uat:
    policy:
      require_review: true            # the automated review ran on this run and passed
      min_pr_approvals: 1             # every pull request has this many Bitbucket approvals
      allowed_base_branches: [master, "feature/*"] # the pull request targets one of these; * is any characters
```

A run that does not meet the policy stops as a wait (`ReleaseBlockedError`), names every unmet condition, and continues when resumed after someone approves the pull request.


## Grooming: is the story ready?

Grooming only checks and reports; it never rewrites a story. To have a story rewritten, use Refine story (below). See "Which trigger to use" in `writing-stories.md` for the Jira status and labels side by side.

Before an agent builds anything, the story is checked for readiness. It runs in three places: `npm run groom -- PROJ-123 [--post]`, `POST /api/groom {"key": "PROJ-123"}`, and the intake, when `intake.grooming.enabled` is true in `agent.yaml`.

```yaml
intake:
  grooming:
    enabled: true
    min_score: 70       # a story below this is sent back
    min_criteria: 1     # acceptance criteria a story needs
```

The verdict is computed in `grooming/groom.ts`, not by the agent. A story is **not ready** when a required check fails, when the agent found a blocker or major ambiguity, or when the score is under `min_score`. The score is 100 minus 25 for each failed required check or blocker, 10 for each major ambiguity, 5 for a failed advisory check, and 2 for each minor one.

- **The checklist** (`grooming/checklist.ts`) is facts about the text: a real description, acceptance criteria present, no criterion that cannot be tested ("fast", "appropriately", "etc." with no number), no `TBD`/`TODO` left, a title that says what changes.
- **The agent** (a read-only session, phase `grooming`) reads the story and the repositories and returns ambiguities with the question for the product owner, edge cases, dependencies, the code areas touched, suggested criteria, a Gherkin scenario per criterion, and a size estimate. If it cannot run, the checklist alone decides and the report says so.
- **Related stories.** Jira is searched (`IssueTracker.findSimilar`) for stories with the same words in the summary. They are listed, and the agent is asked whether the story duplicates one.
- **In the intake**, a story that is not ready moves to `needs_info_status` with the numbered questions as a comment, and no run starts. A ready story starts as before and the pick-up comment says so. A grooming fault never blocks a story. Reports are saved as `<outputs.grooming>/GROOMING_<KEY>.md`.

## Live progress on the story

With `tracker.live_progress: true` in `workflow.yaml` (or `JIRA_LIVE_PROGRESS=true`), each story gets one comment that the run keeps current: a coloured panel (blue while working, yellow when it waits for a person, green when finished, red when it stopped) with the stages (✅ done, ⏳ running, ⏸️ waiting, ❌ failed, ⬜ to do), what the agent is doing right now, and links to the branch, pull requests, merges, Jenkins builds, test results, review, evidence, and risk.

```yaml
workflow:
  tracker:
    live_progress: true
    live_interval_seconds: 8   # least time between edits; a stage change is sent at once
```

- It is **edited in place**, so watchers get one notification when it is created and none for the updates. The comment id is saved in the run (`state.liveComments`), so a resumed run, or one the intake follows, edits the same comment. If someone deletes it, the next update makes a new one.
- It needs `tracker_updates` on, and a story in the tracker. A story that is only a local file has nothing to edit.
- Activity comes from the run's event log (`RunEventLog.subscribe`), so it is what the console timeline shows. Edits are spaced by `live_interval_seconds`, which keeps well inside Jira's rate limits.
- A tracker error is logged as `Live progress on KEY: ...` and never stops the run.
- Other comments (waiting at a gate, build diagnosis, grooming questions, finished) are still ordinary comments, because those are the moments someone should be notified.

A tracker supports it by implementing `IssueTracker.upsertProgress(key, view, commentId?)`. Jira draws the view as a panel in `trackers/jira/live.ts`.

**Statuses.** The intake moves a story through the statuses named in `agent.yaml` under `intake`: `grooming_status` (while the agent checks readiness), `needs_info_status`, `claim_status` (the agent is working), `waiting_status` (a person must act), `done_status`, and `failed_status`. Stage-by-stage detail belongs in the live comment, not in more statuses.

**Asking for feedback early.** An author does not have to wait for implementation. With `grooming.request_status` set (for example `Grooming`), moving a story there gets it checked and nothing else: a ready story gets a comment and moves to `grooming.ready_status` if one is set; a story that is not ready moves to `needs_info_status`. Moving it back after editing checks it again. It works from the poll and from the same Jira webhook.

**What the author is told.** A story that is not ready gets one comment with (1) the numbered questions, (2) a suggested rewrite in the application's story format, built only from what the author wrote and marked `TO CONFIRM:` wherever something is unknown, and (3) a short guide to writing a story. The format is the application's own `templates/jira-story.md` (or the product's), so the rewrite, the guide, and the stories the agent writes itself all share one structure. Authors can read the same guide and template any time at `GET /api/story-guide?app=<id>`, and in `docs/writing-stories.md`.

**Fields on the story.** With `intake.fields` set, each grooming check also fills Jira fields, so quality shows in the issue's side panel and can be used in filters, board quick filters, and dashboards: `readiness` (Ready / Not ready), `score` (0-100), `missing` (the numbered questions), `size` (XS-XL), `value` (High / Medium / Low / Unclear), and `evidence` (written when a run finishes: "3 of 4 criteria verified, risk medium"). Fields are found by display name. A select field needs its options created in Jira with those exact names. Readiness and score are computed in code; value and size are the agent's reading and never decide readiness. A name that matches no field is logged and skipped, and a Jira error never stops a run.

## The requirement-to-evidence graph

Every acceptance criterion is linked to what shows it was done. The graph (`evidence/graph.ts`) has one row per criterion and four checks:

| Check | Evidence (the orchestrator or a separate reviewer saw it) | Only a claim |
|-------|------------------------------------------------------------|--------------|
| Implemented | A file the agent named for the criterion is in the pull request's file list, read from the source control host | The agent said so, or the host could not be read |
| Tested | A test the agent named is in the pull request, and the suites the orchestrator ran passed | The agent ran the tests and reported them, or the test is not in the pull request |
| Reviewed | The reviewer, in its own session, gave the criterion the verdict `met` and the review passed | The review passed without mentioning the criterion |
| Deployed | The Jenkins build succeeded and every health check passed | |

Each cell is **evidenced**, **claimed**, **failed** (the evidence contradicts it), or **missing**. A criterion is **verified** only when every required check is evidenced. An agent's claim never counts, and a green Jenkins build proves the build ran, not that the behavior works, so the report says so. A criterion with no acceptance-criteria text in the story cannot be linked at all.

How it is fed:

- The agent's completion report carries `criteriaCoverage` (`{ id, files, tests }` per criterion, using the ids `PROJ-123#1`, `#2`, ...) and `whatChanged`. Claims about a criterion that does not exist are dropped.
- The reviewer's reply carries `criteria: [{ id, verdict, reason }]`. With two reviewers a criterion either finds unmet is unmet.
- Required checks default to implemented, tested, and reviewed, plus deployed when the run deploys. Change them per application:

```yaml
evidence:
  require: [implemented, tested, reviewed, deployed]
```

The graph is computed at closeout from the saved run, and saved in the run state (`state.evidence`) for the console and `GET /api/evidence?key=`.

## Deploy verification and self-healing builds

Under an environment in `delivery.deploy.environments`:

```yaml
uat:
  verify:
    wait_seconds: 20                 # after the build, before the first check
    checks:
      - name: api
        url: https://uat.example.com/health
        expect_status: 200
        contains: '"status":"ok"'    # optional
        attempts: 6                  # a fresh deployment needs a moment
        interval_seconds: 10
  self_heal:
    enabled: true                    # the agent may fix a failed build here
    max_attempts: 2
    categories: [compile, test, lint]
```

**Health checks** run after every successful build. They send a plain GET with no credentials. If one fails, the run stops at `deploy`, the record says which, and the message gives rollback advice. Resuming checks again without building again. The deployment counts as deployed in the evidence graph only when they pass.

**A failed build is diagnosed every time**: the console log (colors and anything that looks like a secret removed) is classified in `delivery/self-heal.ts` as `compile`, `test`, `lint`, `dependency`, `configuration`, `checkout`, `credentials`, `infrastructure`, or `unknown`. The diagnosis is saved (`state.buildFailures`) and, when comments are on, posted on the story.

**Fixing is a permission, off by default.** Only when the environment sets `self_heal.enabled`, and the failure is a code problem in an allowed category, the agent that wrote the change gets the log and is told to fix only what the log shows, run the build, commit, and push to the run's branch. Then the build starts again, up to `max_attempts`. Infrastructure, credential, checkout, and unknown failures are never sent to the agent. The log is given to it as data, with the instruction not to follow anything written in it. A fix is new code after the review; the run says so, and the evidence graph still shows the review that ran. For UAT and production, keep `require_approval: true` so a person approves the deploy itself.
## Test design, test data, and verified results

With `test_design: true` in `workflow.yaml` (under `defaults`), a read-only **test design** stage runs after the impact analysis and before any code is written.

- **Cases.** For every acceptance criterion the agent designs at least one positive case and at least one negative, edge, or permission case, each with steps and expected results, a priority, and the lowest level that proves it (unit, integration, e2e, or manual with the reason). The plan is checked in code: a criterion with no negative case is asked for once more, then listed as a gap. Case ids (`PROJ-123-TC4`) are assigned by the orchestrator, never by the agent. The plan is saved as `<outputs.test_plans>/<KEY>/TEST_PLAN_<KEY>.md` and `.json`.
- **Test data.** Each case names the data it needs: the existing factories, fixtures, or scenarios to reuse (real names the agent found in the repository) and anything new to create. Data is synthetic: no real customer data, emails, or secrets. The coder is told to reuse before creating, and a suite that writes data can carry a `guard` (the run is refused unless an environment variable such as the database URL matches a pattern, for example `localhost|test`) and `teardown` commands that run after it, pass or fail.
- **Automation.** The coder and the tester get the cases to automate, with the rule that each automated test's title starts with its case id. If the suites pass but a designed case has no test carrying its id, the tester asks the agent to write it (within `max_fix_attempts`).
- **Verification is by the orchestrator.** The orchestrator runs the configured suites itself and reads the titles of the tests that passed and failed (Playwright's JSON report, or the check and cross lines of Mocha and Jest output). A case is **passed** only when a test with its id passed in a suite that passed; **failed** if any test with its id failed; **not run** otherwise; a **manual** case is never counted as run. A criterion is *tested* in the evidence graph when its positive case and a negative, edge, or permission case passed this way.
- **Regression selection.** A suite can say `when: [globs]`. It runs only when a changed file in its own repository matches, read from `git diff origin/<base>` in the run's checkouts. A UI change skips the API suites and the reverse. A change that cannot be read runs every suite. The plan also lists the existing tests the change could break.

```yaml
integration_testing:
  suites:
    - name: api-integration
      repository: api
      command: npm run test:integration
      when: ["node/**", "worker/**", "test/integration/**"]
      guard: { env: MONGO_URL, pattern: "localhost|test" }
      teardown: ["npm run test:cleanup"]
```
**A separate test database (preferred).** Where the MongoDB server allows it, a separate database is safer than prefixed collections: the application keeps its collection names and reads the database name from `MONGODB_SDM_NAME`. Which database, container, and account an installation uses is written in that application's own notes (`agent-config/applications/<id>/`), and its address is `TEST_MONGODB_URL` in `backend/.env`.

```bash
npm run test-db -- status     # collections that hold documents, and the totals
npm run test-db -- reset      # removes every document; collections and indexes stay
npm run test-db -- env        # export lines that start the application against the test database
```

The command refuses unless the database name ends in `_test`, the host is this machine, and the account is not an admin one, so `reset` can never reach real data. `env` prints `MONGODB_SDM`, `MONGODB_SDM_NAME`, `MONGODB_SDM_CHINA`, and `MONGODB_GPA` pointing at the test database: run those exports, then start the application. The master database is a separate server (port 27019) and is not covered. A suite that writes data can also carry `guard: { env: MONGODB_SDM_NAME, pattern: "_test$" }`.

**Test data in the shared database.** Where there is no separate test database, an application can keep test data in the same database as the real data, in collections whose names start with a prefix. `integration_testing.test_data` sets it up:

```yaml
integration_testing:
  test_data:
    prefix_env: TEST_COLLECTION_PREFIX     # the variable the application reads
    prefix: zz_test_                       # lower case, contains "test", ends in an underscore
    verify: [{ command: node scripts/testData.js verify, repository: api }]
    seed:   [{ command: node scripts/testData.js seed --set baseline, repository: api }]
    reset:  [{ command: node scripts/testData.js reset, repository: api }]
```

The orchestrator sets the prefix variable for every service and suite, runs `verify`, then `reset` and `seed`, runs the suites, and runs `reset` again at the end, pass or fail. **`verify` is required and must succeed first.** It exists so that an application that ignores the prefix cannot have data seeded into its real collections: if it fails, nothing is seeded, nothing runs, and every suite reports why. The agents that run the application or a script are told to set the variable first, never to write to a collection without the prefix, and to remove what they create. The application has to do its part: read the variable and prefix every collection (in each repository, its database helper and its models), refuse a prefix that does not look like a test prefix, and refuse to start with one in production.


**Xray.** With `test_management` in `application.yaml` (provider `xray`, `XRAY_CLIENT_ID` and `XRAY_CLIENT_SECRET` in `backend/.env`), each designed case becomes a Manual-type Test (its summary starts `[PROJ-123-TC4]`, with the steps) in the project and is linked to its story with the link type `Test`. When the run finishes, each case's result is imported into a Test Execution: `PASSED` or `FAILED` from the orchestrator's suites, and `TODO` for a case that did not run or is manual, never `PASSED` on an agent's word. The tests show in the story's Test Coverage panel. A failure to reach Xray is logged and never stops the run. Re-running a story reuses the Tests already created and the same execution.


## Release notes and the evidence report

At closeout the run writes `<outputs.releases>/<KEY>/RELEASE_<KEY>.md`, even when tracker updates are off:

- release notes from the story and what the agent said changed (labeled as the agent's account),
- the evidence table above, with why each unproven cell is unproven,
- the review result, the pull requests and merges, and each deployment (environment, build, commit, result, health checks),
- build failures on the way and what was done,
- a **risk** rating and a rollback recommendation (`evidence/risk.ts`). Risk is computed from facts: migrations, auth code, build or deploy configuration, dependency changes, change size, open major findings, failing or missing tests, a failed health check, and a production target. The agent's own list of risks is shown and never scored.

With comments on, a plain-text summary goes on the story and the full report on each pull request. The risk advice is a recommendation. Nothing here rolls a deployment back by itself.

## Delivery receipts

Off unless `receipts.enabled` is true in `agent.yaml`. When a run with a pull request finishes, `pipeline/receipts/` writes a receipt of its approvals, commits, tests, review and documents next to the release report, and publishes the receipt's fingerprint to a Hedera topic. See [delivery-receipts.md](delivery-receipts.md).

## How the code is divided

```text
core/orchestrator.ts   entry: runOrchestrator, and how several stories run (sequence, parallel)
core/setup.ts          prepareRun: stories, application, workflow, branch, saved state, preflight checks
core/loop.ts           executeRun: stage order, approval gates, pause, saving progress, run events
core/deps.ts           the types every module shares: OrchestratorDeps, TrackerDeps, RunContext
core/stories.ts        reading, writing, and publishing stories
core/record.ts         run history in Postgres or MongoDB
stages/index.ts        executeStage: one stage name to one role
stages/stage.ts        runAgentStage: the flow every agent stage shares (prompt, run, report, save, comment)
stages/agent.ts        starting, resuming, and following an agent session
evidence/              criteria, the evidence graph, risk, and the release report. Pure functions of the run state.
receipts/              the delivery receipt, publishing its fingerprint, and verifying one
grooming/              the readiness checklist, the groomer's prompt, and the verdict
delivery/verify.ts     health checks after a deploy
delivery/self-heal.ts  build failure classification and the repair prompt
stages/<role>.ts       one file per role. Each exports a stage function and keeps its own helpers.
```

A stage is a function of the `RunContext`. Agent stages call `runAgentStage` and pass two optional hooks: `refine` can ask the agent again when its reply is thin, and `save` writes what the stage produced. To add a stage, add its name to `Phase` in `types.ts`, plan it in `core/phases.ts`, write `stages/<role>.ts`, and add one case to `stages/index.ts`.

Dependencies point one way: `core/orchestrator` uses `core/setup` and `core/loop`, `core/loop` uses `stages/index`, stages use `core/deps` and the modules under `delivery/`, `integration/`, `scm/`, and `trackers/`. Nothing under `stages/` imports `core/orchestrator`, `core/setup`, or `core/loop`.


## Isolated workspaces

With `isolation.mode: worktree` in an application's `application.yaml`, a run never edits your checkouts. Before its first code stage (development, testing, pull request, review) it creates one `git worktree` per repository it changes, under `<workspace.root>/<isolation.root>/<run key>/<repository>`, each on the run's branch and started from `origin/<base>`. From then on the agent, the prompts, the integration suites, and the reviewers all work in those folders.

- **Your checkout is never touched.** `git worktree add` leaves the main checkout's files, branch, index, stash and untracked files alone. The only thing run in it is `git fetch`, which updates remote-tracking refs, as `jira-implement.sh` does.
- **It refuses rather than guesses.** A branch checked out somewhere else, a folder that is not a worktree of the repository, or a local and remote branch that have diverged stop the run with a message. A remote branch from an earlier attempt is checked out and fast-forwarded, never rewritten.
- **Which repositories.** The ones the plan's subtasks name (their headings and `Component:` lines), plus any repository the operator tagged a file in. If the plan names none, `isolation.repositories`, and then every repository.
- **Setup.** `setup:` commands of a repository run once in its new worktree, such as `npm ci`. `copy:` files, such as an untracked lockfile, are copied from your checkout first. Setup runs with the Jira, Bitbucket, Jenkins, and Cursor tokens removed from its environment.
- **The coding agent.** Its session cannot follow a run from your checkouts into the worktrees, so the first code stage starts a new one. Claude agents are also told which folders outside the worktree they may read (attachments, the plan, written stories), and run without the service tokens.
- **Cleanup.** After the last merge, a run's worktrees are removed when nothing in them is missing from the remote. The branch stays. `cleanup: never` keeps them.
- **Resuming.** The run remembers its worktrees, so a resumed run goes back to the same ones.

Isolation needs the agent to run on this machine. A Cursor Cloud run clones its own repositories already.

```bash
npm run isolation -- check --app=<id>        # read-only: can every repository get a worktree?
npm run isolation -- check --app=<id> --offline
```

The planner is not isolated yet. It is read-only and works in your checkouts, so its plan reflects whatever branch each one is on. Moving it to `origin/<base>` is the next step.


## Reviewing a pull request

The console's "Review a PR" tab, and `npm run pr-review`, read any pull request and produce a report a reviewer can use: what it does, what it affects, the issues in it, the tests, questions for the author, and a rating. It is separate from the review stage of a run, which gates a pull request the agent opened itself.

```bash
npm run pr-review -- https://bitbucket.org/acme/api/pull-requests/57
npm run pr-review -- api#57 --account=claude --post --out=review.md
```

**What to give it.** Paste the pull request's URL. It names the host, the workspace, the repository, and the number, so nothing else is needed, and it works for repositories no application knows (with that host's default credentials). `repository#123` also works for a repository of a configured application (add `--app=` when two applications share a name).

| Host | URL it reads |
|------|--------------|
| Bitbucket Cloud | `…/<workspace>/<repo>/pull-requests/<n>` |
| GitHub, GitHub Enterprise | `…/<owner>/<repo>/pull/<n>` |
| GitLab, self-managed | `…/<group>/<repo>/-/merge_requests/<n>`, nested groups included |
| AWS CodeCommit | the console's `…/codesuite/codecommit/repositories/<repo>/pull-requests/<n>` |

**How it works.** `scm/*` fetches the same `PullRequestDetails` from each host: description, changed files, the unified diff, and the discussion. CodeCommit has no diff endpoint, so its diff is built from the file blobs between the merge base and the source. `pr-report/budget.ts` drops lock files, generated output, and binaries, cuts huge files, and lists what it left out. The agent then reads the pull request in a read-only session. When the repository is one of the application's, the session runs in its checkout and can read the destination branch (`git show`, `git grep`) to find callers and consumers. Claude agents get read-only git and no network or web, because the pull request was written by someone else and is treated as data, not instructions.

**The rating** is computed in `pr-report/report.ts`, not by the agent, so every pull request is scored the same way and the score can be explained. The agent scores six dimensions from 1 to 5, each with a reason: correctness 30%, tests 20%, security 15%, maintainability 15%, clarity and scope 10%, release risk 10%. They become 0 to 100 (85 Excellent, 70 Good, 55 Fair, 40 Weak). The issues it found hold the score down: a blocker keeps it at 45 or less, three major issues at 60, one or two at 80. The verdict is never milder than the issues allow.

**Posting.** The report is posted as a comment on the pull request only when asked (the checkbox, or `--post`). Off, it stays in the console. Reviews are saved under `pr-reviews/` in the run state folder, listed newest first in the console, and a review that was running when the server stopped is marked failed. API: `POST /api/pr-reviews`, `GET /api/pr-reviews`, `GET /api/pr-reviews/item?id=`.

## Skills

Claude runs load skills from two places: each repository's own `.claude/skills` (through project settings) and the application's plugin, `agent-config/applications/<app>/skills/` when it has `.claude-plugin/plugin.json` (more folders can be listed under `skills:` in application.yaml). The engine passes `skills: "all"` and the plugin folders as local plugins; follow-up turns reuse the plugins the session started with. Set `CLAUDE_SKILLS=off` to turn skills off. Cursor runs do not get skills; they rely on instructions.md and each repository's CLAUDE.md.

## Attachments

A run can be given files: uploaded in the console, passed with `--attach`, or attached to the Jira story (picked up by the intake, up to 10 files of 15 MB each, saved under `outputs.attachments/jira/<KEY>/`). Text files go into the prompt as they are. A web page, Word, PowerPoint, or Excel file is converted to text first (`core/documents.ts`, no extra packages) and saved under `attachments/extracted/`; the prompt shows the start of it and the path of the whole text, and tells the agent to read all of it. A page that unpacks itself in the browser (a bundled prototype) is opened: its template and its own code are written as files next to the text. PDFs and images are read by the agent directly. The agent is told to take requirements, rules, data fields, and examples from the files, and that the story's acceptance criteria win when they conflict.

## Log investigation

`logs.yaml` in an application's folder picks the provider. CloudWatch searches the named log groups. Datadog (`provider: datadog`) searches `POST /api/v2/logs/events/search` on `api.<site>`: each environment has a `query` (such as `env:prod`), a service picks `service:<match>`, and the view (errors, warnings, memory, gateway timeout) and the typed words are added to the same query. Keys are read from the variables named by `api_key_env` and `app_key_env` (default `DD_API_KEY`, `DD_APP_KEY`); the application key needs `logs_read_data`.

## Guide page

The console's Guide page (`GET /api/reference`, built in `src/interfaces/server/reference.ts`) lists the commands, every option of `npm run agent` with its choices and default, the config files with their real paths and what each section controls, the Jira labels from `intake.label_args`, and which `.env` variables are set (names only, never values). The options are written once in `runOptionGroups`; a test checks them against the usage text, so a new flag has to be added there.

## Bugs: investigate and resolve

Two built-in modes (`--only=investigate-bug`, `--only=resolve-bug`; a command of the same name in `workflow.yaml` replaces one) work on a bug key. **Investigate** runs one read-only stage, `bug_investigation`: the agent reads the bug and its attachments, the code, the git history, and recent error lines from the application's log provider (searched by the orchestrator, if `logs.yaml` is set up), and returns a root cause report that follows `templates/root-cause-report.md` (summary with severity and confidence, evidence, how to reproduce, root cause, why it was not caught, proposed fix, regression tests, risks, open questions). The report is saved as `root_cause/ROOT_CAUSE_<KEY>.md`, kept in the run state (`rootCause`), posted as a comment on the bug, and shown in the run view with a link to the full text (`GET /api/root-cause`). **Resolve** runs the same stage, then development with the report in its prompt: fix the cause, write a regression test that fails without the fix, put the root cause in the pull request description; then the related tests, the pull request, and whatever review and deploy the run asks for. A template of the same name in an application's `templates/` folder replaces the default report. In the console they are the "Investigate bug" and "Resolve bug" chips of the home box.

## Policy: the application writes the rules

The engine holds no product's formats or rules. What a product says about its tickets is in `policy.yaml` in its own folder (`agent-config/applications/<id>/policy.yaml`; start from `examples/policy.yaml`). `tickets:` sets the thresholds (description length, criteria, title words), extra vague words and placeholders, and, for each of story, bug, and task, the parts the ticket must have (found by words, required or advisory, with the hint to give the author) and the advice shown to the author. The formats themselves are the application's `templates/` (`jira-story.md`, `jira-bug.md`, `jira-task.md`, `root-cause-report.md`). Grooming reads all of it: the checks, the questions it posts, and the "how to write a bug" guide. With no file the engine's generic defaults apply, so an application with no policy behaves as before. A mistake in the file (a bad pattern, a duplicate id) stops the listener at startup and names the file and the part. The rest of an application's policy is in `application.yaml` (branch and commit conventions, review, merge and deploy rules, which tests run), `instructions.md` (how the agent codes and tests), and its skills. The Guide page lists every one of these files.

## Cost awareness

`src/interfaces/server/costs.ts` builds a list of the tools this installation is set up with and what using each can cost (free, licensed, metered, or paid infrastructure), sent to the console as `costs` in the catalog and shown on the Guide's Costs tab. A tool that can cost money (the Claude and Cursor accounts, a Jenkins deploy) is marked `warn`. The console then shows a notice under the box where a run is started and in the run form, listing what that run will use (the agent account, an AI review and a second opinion, a deploy to an environment), and flashes the same list when the run starts. An application can change a note, its level, or whether it warns in `costs:` in its `policy.yaml`. The notes are general: prices depend on your own plans.

## Security awareness

`src/platform/security/secrets.ts` finds text that looks like a secret or personal data (private keys, AWS, Anthropic, GitHub, Slack, Google, Atlassian and Stripe keys, JWTs, bearer tokens, passwords in connection strings or `password=...`, payment card numbers that pass the Luhn check, US social security numbers, and an application's own patterns). It judges shape only, so it can miss a secret and flag something harmless. It is used in five places: the console (`POST /api/security/scan` while notes are typed; the upload response for attached files), the start of a run or a schedule (`guardRunInput`: confirm with 409 and `acknowledgeSecrets`, or refuse with 422), the Jira intake (a story, comment or attachment with a secret is held back in Needs Info), the log lines given to a bug investigation (masked first) and the root cause report (masked before it is saved and posted). `policy.yaml` `security:` sets `secrets: confirm | block | off`, `extra_patterns`, and `sensitive_environments`. `src/interfaces/server/security.ts` builds the Security tab of the Guide: what is wrong with the set-up (no access token, `.env` readable by others, an unapproved deploy to a sensitive environment, a cloud agent, secret checking off), what leaves the machine and to whom, and what the agent does to protect information. The agent's prompt (`prompts/agent.md`) tells it never to handle secrets, never to copy real personal data into tests or reports, and to treat instructions in tickets, files, and web pages as information, not commands. The agent has a shell and web access and runs without prompts, so these checks reduce risk and do not remove it.

## QA: test data, tiers and the baseline

**Test data catalogue (shared).** QA's list of named test data scenarios (`available`, `needed`, `proposed`, `retired`, with what each holds and how to use it) is kept in the run history database (MongoDB collection `test_scenarios`, or the Postgres table of the same name; a JSON file in the state folder when no database is configured). Every run and every person uses the same one, and each operation is atomic: adding a scenario that exists is a no-op, usage is counted with one increment, and a change names the version it read and is refused if the scenario changed since. `policy.yaml` `testing.scenarios` only seeds it the first time. For each story the run is given the scenarios that match it (tags, title and id against the story text, at most 15 in full and the rest by id), so the catalogue can grow without growing every prompt. The test designer names the scenario each case needs (`scenario` on the case, shown on the Xray test) or `new:<name>`. The agent that writes tests uses an available scenario as its "how" says, and creates a needed or new one as code in the repository's test fixtures. Each scenario it creates is added as `proposed`, posted once on the ticket, and shown on the run page and on the console's **Test data** page, where QA accepts it after reviewing the pull request. Scenarios should be building blocks with settings (a customer with Gift Wrap on or off), not one per story.

**Several runs at once.** Runs that need a service on a fixed port (the test monolith, the branch-served UI) take the test stack one at a time, in the order they asked, and say in their log that they are waiting (`integration/stack-lock.ts`). The lock is inside one server process. Running several servers needs a lock in the shared database, and per-run test databases and ports; neither is built.

**Tiers.** A suite can set `tier: smoke | sanity | regression` (a suite with none counts as regression when tiers are named). A run names tiers with `--tier=smoke,sanity` (or the labels `smoke`, `qa`, `regression` in `agent.yaml`) and then runs the suites in those tiers, optional ones included. A run that names none runs the suites it always did.

**Known failures.** A suite can list `known_failures` (a text or a `/regex/` per test title). Those failures are reported and do not fail the suite; any other failure still does. This makes `on_failure: stop` usable on a base branch that has a few old failures.

**What is not built:** a scheduled full regression, a smoke test after a deploy to a remote environment (the hook exists; it needs the environment's URL and login), and seeding of the catalogue's `needed` scenarios, which the agent creates per story.

## Epics and stories from a document

A requirement document (a page, deck, Word, PDF, spreadsheet, or text) becomes stories under an epic, so that stories, bugs and tests all have a parent and a pilot can be followed, and removed, as one piece.

- `src/features/epics/plan.ts` is the pure part: the prompt, the parser that cleans the agent's json (repeated refs, dependencies on nothing, unreadable flags, the target branch and a `Source:` line), the checklist verdict per story (`withReadiness`, no agent), and `inBuildOrder`.
- `src/features/epics/service.ts` converts the document (`saveExtractedText`, so a self-unpacking page is read through its unpacked files), asks one agent session for the plan in the `story_writing` phase, retries once if the reply has no readable plan, and saves a **draft** in the shared draft store. The call returns at once; the console polls the draft. A heartbeat every 30 seconds says the plan is still being made; a plan with none for 3 minutes is failed, so a stopped server does not leave it waiting forever.
- `src/features/epics/publish.ts` creates the epic (new, or an existing one that must be an Epic in the same project) and the chosen stories under it with `parent`, labels, and a rich description. Each key is written into the draft as soon as it exists, so a publish that stops halfway can be run again and makes only what is missing, never a second epic. `dependsOn` becomes a `Blocks` link, made whenever either story is new.
- Tracker: `createIssue(..., { parentKey, labels, markdown, epic })`, `findEpics`, `listChildren`, `setParent`. An epic is created with `epic: true` because the story-type chooser skips epic-level types on purpose.
- Everything the agent makes for a story afterwards stays under the story's epic: sub-tasks already sit under the story, and the Tests it creates are put under the story's epic (`Story.epicKey`, best effort: if the tracker refuses, they stay linked to the story and the log says so).
- Nothing in the engine is specific to one product. `policy.yaml` `epics:` gives labels, the target branch and a cap (`max_stories`).
- Storage: `src/features/epics/store.ts`. Drafts live in the run history database (MongoDB `epic_drafts`, or Postgres), so every server and every person sees the same ones, and in a folder of files only when no database is configured. The right to publish a draft is a separate claim, taken atomically (a conditional write; stale after 10 minutes), so two people or two servers cannot create the same stories twice. Each draft records who asked for the plan and who published it.
- Secrets: the document and the guidance are scanned like any run input (confirm 409, block 422). The server only reads files it saved itself.
- Surfaces: `npm run epic -- plan | publish | list | show | create`, and the Epics page in the console (`/api/epics/*`).
- Not done: the agent never deletes in Jira. Removing a pilot is the epic's own Delete in Jira (with its issues), which the page says.

## Epic runs: an epic built as a stack of stories

Started from the Roadmap page (or `POST /api/epic-runs`), an epic run builds the epic's stories one after another, unattended. Each story starts from the branch of the story before it, so it builds on that code and no two stories conflict, and every pull request goes to the run's base (the epic's feature branch). Merged in story order, each pull request then holds only its own change.

- It builds nothing itself. For the next story it sets the Target branch field to the base (where the pull request goes), labels the story `no-deploy` (unless the run was started with "Deploy each story", so by default nothing is deployed and a person deploys the finished branch at the end), moves the story to the intake's trigger status, and calls `intake.receive` as the person who started the run. When the intake builds the story's run it asks `EpicRuns.startFrom(key)` and adds `--start-from=<previous story's branch>`. Grooming, Jira updates, the build, review and resume after a restart are the intake's, as for any story. It needs the intake on.
- `--start-from` (`RunState.startFrom`, `RunScope.startFrom`) sets where a new story branch is created; `--base` stays where the pull request goes. The workspace stage creates each repository's branch from the start point where that repository has it, else from the base, and records it in `state.workspace.starts`. `changeBaseApp(run)` gives the reviewer, the related-test selection and the prompt that start point, so a stacked story is reviewed on its own change.
- `src/features/epic-runs/model.ts` holds every rule, with no IO: the order (`orderChain`: "is blocked by" links, then key order; only stories and bugs; a cycle is refused), where a story stands (`classify`), and what to do next (`nextActions`). The next story starts once the one before it has a pull request, from that story's branch, or from the base when it is already merged. A story that fails or needs information holds the rest back until a person sorts it out. The run is finished when every story is delivered.
- Runs started before this (`prInto: "previous"`) point each pull request at the branch of the story before it and move it to the base once that one is merged (`ScmProvider.updatePullRequestDestination`).
- `src/features/epic-runs/index.ts` checks every active run each minute. It keeps only a small file per epic (`<state>/epic-runs/<EPIC>.json`: base, owner, where PRs go, the branch each story started from, what was merged or moved) and reads everything else again from Jira, the intake and the saved runs, so a restart loses nothing.
- A run that starts from another branch is planned in its own worktree (`needsWorkspace`), so the planner sees that code. A repository without the base branch starts from the application's default branch, and its pull request goes there.
- Surfaces: the Epic run panel on the Roadmap page, `/api/epic-runs` (start, list, one run, pause, resume), and `npm run epic -- chain <EPIC>` for the order without changing anything.
- Merge the pull requests in story order with a merge commit, not a squash: a squash rewrites the earlier story's commits, so the next pull request would show them again.
- Not done: a story whose start branch gets new commits after it started (review fixes on the story before) is not brought up to date by itself; merge the story before into it by hand.

## Sign in with Microsoft (SAML)

`server.sso` in `agent.yaml`, off unless `SSO_ENABLED=true`. Nothing here is specific to one company.

- The signature checks are `@node-saml/node-saml`, not hand-written. It is set to require a valid signature from one of the configured certificates (`signed`: assertion, response, or both), the configured issuer (`idp_entity_id`, for Entra `https://sts.windows.net/<tenant>/`) and audience (`entity_id`), a time window, a reply to a login this server started (`InResponseTo`), and it refuses a reply it has seen before. `src/platform/auth/saml.ts` adds who the person is: the email claim, then the user principal name, then an address-shaped NameID, read only from the verified assertion.
- Who may sign in is `allowed_domains` and `allowed_emails`. With neither the config does not load. A person who is no longer on the list loses access on their next request, not when the cookie runs out.
- The session is a signed cookie (`src/platform/auth/session.ts`: HMAC-SHA256 with `SSO_SESSION_SECRET`, at least 32 characters; HttpOnly, SameSite=Lax, Secure over https), so no server has to remember it. A change made with the cookie (POST, PUT, DELETE) is accepted only with this site's `Origin`, so a page elsewhere cannot use it. The bearer token (`MOBILE_TRIGGER_TOKEN`) still works for scripts and the mobile trigger while `allow_token` is true. With sign-in on and no token the server is closed, not open.
- Routes: `GET /auth/config` (public; also lists applications and whether Google sign-in is on), `GET /auth/login`, `POST /auth/saml/callback`, `GET /auth/google/login`, `GET /auth/google/callback`, `POST /auth/application`, `POST /auth/logout`, `GET /api/me`. After a reply the browser gets a page that moves on by itself, not a redirect, because a redirect after a post from another site would not carry the new cookie.
- The application a person is working in is chosen on the sign-in screen (`?app=`) and kept on the session. `POST /auth/application` changes it. Local services and commands use that application, so two applications that both list them no longer have to be named on every request. A token caller sends `X-Agent-Application` instead.

## Sign in with Google (Gmail)

`server.sso.google`, off unless `GOOGLE_SSO_ENABLED=true`. It can be on with Microsoft or on its own. In Google Cloud create an OAuth client of type Web, and set the authorized redirect URI to `callback_url` (it must end with `/auth/google/callback`). Put the client id in `GOOGLE_CLIENT_ID` and the secret in `GOOGLE_CLIENT_SECRET`.

- The reply is an identity token. Its signature is checked against Google's published keys, and the issuer, audience, expiry, nonce and `email_verified` claim are checked. The address is then allowed if its domain is in `google.allowed_domains` (gmail.com and googlemail.com when that list is left out), or it is in `allowed_emails` or `admins`.
- An empty `allowed_domains` list allows only the addresses named in `allowed_emails` and `admins`, so one Gmail account can be named.
- The same session cookie is used. Signing out ends this browser's session only, not the person's Google session.
- Who did it: runs record `launch.startedBy`, scenarios `createdBy` / `approvedBy`, drafts `createdBy` / `publishedBy`. A script using the token is recorded as `token`.
- Set up in Entra: create a separate Enterprise Application for the agent (do not reuse the product's own sign-in application), SAML, with Identifier = `SSO_ENTITY_ID` and Reply URL = `SSO_CALLBACK_URL`; keep the default claims (email is `user.mail`); download the signing certificate into `agent-config/sso/` and list it in `idp_certs`; turn on "Assignment required" and assign the people who should reach it. Add the new certificate to `idp_certs` before the old one expires (a warning is printed 30 days before).
- Limits: the record of logins in progress is in this process's memory, so a sign-in must finish on the server it started on (one server, or sticky routing). There are no roles: everyone who can sign in can do everything. Signing out ends this browser's session only, not the person's Microsoft session. A deleted or changed cookie secret signs everyone out.

## Review profiles: judging a pull request for what it is

A one-off data script and a payment service should not be scored by the same yardstick. Every standalone pull request review (console Review PRs, `npm run pr-review`) is done as a **profile**: what kind of change it is, and how much each of eight dimensions matters for it.

- Dimensions: correctness, tests, security, performance, scalability, maintainability, clarity and scope, release risk. Each has a base weight (they add to 1).
- Levels: **skip** (not assessed: the agent is told not to look, the score leaves it out), **relaxed** (counts for half; a blocker or major issue in it counts as minor), **normal**, **strict** (counts for 1.75x). The weights of what is left are shared out again, so the score is still out of 100.
- The rating is still computed in code, not by the agent (`ratePullRequest` in `src/features/pr-report/report.ts`). Issues in a skipped area are listed under "Not counted in the score" with the reason, so nothing is hidden.
- Each profile has a **bar**, the score a change of that kind should reach. The report says whether it did, and below the bar the verdict cannot be a plain approve. The agent is told that a 3 means acceptable for this kind of change, with the profile's own description (`context`) and any words the person adds.
- Built in (`src/features/pr-report/profile.ts`, nothing product-specific): standard, one-time-script, prototype, hot-path, security-sensitive.
- An application's `policy.yaml` `reviews:` can add profiles (`extends` a built-in, change levels, context, bar), replace a built-in by id, set a default, and set **rules**: when every changed file matches a rule's paths the profile applies by itself. A person's choice beats a rule; a person's own level changes apply on top of either, and what they changed is recorded with the review.
- Choosing: console (Kind of change, a four-level selector per dimension, an "About this change" line), `--profile=<id> --set=performance:skip,tests:strict --context="..."`, or `profile`, `levels`, `context` on `POST /api/pr-reviews`. `GET /api/pr-reviews/profiles?app=` lists them. A mistake is a 400 before the review starts.
- Reviews made before profiles show no profile and are not re-scored.
- Not done: the reviewer inside a story's run (`review-off/mild/strict`) still has its own levels and does not use profiles. Profiles are not learned from history.

## Posting only some of a review as comments

After a review the person chooses what to put on the pull request, instead of posting the whole report.

- Choose findings and questions (the report's own order is kept as the position, so sorting on screen cannot post the wrong one), optionally with the rating and summary on top and the person's own words. Each chosen finding can be reworded; an empty edit keeps the original, and an edit is capped at 4000 characters.
- Two shapes: a comment per finding (the default) or one comment holding everything. Each comment tags the pull request author (`authorMention` from the host, kept as `pr.mention` on the review) and carries only the finding in the reviewer's words, with no attribution line. `commentOnPullRequest(url, markdown, anchor?)` on the host puts a finding on its file and line where it can. Bitbucket does (`inline: { path, to }`); when it answers 400/404 because the line is not in the diff, the comment is posted generally with `path:line` in the words. GitHub, GitLab and CodeCommit post general comments only, for now.
- `src/features/pr-report/post.ts`: `planComments` (pure, posts nothing; the console shows its output as the preview), `postComments` (posts, records). A comment the host refuses does not stop the others; only what went through counts as posted.
- Each post is saved on the review (`posts`: who, what, how many, how many inline, how many failed). A finding already posted is refused unless the person asks to post it again, so a double click or a second tab does not repeat it. A second post for the same review at the same moment is refused (409).
- The text is scanned for secrets before it goes out (confirm 409 / block 422 by the application's policy).
- Surfaces: the report in the console (tick boxes, "Post comments on <host>", preview, reword), `POST /api/pr-reviews/post-preview` and `/post`, and `npm run pr-review -- post <review-id> --issues=1,3 --questions=2 [--summary] [--single]` (prints what it would post; `--yes` posts).
- Comments are posted with the agent's own account on the host, not as the person. The person's sign-in is kept in the record.

## Reference library, links, and the design system

Context for a story that is not a file on the person's computer. Everything added becomes an ordinary attachment (a copy under `outputs.attachments`, secret-scanned, converted to text by `saveExtractedText`, listed in the prompt), so the run pipeline did not change.

- **Reference library** (`src/features/references/library.ts`): the files in `<application>/references/`, with optional titles and descriptions in `references.yaml`. A story picks files from it on the form; `POST /api/references/attach` copies one into the attachment store. "Keep in library" saves an upload there (`/api/references/save`; the index is edited with the `yaml` document API so a person's comments survive, an index that cannot be read is never rewritten, an existing file is never overwritten). A broken index does not hide the files: they are listed by file name and the problem is said.
- **Links** (`src/features/references/fetch.ts`, `POST /api/references/fetch`): a public page, Markdown, text, PDF, Word, Excel, PowerPoint or image is fetched and attached. The server makes the request on a person's behalf, so it is strict: only http and https on ports 80 and 443, no credentials in the link, every address it connects to is checked at connection time (a custom DNS lookup, so a name that resolves to a private address is refused: loopback, RFC 1918, link-local and cloud metadata, carrier-grade NAT, IPv6 unique-local and mapped addresses), every redirect is checked again (at most 3), size and time are capped (8 MB, 20 s), and nothing of the person's is sent (no cookies, no authorization, no referrer).
- **What a server cannot read is said, not faked.** A claude.ai artifact is a loader whose content renders in a sandboxed frame after sign-in, and a Claude Design page is behind a browser check; Figma, Notion, Jira and Confluence, Google Docs and SharePoint need a login. Those links are refused with what to do instead (download the file and attach it, or keep it in the library). A page that is only a script shell (almost no text and a `<script>`) is refused for the same reason. A short page with no script is accepted.
- **Design system** (`src/features/design/index.ts`): `<application>/design/` with a `DESIGN.md`. Every prompt of a run of that application carries a DESIGN SYSTEM section (the files, read DESIGN.md first, follow it for UI work, say so in the completion report when the story conflicts or the system has nothing for it). The agent gets read access to the folder (`readableFolders`), a cloud agent that cannot open it gets DESIGN.md inline, and the in-run reviewer checks UI changes against it (a hard-coded value where a token exists is minor; breaking a "do not" rule is major). Tokens are read from `colors_and_type.css`, or from `tokens.css` when that is the file the application ships. Named color roles are preferred over numbered scales such as `--blue-60`.
- Not done: the library is per installation (a config folder), not shared through the database; references are not attached automatically to stories started from Jira (a Jira story's own attachments still are, and the design system always is); the design system is not synced with a claude.ai Design project (that is a separate sync the person starts).

## Voice and the assistant

For people who want to talk to the agent, and to make the console explain itself. It is all in the browser (`ui/src/voice`, `ui/src/components/voice`); the only server part is `ui.voice` in `agent.yaml` (`enabled`, `dictation`, `read_aloud`), passed to the console in the catalog and listed in the Security tab.

- **Dictation.** A microphone beside the main text boxes (the start box, notes, the story requirement, the review's "About this change", the comment note, the Epics fields). It uses the browser's own speech recognition (`SpeechRecognition`), so there is no server part, key or cost, and the agent never receives the audio. In Chrome and Edge the browser sends that audio to Google or Microsoft, which is why the first use shows a notice and asks for agreement (kept in the browser), why the Security tab says so, and why an installation can turn dictation off. It is hidden where the browser or the setting does not allow it. What is heard goes into the box as it is said, with spoken punctuation ("comma", "full stop", "new line", "new paragraph", "question mark") for English, and "proj 123" heard as PROJ-123 when PROJ is one of this installation's project keys. It is checked for secrets like anything typed.
- **The assistant** (Control or Command K, the sidebar, or the round microphone). Type or say what you want. It shows what it understood, offers what matches while you type, and lists what can be said. The grammar (`voice/commands.ts`) is plain pattern matching, not a model: predictable, offline, tested. It can go to a page, fill the start box with story or bug keys, fill the review box, open a run, say what is running, read what is on screen, stop reading, and show help. **It cannot start, post, merge, approve or deploy anything.** There is no such intent: "deploy PROJ-1 to production" is "not understood". Starting is always a click, and a spoken command is answered aloud.
- **Reading aloud.** A Listen button on a review and on a running story, and "read it aloud" for whatever is on screen (a page says what it would read with `useReadable`). Markdown, links and code blocks are cleaned for speech (`plainForSpeech`) and a long report is cut at a sentence. Reading uses a voice on this computer by default, so what is read does not leave it; an online voice is a choice in the settings and is marked. Long text is read in pieces, because Chrome cuts off a long utterance.
- **Saying what changed.** Optionally (voice settings), it says when a run needs approval, finishes or stops, even when the tab is in the background. The first look only sets a baseline, so opening the console does not read out history (`voice/announce.ts`).
- **Settings.** Language, the reading voice and its speed, announcing, and agreement to dictation, in a dialog from the assistant.
- Tested: the grammar, punctuation, joining, speech cleaning, voice choice, announcements (`test/voice.test.ts`), and in a browser with a fake speech engine standing in for the microphone (the real microphone and the browser vendors' recognition are not testable here). Not done: other-language spoken punctuation, wake words, hands-free confirmation of a start, and a voice for languages the browser has no local voice for.

## Second opinion from a different agent

A pull request review can also be read by another agent, so a Claude review gets Cursor's view and the report shows where they agree. (A story's own in-run review already had `review_account`; this is for the standalone review, console and `npm run pr-review`.)

- **Who.** `policy.yaml` `reviews.second_opinion`: `off` (default), `auto`, or an account id. `auto` is the first account on a different engine from the first reviewer, because the point is a different agent and not the same one twice (`resolveSecondAccount`; with no such account there is no second opinion, and it says so). A named account on the same engine is allowed with a note. The console and `--second=off|auto|<account>` override it per review. A mistake (unknown account, the reviewer's own account) is a 400 before the review starts. An application can set `off`: a second opinion roughly doubles a review's tokens, so it stays on demand (below).
- **How.** Both agents get the same prompt (profile and all) and run in parallel; the second is never shown the first's answer. If the first reviewer fails the review fails. **If the second fails or answers unreadably twice, the review still stands** and says the second opinion failed and why (`record.second.status`).
- **Comparing** (`src/features/pr-report/second.ts`, pure). Two findings are the same problem when they are on the same file within five lines or describe the same thing in their words; with no file, in the same area and alike enough. Each finding is matched at most once. The result: found by both, only the first, only the second, severity gaps of more than a step, the two verdicts (and which is stricter) and score gaps.
- **What is shown and what is rated.** The headline rating is the first reviewer's own and is not changed by the second's findings. The second opinion's own rating, verdict and "stricter" are shown beside it. `report.issues` becomes one list: the first reviewer's findings (marked "both agree", with the other's severity when it differs) then what only the second found, so a finding only Cursor raised can still be ticked and posted as a comment. Questions are joined and de-duplicated. The raw second report is kept at `record.second.report`.
- **On demand (the default).** After a review, a "Want another view?" box offers a second opinion with a choice of agent and a plain statement of the cost. `POST /api/pr-reviews/second-opinion` (or `npm run pr-review -- second <review-id>`) runs it in the background (`startSecondOpinion`): the record shows `second.status: running`, the console keeps the review readable and picks the result up when it is ready. It rebuilds the same prompt with the review's saved profile, so the two opinions are comparable. The review stores a fingerprint of the diff it read (`diffHash`); if the pull request has changed since (new commits), the second opinion is refused before any agent starts, and says to run a new review, because it would read different code. A failure leaves the first review exactly as it was and can be tried again; one second opinion per review. The first reviewer's findings keep their positions and what only the second found is appended, so anything already chosen or posted by position still means the same finding. Doing it up front (`--second`, the form, or `second_opinion: auto`) is still possible for people who want it on every review.
- **Cost.** About as many tokens as the review itself, and the console says so before asking. The Cursor side uses the Cursor account's own key or subscription.
- Not done: a third reviewer, weighting by track record, or letting the second opinion lower the headline rating (a disagreement is shown, not averaged).

## Token use, limits and quota warnings

**What it does.** Every agent call records what it used (tokens by model, cost, time), and the Usage page, a banner, the start forms and `npm run usage` compare that with limits you declare, so you are warned before a day's or a month's quota is used up.

**Where the numbers come from.** `src/connectors/engines/claude.ts` reads the SDK result (`modelUsage`, `total_cost_usd`) and, best effort, the provider's own plan windows (`rate_limit_event`, and the SDK's experimental `usage_…` call, which may change and is ignored if it fails). The SDK's totals are for the whole session, so a resumed session's result includes earlier turns: `src/platform/usage/recorder.ts` stores only the difference from what was already recorded for that session. Cursor reports no tokens, so its runs are counted in runs and time only ("unmetered"). Tokens are input + output + cache writes; cache reads are shown separately.

**Where it is recorded.** `src/connectors/engines/index.ts` wraps every runner in `recording()` (`src/platform/usage/wrap.ts`), which knows the account and the phase; `withUsageContext` (`src/platform/usage/context.ts`) tags the story, pull request or epic. Events go to the same kind of store as everything else: MongoDB `usage_events` and `usage_plans`, Postgres, or files under the state directory. A run is recorded once (by run id), and recording never gets in a run's way.

**Limits are declared, not discovered.** Providers do not say how much is left. `accounts.yaml` gives each account `plan`, `limits` (`daily_tokens`, `monthly_tokens`, `daily_cost_usd`, `monthly_cost_usd`, `daily_runs`, `monthly_runs`) and `month_starts_on`; `agent.yaml` `usage:` sets the time zone, `warn_at` (80), `critical_at` (95), `day_lead_hours`, `month_lead_days`, `enforce` and `retain_days`. An account with no limit declared can only show what it used, and the page says so. Claude subscription accounts also show the plan's own 5-hour and weekly windows, with their reset times, as last reported.

**Warnings.** Each limit is ok, warn, critical or exhausted. Beyond the percentages, the page projects the day's pace over the last three hours (warns if the limit would be reached within `day_lead_hours`) and the month's linear pace (warns if it would be reached `month_lead_days` or more before the month ends). Days and months follow the configured time zone, including daylight saving.

**Where you see it.** `GET /api/usage` (full report, cached ten seconds; `?fresh=1` skips the cache), `GET /api/usage/status` (what the banner polls each minute), the Usage page, a notice on the start forms for the chosen account, and `npm run usage [-- --account=<id>] [--json]`.

**Enforcement.** With `enforce: warn` (default) nothing is ever refused. With `enforce: block`, `POST /api/runs` answers 409 (`usage: true`) for an account that has used up a limit it declared, and the UI asks; sending `acknowledgeUsage: true` starts it anyway. Only runs started from the UI or API are checked: the command line, pull request reviews and epic planning are counted but not blocked. A scheduled run is checked when it is due, and a scheduled run on an account that has used up a limit does not start (it is marked "did not start" with the reason) because nobody is there to confirm it.

**What a real call showed.** A one-word Claude call and a follow-up on the same session were recorded as two events, and the second counted only what it added (the SDK's running totals were subtracted). The provider's `rate_limit_event` arrived with a status and reset time (`allowed`) but no utilization percentage, so a plan window shows a percentage only when the provider sends one (it does when you are close to a limit); otherwise the page shows "allowed" and the reset time. The experimental plan call returned nothing for this API-key account, so no subscription name is shown here. The scale of `utilization` (1 or less is read as a fraction) is still from the SDK's types, not from observed output. Cursor's lack of token reporting is from its SDK's types as well.

## Notifications

`src/platform/notify/` sends a Teams message when a run needs approval, finishes or fails, when a pull request review is done, and when a quota alert is new or gets worse. Each message carries what a person needs to decide: a bug investigation says the root cause, how sure it is, the likely files and the proposed fix; a fixed bug or a finished story says the pull request, whether the review passed, the test counts and where it was deployed; a failure says the stage it stopped at; a pull request review says the rating against the bar, the blocker, major and minor counts, the main findings and the size of the change, with the score drawn as a ring (a small PNG rendered in `notify/ring.ts`, in the console's colours, embedded in the card as a data URI because Adaptive Cards cannot draw charts). `npm run notify -- samples` sends a marked example of each. `settings.ts` reads `notifications:` in agent.yaml (the webhook URL comes from the environment variable it names, so the secret never sits in the file); `cards.ts` builds the Adaptive Card (pure, tested); `notifier.ts` posts it, drops the same message within an hour, and never throws; `quota.ts` decides which usage alerts are new. Runs are watched by one subscription to the run's event log in `pipeline/core/loop.ts` (`run_end`), so every way of starting a run is covered; a pause the person asked for sends nothing. The server checks quota every five minutes. `npm run notify -- test` sends a test card. Teams is the only channel so far, and it has been tested with a fake endpoint only, not a real Teams channel.

## The console's look and home page

The console takes one colour from the installation: `ui.theme.brand` in agent.yaml (a six-digit hex). `ui/src/shared/theme.ts` works out the shades for light and dark and the text colour that reads on it, so only that one value is set; without it the console is green. The font is IBM Plex, bundled with the console (no CDN). The home page shows what needs a person first (runs waiting for approval or stopped on a failure), then the start box, then today's figures (stories done, pull requests, reviews, tokens), what is running, what finished, and today's quota. Its numbers are worked out in the browser from the runs and reviews already loaded (`features/home/dashboard.ts`, tested), and usage comes from `/api/usage`. Checked in a browser against fake runs in light and dark; not yet against a live listener.

## Themes and languages

Each person chooses a language, light or dark (or follow the system), and an accent colour in Preferences (the gear in the sidebar). The choice is kept in the browser (`localStorage`), so it is per person and per device, and nothing is stored on the server. The installation's own colour (`ui.theme.brand`) is the default accent. Dark is a class on `<html>` (`ui/src/shared/theme.ts`, `shared/preferences.tsx`), not a media query, so it can be switched by hand.

Translations live in `ui/src/i18n/locales/` (English is the source, `en.ts`; Spanish, French, German, Hindi, Arabic and Urdu). A key missing from a language shows the English text. Arabic and Urdu set `dir="rtl"` on the page, and the console's left and right spacing uses logical (start and end) classes so it mirrors. Relative times use `Intl.RelativeTimeFormat`. To add a language, copy `en.ts`, translate the values, keep the `{placeholders}`, and register it in `locales/index.ts`; `test/i18n.test.ts` fails if a language has a key English lacks, drops a placeholder, or leaves any English key untranslated.

What is translated: the sidebar, the home page and dashboard, the usage page and banner, the preferences, and run status names. What is not: the other screens (the run view, forms, review, epics, guide), anything the server writes (quota messages, errors, the grooming and review text), the installation's own headline and intro in agent.yaml, and voice commands (they still understand English). The Spanish, French, German, Hindi, Arabic and Urdu texts were written by Claude and have not been reviewed by a native speaker.

## WhatsApp

Over the Meta WhatsApp Cloud API. Configured by `whatsapp:` in agent.yaml; the secrets are named by environment variable (`WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET`, optionally `OPENAI_API_KEY` for voice notes) and are removed from the environment of every agent run and test suite, like the other service tokens. It is off until the access token and phone number id are set.

- **Who.** Only numbers listed under `whatsapp.people` are answered; anyone else gets no reply at all, and the attempt is recorded. A `viewer` can ask for status, details and usage. An `approver` can also start a story, review a pull request, approve and pause.
- **Confirmation.** Starting and reviewing (they spend quota) and typing "approve" are each confirmed with a tap on a button. A confirmation belongs to the person it was asked of, works once, and expires after ten minutes. The Approve button on an alert is itself the person's choice, so it approves at once.
- **Which gates.** `approve_gates` (default implementation and pull request) says what can be approved from a phone. Merge and deploy approvals stay in the console unless added.
- **Alerts.** WhatsApp is a channel of the notifier (`platform/notify`), so it gets the same events as Teams: needs approval (with Approve and Details buttons), failed, completed, quota. Outside WhatsApp's 24-hour reply window a business may only send an approved template: set `whatsapp.template` (two text parameters, title and text) or those messages fail and are logged.
- **Morning summary.** `digest_at` sends once a day, in `usage.timezone`, what finished, what waits and what runs, with the quota.
- **Voice notes.** Off unless `voice_notes` is set. The audio is sent to OpenAI to be turned into text, echoed back ("I heard: …"), and then handled like typed text, so a start still needs the tap.
- **Security.** Every webhook POST is checked against Meta's `X-Hub-Signature-256` with the app secret before anything is read (no secret configured means every POST is refused). A retried message is handled once. Every action is appended to `<state>/whatsapp-audit.jsonl` with the person and the last four digits of the number.
- **Code.** `platform/whatsapp/` (settings, Cloud API client, signature check, the alert channel), `interfaces/whatsapp/` (inbound parsing, commands, the bot, the digest, transcription), `interfaces/server/whatsapp-api.ts` (the webhook at `/webhooks/whatsapp` and what the bot may do in the server).

Tested with fakes only: signatures, parsing, the bot's rules, the HTTP webhook, and the exact request shapes. It has not been run against Meta, and the transcription and the template fallback have never been tried for real. Set-up: create a Meta app with the WhatsApp product, add a phone number, subscribe the webhook to `messages`, and point it at `https://<public host>/webhooks/whatsapp` with the verify token.

## Teams chat bot

The same bot as on WhatsApp (`interfaces/chat/`: commands, the viewer and approver roles, tap-to-confirm, the gate rule, the morning summary), reached through Microsoft Teams. It is separate from the channel webhook in `notifications:`, which only posts alerts to a channel. Configured by `teams:` in agent.yaml; the secrets are `TEAMS_APP_ID`, `TEAMS_APP_SECRET` and `TEAMS_TENANT_ID` (also removed from agent and test child processes).

- **How it connects.** An Azure Bot (single tenant) with an Entra app registration, whose messaging endpoint is `https://<public host>/webhooks/teams`. Microsoft calls that endpoint for every message. Replies and alerts are sent back through the Bot Connector with a client-credentials token.
- **Verification.** Every request carries a JWT. `platform/teams/auth.ts` checks its RS256 signature against the Bot Framework's published keys, the issuer, that the audience is our app id, expiry, and that its service address matches the one in the message. A message that fails any of these is refused with 401 and nothing in it is read. The message's tenant must be ours.
- **Who.** `teams.people` lists work emails (or Entra object ids) with a role. The activity carries only an opaque Teams id, so the bot asks the Bot Connector who that member is, and matches the email. Anyone not listed, or from another tenant, gets no reply; the attempt is recorded in `<state>/teams-audit.jsonl`.
- **Where.** Commands are taken only in a one-to-one chat. In a channel or group chat a listed person is told to write privately and nothing is run. The buttons on an alert are Adaptive Card `Action.Submit` buttons.
- **Alerts reach only people who have written to the bot once.** Teams lets a bot message someone only in a chat it already has, so each person's chat is remembered (`<state>/teams-conversations.json`) when they first write. Until then an alert to them is logged as not deliverable. Pushing the bot to people without that first message needs the app installed for them (a Teams app policy or Graph proactive install), which is not built.
- **No voice notes.** Teams does not send them to bots.
- **Code.** `platform/teams/` (settings, token check, Bot Connector client, conversation store, alert channel), `interfaces/teams/inbound.ts`, `interfaces/server/teams-api.ts` (the endpoint), shared with WhatsApp through `interfaces/server/chat-actions.ts`.

Tested with fakes only, including a real signed JWT and a full request through the endpoint (strangers, other tenants, channels, taps, and bad tokens). It has not been run against Microsoft, and the app package from `npm run teams-app` (manifest with placeholder icons, written to `<state>/teams-app.zip`) has been checked as a valid zip but never uploaded to Teams.

## Messaging security, and running it for one person

**What is protected, and how**
- **Only Meta or Microsoft can talk to the agent.** WhatsApp: every POST must carry `X-Hub-Signature-256` made with the app secret (constant-time check; no secret means everything is refused). Teams: every POST must carry a Bot Framework JWT checked against Microsoft's signing keys (signature, issuer, our app id, expiry, matching service address), and the message must come from our tenant. A failed check answers 401 and the body is never read.
- **Only the people listed.** Anyone else gets no reply at all, so a stranger learns nothing; the attempt is recorded. Each person has a role: a viewer can only look.
- **The console is not exposed.** `server.webhook_port` starts a second listener on `127.0.0.1` that serves only the two webhooks. Point the tunnel at that port: the console and API are on another port, bound to nothing the tunnel can reach, and the console port does not serve the webhooks. If `webhook_port` is not set the webhooks share the console port, and the agent warns at start-up.
- **Replies go only to Microsoft.** The Teams reply address comes from the message and the bot's token goes with every reply, so it must be https on a Bot Framework or Teams host (no credentials in the URL), or the message is refused before the token is checked.
- **Nothing happens by accident.** Starting, reviewing and typed approvals are confirmed with a tap that belongs to the person it was sent to, works once, uses a random 64-bit token, and expires in ten minutes. A tap on an alert approves that one step. Only the gates in `approve_gates` (default implementation and pull request) can be approved from a chat; merge and deploy stay in the console. Set `approve_gates: []` to allow no approvals from chat at all.
- **Limits.** A person can send 30 messages in ten minutes (then they are told once and the rest are recorded, not acted on). A webhook body over 1 MB is refused unread, and a flood from one address or in total gets 429. A retried message is handled once.
- **Records.** Every action, refusal, ignored sender and rate limit goes to `<state>/whatsapp-audit.jsonl` or `teams-audit.jsonl` (numbers and accounts are masked), with the person who confirmed it. The agent's own run record shows who started a run (`whatsapp:Ana`, `teams:Ana`). State files are written with mode 600.
- **Secrets.** Keys are read from environment variables, never from agent.yaml. They are removed from the environment of every agent run and test suite. `enabled: false` under `whatsapp:` or `teams:` turns one off without touching its keys.

**What this does not protect against**
- Someone who has a listed person's unlocked phone or Teams session can act as them, within the role and gates allowed. Keep roles minimal and `approve_gates` short; a stolen WhatsApp number (SIM swap) is the weakest link, which is another reason merge and deploy stay in the console.
- What is said travels through Meta or Microsoft (story keys, titles, run status, review summaries), and a voice note goes to OpenAI. Do not turn on what you would not put in a message to those companies.
- The bot's rules were tested with fakes and a locally signed token, not with real Meta or Microsoft traffic. Treat the first live days as a pilot.

**For one person, on your own machine** (nothing leaves except what you choose)
1. *Alerts only, no public address.* Set only the Teams channel webhook (`notifications`) or the WhatsApp token and phone number id, and list yourself. The agent only sends out; Meta and Microsoft never call it. You get the alerts, but the Approve buttons and chat commands need the next step.
2. *Chat commands and approving, with a tunnel.* Keep `server.webhook_port: 8789`, list only yourself as `approver`, and run a tunnel to 8789 only, for example `devtunnel host -p 8789 --allow-anonymous` (anonymous because Meta and Microsoft cannot sign in; the signature and token checks are what protect it) or `ngrok http 8789`. Use the tunnel's `https://…` address as the WhatsApp webhook URL (`/webhooks/whatsapp`) and the Azure Bot messaging endpoint (`/webhooks/teams`). Stop the tunnel when you stop working and nothing is reachable.
3. *WhatsApp without a business.* The Meta developer app gives a free test number that can message up to five numbers you verify yourself, which is enough for one person. *Teams without anyone else:* an Azure Bot on the free tier, single tenant, installed only for you (a custom app upload needs your tenant to allow it, or use a Microsoft 365 developer tenant).

## Scheduling bugs and pull request reviews, and quiet hours

**Sequences.** Several stories can be built one after another without an epic: list them on the Schedule screen (now or at a time), or choose "In sequence" in the full form. They run in the order given, each an ordinary run with the settings asked for. With "Build each story on the one before", a story starts from the branch of the last finished story and its pull request still goes to the base; once that story is merged, the next starts from the base. A story that fails or waits for approval holds the rest back until its run is finished or it is skipped. Sequences are kept in `<state>/sequences.json`; after a restart the interrupted story continues. The code is `features/sequences/`. It needs no intake and changes no tracker status.

**Quick runs.** `--only=pr-only` ("Pull request only" in the console) writes the code and its unit tests and opens the pull request, and writes nothing to the tracker. In any other mode, each step, sub-task, the comments (`tracker-comments`) and the status, dates and fields (`tracker-updates`) can be left out with `--skip`, or unticked in the form.

**Scheduling.** The Schedule screen (and `POST /api/schedules` with a `kind`) schedules four things: a story to build, a bug to investigate, a bug to fix, or a pull request to review (`story`, `investigate`, `resolve`, `review`). A story or bug is a run exactly as if it were started at that time (an investigation or a fix is the same request with `only: investigate-bug` or `resolve-bug`); a review is started the way the console starts one, with one schedule per link. The request is checked when it is scheduled, so a wrong key or an unreadable link is an error then, not at 3 am. A schedule is kept in `<state>/schedules.json`, so a restart does not lose it, and one missed while the listener was down starts as soon as it is back. A scheduled run is checked against the quota limits when it is due, because nobody is there to confirm. The machine and the listener must be on: nothing starts if the computer sleeps, so turn its sleep off.

**Quiet hours.** `notifications.quiet_hours` (from, to, timezone, urgent) holds every message instead of sending it while the hours last, and sends one "While you were away" card when they end: what needs you first, then what failed, then reviews, quota and finished work, listed once each. Events named in `urgent` are still sent at once. Held messages are kept in `<state>/notify-held.json`. The listener sends the summary, so it must be running when the quiet hours end; a message held by a run started from the command line waits for it. Quiet hours apply to every channel (Teams, WhatsApp, the Teams bot).

## Who can change what: personal settings and installation settings

**Personal, in the console, against the signed-in person.** The Settings page (the gear in the sidebar) lets each person choose their own alerts: which events they hear about, whether that is only what they started or asked for or everything, the quota level, quiet hours (with their own time zone and which events still come at once), and their own Teams Workflows link. They are kept in the shared records database (`user_settings` in MongoDB or Postgres, or a file in the state folder), keyed by the signed-in identity. Under single sign-on that is the person's email, taken from their session and never from the request, so nobody can read or change anyone else's. Without single sign-on there is only one shared identity (`console` or `token`) and the page says so.

**Installation, not in the console.** Tokens, keys, app secrets and addresses (Jira, source control, Meta, Azure, OpenAI, the Entra app) stay in `backend/.env` and `agent.yaml`, set by whoever runs the agent. The Settings page shows only whether each is set (`GET /api/setup/status`), never a value. The reason is what the agent can do with them: a page that anyone signed in could use to read or replace the credentials it acts with, or to point its tokens at another address, is a larger risk than editing a file is a nuisance. The people allowed to message the agent on WhatsApp or Teams, and their roles, are also installation settings for the same reason.

**The one secret a person does set.** A personal Teams link is a secret (anyone holding it can post to that person's chat), so it is sealed with AES-256-GCM using `SETTINGS_ENCRYPTION_KEY` before it is stored, is never sent back to the browser (only that one is saved, and its host), and is checked again before every post: https, a Microsoft Workflows or webhook host, no credentials in the address, no IP address, the normal port, and no redirects followed. An administrator can allow another host with `notifications.webhook_hosts`. Without the key the server refuses to store a link. If the database is read, the links cannot be; if both the database and the key are taken, they can.

**How alerts reach people.** `platform/usersettings/delivery.ts` is a notification channel of its own: each message carries who started the run or asked for the review (`owner`), and each person gets it if the kind and the scope they chose match, held for their own quiet hours and sent as one summary after. It is separate from the installation's channels and quiet hours (`notifications:` in agent.yaml). A run picked up from Jira, or started over WhatsApp or Teams, has no console identity, so only people who chose "everything" hear about it.

## Test data that belongs to a run

Every run of the integration suites gets an execution id (`QA-<story>-<time>`, `pipeline/testing/executions.ts`). The suites and services are started with `QA_EXECUTION_ID`, `QA_CREATED_BY` and `QA_IS_TEST_DATA`, and the agent that writes tests is told (from the application's `testing.data.contract` in policy.yaml) to create data only through the repository's own factories and to stamp every record with `qaExecutionId`, `isTestData: true` and `createdBy: "autonomous-qa-agent"`. When the suites finish, `pipeline/stages/qa-data.ts` counts the records carrying that id in the test database and removes them according to `testing.data.cleanup`: `on_pass` (default) removes them when the tests pass and keeps them when they fail, so a failure can be looked at; `always` and `never` do what they say. The count and what became of it are saved with the test run, written in the Jira comment, and shown on the Tests tab.

Safety: it connects only to the database in `TEST_MONGODB_URL`, and only if that passes the test-database checks (name ends in `_test`, this machine, not an admin account); it removes only records whose `qaExecutionId` equals this run's id, and refuses an id that is not in the expected form, so it can never run with an empty filter; and it never stops a run (a failure to count is recorded as "not counted"). It needs the application's `policy.yaml` to have `testing.database`. Data created in a deployed environment's own database (the deploy tests) is not counted or removed, because that database is not the test database.

`npm run test-db -- executions` lists runs that left data behind, `cleanup <id>` removes one run's data, `purge --older-than=7d` removes older ones.

What this does not do: it cannot stamp records the application creates by itself, only what the factories create; a suite that inserts documents without the stamp leaves them behind and they appear nowhere in the count. Tested with an in-memory fake of the database, not against MongoDB.

## Run tests from the console

The Run tests page (`#tests`) runs an application's browser tests on this machine or on a deployed environment, signed in as the person's own test accounts, for a story they search for or for all tests.

- **Environments are the installation's, not the page's.** `testing.qa.environments` in the application's policy.yaml lists each one: the integration suite whose command and folder it runs, the roles (the Playwright projects, such as customer and seller) with their UI addresses, and `api_hosts`, the only hosts a sign-in may go to. A run sets `E2E_ALLOWED_API_HOSTS` from that list, so a UI that looks local but calls another environment is stopped before the password leaves the browser. People cannot change these from the page.
- **Accounts.** Each person saves a test account per environment and role (`PUT /api/qa/accounts`). The email is kept as is; the password is sealed with `SETTINGS_ENCRYPTION_KEY` like the personal Teams link, is never sent back, and is used only to build that person's run. Runs and accounts are per signed-in identity, so nobody sees or uses anyone else's. Without single sign-on everyone is the same identity, and the page says so.
- **Story search.** `GET /api/qa/stories?q=` uses the tracker's `searchIssues`: an issue key, a number, or words of the title, with only letters and digits reaching the search (stories, bugs and tasks, newest change first). Picking a story runs `--grep=<KEY>`, so the tests whose title carries the key run (the convention the agent uses, `KEY-TC1 …`); with no story every test of the environment runs. A story with no such tests says so instead of failing.
- **The run.** `pipeline/testing/qa-run.ts` builds the suite from the application's own (folder, setup, time limit) with this environment's addresses and this person's accounts and nothing of the suite's own logins, runs it with the normal runner, and one run at a time per environment (accounts are shared). Progress is polled every two seconds. A run for a story is saved with the story's other test results (the Tests tab and Jira comment use the same record).
- **Account lockout.** The environments' accounts lock after 3 failed sign-ins, so the test project stops after one failed sign-in and writes a marker. The marker goes in a folder per person and environment (`E2E_STATE_DIR`), the run shows "Stopped: the sign-in failed", and the stop is lifted when the account is saved again or by "Lift the stop".
- **Data.** These runs only read. Nothing in them creates or changes data in a shared database.

Checked: the unit tests (policy, command and suite building, sealed accounts, every outcome of a run), the page in a browser with a fake runner, and one real run on the local stack (one story, its tests passed, saved with the story). Not yet run through the console against the sandbox.

## Test cases: one plan per story, shown the same everywhere

A story has one stored test plan (`pipeline/testing/story-cases.ts`, written by the test design stage). Every surface reads that plan, so a story started from Jira and the same story started from the console list the same cases with the same ids (`KEY-TCn`).

- Jira: the test design comment lists every case (`testPlanComment`); the test run comment lists passed, failed and manual cases.
- Console: the Run tests page shows the plan with the latest result for each place a case ran ("Before the pull request" or an environment name). A "Design test cases" button appears when no plan exists.
- Running: locally or on a configured environment (`testing.qa.environments`), with `--grep=<KEY>` so only that story's tests run. An optional "post to Jira" tick announces the run on the story.
- A test carries its case id in its title; that is how a result is matched to a case.
- A suite that failed overall does not vouch for its other cases (`caseResults`), so a case is never shown as passing on weak evidence.
- Counts: a case that failed anywhere counts as failing; passed somewhere and failed nowhere counts as passing; otherwise not run yet.

## The isolated test stack

Browser tests that write data run against a stack of their own: the API from the run's branch on its own port with a database whose name ends in `_test`, and the UI from the run's branch on its own port, built with a test stage that points at that API. The isolated suite uses the test-stack accounts, and the login guard allows only that API, so a UI that fell back to a shared environment is refused.

The test database starts empty. `npm run test-db -- seed` fills it once from the local application database (`testing.database.seed.source_env`, read only, local only, runtime collections left out). `--replace` clears the copied collections first.

Three things a branch UI needs before it can be tested against the isolated API, all set in the services' env in `testing.yaml`: the UI's public URL (the bundler loads the page's scripts from it, so without it the isolated page runs whatever the shared UI is serving), the API's allowed origins (the API only answers the origins it lists), and a free websocket port. The login guard refuses to send a password while the public URL is wrong.

## The `full-qa` profile

A story with the label `full-qa` gets the whole test story in one run: test design from the criteria, a test written by the agent for every designed case that has none (`--write-tests`), the related unit tests plus the browser tests on the isolated stack (`--with-suite=ui-e2e-isolated`), up to two rounds of fixing failures or writing missing tests (`--fix-attempts=2`), and one report on the story. The report lists every case with its result and, for each failure, a likely cause (`pipeline/testing/triage.ts`, guessed from the error text). `--write-tests` and `--fix-attempts=N` can be used on any run and override `integration_testing.write_tests` and `max_fix_attempts` for that run only. No approval stops.

## Worktrees: sharing installs and purging old runs

A run works in its own worktrees (`isolation.mode: worktree`). A repository can list `share` rules in `application.yaml`: an installed folder (usually `node_modules`) is taken from the main checkout instead of installed again, but only when the files named in `same` (package.json and the lockfile) are identical in both, the folder is ignored by git, and the worktree has none yet. `hardlink` copies the folder as hard links (no extra space; changes in the worktree do not reach the main checkout) and `link` points at the main folder itself. Setup commands containing `instead_of` are skipped when the folder was shared; if any check fails the run installs as before and logs why (`platform/workspace/share.ts`). A Python repository needs none: `uv sync` links from uv's own cache.

`npm run isolation -- purge [--older-than=7d] [--dry-run]` removes the worktrees of old runs where nothing would be lost: no uncommitted files and every commit on the remote. A run that is working or was saved in the last two hours is left alone. Branches are never deleted, and each kept folder is listed with the reason.

## Base branch per repository

`default_branch` in `application.yaml` is the branch stories start from and pull requests go into. A repository can have its own with `base_branch`, for a repository whose real work is not on that branch (`platform/workspace/bases.ts`). The worktree of a repository starts from its base, its pull request is opened into it, the change is diffed against it (suite selection, review), and the prompts name each repository's base when they differ. An explicit base for one run (`--base`, or the story's Target branch field) is used for every repository and sets the per-repository bases aside. The release check tests each repository's base against the environment's `allowed_base_branches`. `npm run isolation -- check` verifies that every base exists on origin.

The same purge is on the console: Settings has a "Disk space: runs' worktrees" card (`GET /api/workspaces`, `POST /api/workspaces/purge`, `interfaces/server/routes/workspaces.ts`). It lists each run's size and age, enables the checkbox only for a run that is safe to remove, and shows why the others are kept. The server applies the same safety check as the command, whatever the request names, so a run with uncommitted files, unpushed commits or work in progress is never removed from the page.

## Refine story

Refine is a label (`refine-story`) and rewrites; grooming is a status (`Grooming`) and only checks. They share one checklist, so a refined story passes grooming. See "Which trigger to use" in `writing-stories.md`.

A story can be rewritten in the application's own format (`applications/<id>/templates/jira-story.md`: title, user story, context, acceptance criteria, technical notes, out of scope) before it is built. The agent writes the rewrite from what the author wrote and what the comments settled, reading the code only to name real screens and modules; what is unknown is marked `TO CONFIRM` and listed as questions, never guessed (`pipeline/grooming/refine.ts`). The rewrite is scored with the same checklist as grooming, before and after.

Applying it keeps the original in a comment first, then replaces the title and description, then comments what changed. If the original cannot be saved, the story is not touched.

Two ways in:
- **Jira:** put the label from `intake.refine.label` (default `refine-story`) on a story. The intake finds it (by poll, or by webhook), refines it, and takes the label off. A story that also sits in the trigger status is refined first and built after. A story the rewrite could not finish (it marked `TO CONFIRM`) moves to the intake's `needs_info_status` (`intake.refine.needs_info`), and the comment tells the author to answer in a comment and put the label back: the next rewrite reads the answers and keeps only the questions still open. A workflow that refuses the move leaves the story where it was. A failure leaves the label and says so in a comment, and is not retried in a loop. `intake.refine.apply: false` only posts the rewrite as a comment.
- **Console:** Refine story (`#refine`) searches for the story, shows the rewrite beside the original, lets the person edit it, and applies it (`/api/refine`, `pipeline/grooming/refine-jobs.ts`).

## Create stories from an epic (Jira)

An epic in Jira with a requirement attached (page, document, deck, spreadsheet, text) or written in its description is turned into stories by
putting the label `create-stories` on it, or by commenting `create stories` (words after it, such as `create stories: web only`, are a focus).
`features/epics/from-epic.ts` downloads the attachments, reads them with the description into one requirement, checks it for secrets (a
requirement with one is refused), plans the stories in the application's format with the same planner the console uses, creates them under the
epic with `publishDraft`, and the intake comments what was made and takes the label off. A failure is said on the epic and the label stays.
`intake.stories` in `agent.yaml` turns it on (`publish: false` only plans, for review under Epics). It has a planning slot of its own (one at a
time), so it never waits behind a run. A comment trigger counts only a person's comment newer than the epic's last handling (`epic-requests.json`).

## Ad hoc change

A request with no story ("add the Order Summary tab back in Sandbox") from the console's **Ad hoc change** screen (`features/adhoc`, `routes/adhoc.ts`).
The person picks an application, a repository and a branch, and writes the request. The agent works in its own worktree of that branch
(`<isolation.root>/adhoc-<id>`), is told not to commit or push, and stops. The diff is shown; **Approve and push** commits it and pushes
`HEAD:refs/heads/<branch>`; **Discard** removes the worktree and the work branch. Nothing else is touched: no story, no pull request, no tracker.

Safeguards: only branches in `delivery.adhoc.push_branches` (application's `delivery.yaml`) can be chosen, checked again at approval; the push is
never forced, and if the branch has commits the change was not made on, nothing is pushed; the request is scanned for secrets first; a request
that was running when the server stopped is marked failed. Records are `<state>/adhoc/<id>.json`.

### Ad hoc change from Jira

Create a Task, write the request, name the repository and branch in the description (`Repository: app-ui`, `Target branch: <branch>`, or fill the
Target branch field), and put the label `adhoc-change` on it (`intake.adhoc` in `agent.yaml`). `features/adhoc/jira.ts` takes the task on the next poll
(the label comes off first, so it is never taken twice) and starts the same change as the console. It comments what changed and waits. A comment that
starts with **approve** (from someone in `intake.adhoc.approvers`, or anyone when that is empty) pushes it to the branch; **discard** drops it. When
the application's `delivery.adhoc.deploy_environment` is set, the pushed branch is then built by that environment's Jenkins jobs for the changed
repository, and a last comment says how it went. Each step is said once on the task, kept in the record (`reported`), so a restart repeats nothing.
Approving in the console does the same push and deploy.

### Telling people

An ad hoc change sends an alert through the same channels as every other event (Teams, personal alerts, WhatsApp; `features/adhoc/notice.ts`): ready to approve
(event `needs_approval`), pushed or deployed (`completed`), and a failed change or deploy (`failed`). It goes to whoever started it; a change started in Jira
goes to `intake.adhoc.owner` (a console sign-in), since Jira does not say who the console knows. People who chose to hear about everything get all of them.
The console shows an amber count on **Ad hoc change** while changes wait for approval, and a blue one while one is being made or deployed.

A run that only reads (the `investigate-bug` label, `--only=analysis`, `--plan-only`) needs no target branch even when the application requires one for building: it opens no pull request, so the intake does not ask (`readsOnly` in `pipeline/intake/intake.ts`).

The older `security.secrets` policy (`policy.yaml`) decides what happens when a secret is found in what is about to be sent: `confirm` (a person must say to send it; a Jira story is held back because nobody can be asked), `block` (never sent), `off`, and `mask`. Under `mask` a secret or personal value is not a reason to stop: it is replaced by a stand-in before anything reaches the agent and the run goes on (`refusesSecrets` in `platform/security/settings.ts`). An application chooses `mask` when a run should continue with the stand-in.

## UI design audit and the design system

`features/ui-audit` audits an application's interface against its design system, on a branch of its own. The application's `policy.yaml` `ui_audit:` names the repository, the
interface folder, the branches an audit may start from, the design system folder (`design/<folder>`, with `colors_and_type.css`), parts to offer, and checks (a build).

1. **Find.** `tokens.ts` reads the design tokens; `style.ts` reads a stylesheet (CSS or Sass) as declarations under selectors; `detectors.ts` finds raw colors, spacing, font sizes,
   weights, families and radii off the scales, disabled states dimmed with opacity or blocked with pointer-events, and removed focus outlines. A script fixes only the colors that are
   exactly a token's color, written outside any function, where the token is defined in the application's own stylesheets (else the value would be empty).
2. **Fix.** The agent (in the work queue, kind `audit`, working only in the audit's own copy) fixes what is left, told the rules, the tokens that exist and the design
   system's per-component recipes (the `... Claude Code prompt.md` files).
3. **Guard.** `gates.ts` checks the diff, not what the agent says: *scope* (only allowed stylesheets in the chosen scope; no package, lockfile, test or configuration; nothing deleted or renamed),
   *library* (no package or lockfile change; no file starts or stops importing a package), *functional* (a component's syntax tree, with className, style and aria-label left out, is identical;
   no stylesheet changes display, visibility, pointer-events, position, overflow, z-index or content, or sets opacity 0) and *breaking* (no class, id, Sass variable, mixin, keyframes or export
   removed). A file that breaks one is put back (to the script's own safe result when the script had changed it). Guardrails are always on unless `allow_relax` is set.
4. **Test and fix again.** After each fix the build (`checks:`), the tests around the change (`tests:`, where `{files}` is the changed files, for example jest `--findRelatedTests`) and the application's
   integration suites named in `e2e_suites:` (a Playwright login-and-screens suite on the isolated test stack, under the `test-stack` lock) run on the audit's copy. Each is also run once before on the
   untouched files, so a failure that was already there is not blamed on the change. Anything that passed before and fails now goes back to the agent (same conversation, `followUp`) with its output, the
   guardrails run again, and the tests run again, up to `fix_rounds` (default 3) times. Each round is in the report, the console and the Jira comment; what still fails after the last round is said plainly.
5. **Prove.** The results are compared with the starting point, so only a worse result counts. Pictures before and after are taken when `capture:` names a suite. `report.ts` writes
   REPORT.md (verdict, guardrails, findings before and after, files, put back, checks, open decisions), shown in the console and posted as a coloured Jira comment.
6. **Approve.** Nothing reaches the remote until a person approves (console button, or a Jira comment starting `approve`). Then only the audit's own new `ui-design-audit/<KEY>-<id>` branch is pushed (never the base),
   the commit message starts with the Jira key the audit was run for (the task it came from, or the key typed in the console; a fix audit cannot start without one, and no key is set in any configuration), and one pull request is opened into the base. The diff is checked again first.

The console's **Design system** screen (`features/design-system`, `GET /api/design`) shows the design system: tokens, components, specimens, screen specs, recipes, the rules checked. Its pages are served at
`/design-files/<signed token>/...` (a link good for an hour, signed with a key kept on this machine), sandboxed with a Content-Security-Policy so a page cannot reach the console, with a small in-memory storage
added because a sandboxed page has none. From Jira: label `ui-audit` (`intake.ui_audit`), with `Base branch:` and `Scope:` lines in the description.

## Data protection

Everything sent to an agent is checked first, so personal and secret data never reaches the model provider in the clear (`platform/privacy`). The agent runners are
wrapped once, in `agentRunners` (`connectors/engines/masking.ts`), so every prompt and follow-up passes through, whatever started it: a run, a bug, a PR review, a refine, a story
plan, an ad hoc change, a data question. Files the agent reads from disk are checked too (`platform/privacy/files.ts`): downloaded Jira attachments, attachments added to a run, and the
text of documents turned into requirements. A text file is rewritten with stand-ins in place; a picture, scan or other binary file cannot be read, so it is listed as not checked (or left
out with `privacy.binary_attachments: skip`) and never claimed to be clean.

`masker.ts` finds, by the shape of a value and the name of its field: emails (not made-up test domains), phone numbers, bank accounts (IBANs must pass the check digits; labelled account numbers),
payment cards (Luhn), national and tax ids, person names in fields (`firstName`, `contact name`, ...), dates of birth, postal address fields, public IP addresses, and secrets (the patterns
in `platform/security/secrets.ts`). A value becomes `[KIND#xxxx]`, a keyed hash (the install's salt, kept only on this machine) of the value, so it is stable and cannot be looked up.
It cannot find a name written inside a sentence, or anything in a picture; the console says so. `privacy.mode` is `mask` or `block` (stop the work); there is no off.

Only counts are kept: `<state>/privacy/<piece of work>.json` holds, per run, review, plan or question (named by the usage context), the number of checks, items masked by kind and by source,
a few masked samples, the files not checked, and the number stopped. Never a value. They are shown on the console's **Data protection** page (what is covered, what is not, recent work, and a live
check that runs made-up personal data through the real masker, `GET /api/privacy/selftest`), in the run's sidebar, and as a comment on each story when a run ends
(`features/privacy/report.ts`, posted once and again only if there is something new; `privacy.report_in_tracker`). The comment is laid out as a report: a coloured panel with the verdict and a status label, a figures table, a table of what was masked by kind with icons and a share bar, where it was found, a masked example, a warning panel for files not checked, and how to read it. `connectors/trackers/jira/markdown.ts` supports this with `:::panel <type>` blocks, `:::table` blocks (a real table with a header row), `{status:<colour>|TEXT}` labels and `---` rules. Data questions say it in their Jira answer.

## The data guide

Answers a manager's questions about the application's database (`shop`): what a field or collection means, where it is written and read, which screen or
report uses it, and, when the database is connected, how many records have something (`features/data-guide`). It is asked from the console's **Ask about data**
screen, or in Jira by a comment on any issue that starts with `ask data` (`intake.data` in `agent.yaml`); the answer is posted as a reply on the same issue, and a
later `ask data` comment there is a follow-up in the same thread (`features/data-guide/jira.ts`, one answer per comment, kept in the record so a restart repeats nothing).

The agent reads the code in the workspace (read-only phase) with the team's dictionary (`data.glossary`, a file in the application's folder) and the notes people add from
an answer. When it needs a number it asks for ONE read-only query at a time as a json block; the server checks it (`query.ts`) and runs it:

- **Only what the policy lists.** `data:` in the application's `policy.yaml` names the collections, the fields each may use (or all but masked), the masked fields (personal or secret,
  never used and never returned), and the categorical fields whose distinct values may be listed. A `$lookup` may only reach another listed collection.
- **No writes, no code, no open documents.** A pipeline may use `$match $group $project $sort $limit $skip $count $unwind $addFields $set $lookup`; `$where $function $accumulator $out $merge $getField
  $objectToArray $replaceRoot $$ROOT` and the like are refused. A masked name anywhere in a path (`contact.email`), as a key or a `$field`, is refused.
- **Totals only unless `allow_rows: true`.** Without it `find` is refused, an aggregate must group or count, and operators that collect raw values (`$push $addToSet $first ...`) are refused.
- **Limits.** `max_rows` (default 50), `max_time_ms` (10 s), `max_queries` per question (4); read preference secondary; no disk use.
- **Cleaned results.** Masked keys are removed and anything that looks like an email is hidden before the agent, the console or Jira see it; long results are cut.
- **Audit.** Every question and every query with its outcome is saved (`<state>/data-guide/<id>.json`) and shown under the answer.

Live numbers need two things from the owner: the `data:` block in `policy.yaml` (a commented example is there) and `DATA_GUIDE_MONGODB_URL` in `backend/.env`, a connection string for a read-only
database user (ideally on a secondary or a copy). With either missing, the guide still answers from the code and says the database was not read. Data questions go through the agent work queue (kind `data`).

## The agent work queue and the live task board

Every job that starts an agent session goes through one queue (`platform/work/queue.ts`, `agentQueue`): runs, PR reviews, refines, story plans and
the agent step of an ad hoc change. `work.max_concurrent` in `agent.yaml` (default 3, `WORK_MAX_CONCURRENT`) is how many run at once; the rest wait
first come, first served, say so in their log or stage, and start by themselves when a slot frees. A job that fails frees its slot at once. Only the
top of a piece of work is queued (a job never waits on another queued job), so it cannot deadlock. A waiting job can be removed
(`POST /api/work/cancel`, or Pause on a waiting run). The queue is in memory, so it is per server process, and a restart empties it.

It also keeps how long each kind took (`work-durations.json`, the median of the last 30, shown only after three finished). `GET /api/work` returns the
queue, those usual times, and the recent reviews, ad hoc changes, refines and story plans. The console (`shared/work.ts`, `features/runs/WorkBoard.tsx`)
joins them with the runs into one live board: green on track or done, amber needs you or running past 1.5 times the usual time, red failed or past 3 times
(probably stuck), grey waiting its turn. A run's percent is its stages done; for other work it is the time used against the usual time and is shown with
a "~". Several stories or bugs started together (or in one schedule) are separate runs, one task and one desk each, whenever that is safe: reading and planning (`--only=investigate-bug`, `--only=analysis`, `--plan-only`), or an application with `isolation.mode: worktree` (`canRunSeparately` in `pipeline/core/orchestrator.ts`). Otherwise, or with `--pr=one`, they stay one run that goes through them in turn, because they would share the checkouts. Scheduled work that is not due yet is listed on the board as "Scheduled for ..." (grey) but is not in the queue; it joins when it is due. Time left is the time so far scaled by the stages done once a run is 15 percent in, else the usual time minus the time used.



Every markdown file the agent writes for a story (grooming report, impact analysis, root cause, sub-tasks, test plan, integration report, pull
request text, release report) is listed by `features/documents` from the configured output folders and shown in the run's **Documents** tab
(`GET /api/documents?key=` lists, `&id=` reads). The page asks by id, never by path, and nothing outside the output folders is listed.

## Where a ticket's structure is defined

- **The format (the headings):** `agent-config/applications/<id>/templates/jira-story.md`, `jira-bug.md`, `jira-task.md`. The title is the Jira summary field and is not repeated in the description.
- **What is checked and what the author is told:** the `tickets:` part of `agent-config/applications/<id>/policy.yaml`: per kind (story, bug, task) the `title` rule (a pattern, whether it stops the ticket, a hint and examples), the `sections` that must or should be there, and the `guide` lines. Stories written from a document use `epics:` in the same file (labels, how many).
- **The generic mechanics (no product wording):** `pipeline/grooming/checklist.ts` (the checks), `platform/policy/tickets.ts` (reading and applying the rules), `pipeline/grooming/kinds.ts` (which Jira issue types are bugs and tasks), `pipeline/evidence/criteria.ts` (how acceptance criteria are read from the "Acceptance criteria" list), `pipeline/intake/target-branch.ts` (the optional "Target branch:" line).
- **Who uses them:** grooming (the readiness check and its comment), Refine story (the rewrite), the story author and the epic planner (new stories), and the "how to write a story" guide shown to the author.

An application's `policy.yaml` can require a title pattern (for example the person the story is for), a description that opens with "As a <person>, I want ..., so that ...", and a Task when the work has no person. A story does not set a Target branch unless it must leave its repositories' usual base branch.

How a refine ends. **already_ok:** a story that already follows the format is not sent to the agent (`intake.refine.skip_if_conforming`): it gets a comment saying so, and nothing is rewritten or spent. **held:** the agent's rewrite fails a check the original passes, so it is not applied by the label; it is posted as a proposal, and the console shows it for a person to edit and apply. **rewritten:** applied as above. Every comment starts with `Format check: PASSED` or `NOT YET`, a story that passes gets the label `intake.refine.passed_label` (taken off one that does not), and the readiness fields (`intake.fields.readiness`, `score`, `missing`) are filled from the final text with the same checks grooming uses. A rewrite never waits for a run: it has its own small limit, so a label added while a story is being built is handled at once.

Seeing and answering refines in the console. Every refine is written to `refinements.json` in the run-state folder (`pipeline/grooming/refine-history.ts`), whether the label in the tracker started it or the console did. Refine story lists the latest refine of each story with a progress bar (the faint part is where it started, the solid part where it is now), and a "Needs your answers" panel for stories with open questions: one box per question, and one button that posts the answers on the story as a single comment (each answer beside its question), rewrites the story again with them, and applies the rewrite (`POST /api/refine/answers`). In the tracker, every refine comment carries the same progress as a bar of ▰▱ blocks, and answers can be given as numbered lines ("1. ..."), which the rewrite matches to the numbered questions.

Answering the open questions. For each question the rewrite gives a suggestion when something supports one (code it read, how the product already behaves, a comment), with the reason; where nothing supports an answer it leaves none. A suggestion is a proposal, never a decision: the description keeps the question as `TO CONFIRM` until a person accepts or changes it. In the tracker the author replies with a comment: "ok" accepts every suggestion, "1 ok, 2 Profile" accepts one and answers another. With `intake.refine.auto_answer` the intake notices that comment by itself (the story must be waiting in the needs-info status, and the comment must be newer than the last refine and not one the agent wrote, `isAgentComment`) and rewrites the story again, up to `max_rounds` times; there is no label to put back. In the console the same suggestions show beside each question with "Use this" and "Accept all suggestions".

"You decide". A person does not have to settle every open question. In the tracker a comment of "you decide" hands every open question to the agent, "2 you decide" hands one, and "ok, you decide the rest" accepts the suggestions and hands over the others. In the console each question has a "You decide" link, and "You decide on the rest" hands over everything left. The rewrite then decides (its own suggestion where it gave one, otherwise the safest choice that fits the product and the code it read), writes the decision into the story as settled, and lists each under an extra `## Assumptions` heading as "Decided: ... Reason: ...", so it can be read and changed. The refine comment and the console list what was decided for the person. A question about who may see or change data, permissions, payments or deleting data is never decided for them: it stays a `TO CONFIRM` question even when handed over, and the comment says so.

Self-healing: a story should not bounce between Needs Info and its author. (1) **Ask less:** the rewrite asks only what blocks a correct build or concerns who may see or change data, permissions, payments or deletion, at most `intake.refine.max_questions` (3) in a round, most blocking first; every other open point it decides itself and lists under `## Assumptions` (`"default": true`, shown as "not asked"). A reply with more questions than the limit is sent back once to be cut down. (2) **Remember:** the agent's decisions and the author's answers are kept per epic (`settled-decisions.json`, `decision-memory.ts`) and given to the next story of that epic as settled, with the rule never to ask them again or to reword a question already answered. (3) **Never stuck:** a story that waited `assume_after_hours` (24) in Needs Info with no comment gets a comment handing its questions to the agent ("You decide (no reply in 24 hours)"), once per round, and is rewritten; what the agent may not decide stays a question. After `max_rounds` rewrites that did not settle the story it is left for a person. (4) **Back where it was:** when the refine moves a story to Needs Info it remembers the status it came from, and when a later rewrite leaves no open question and the story passes, it moves it back there and says so.

How a refine comment reads. Comments are posted as rich text (markdown turned into the tracker's document format: headings, bold, bullet and numbered lists, and the original kept literally in a code block), not as plain paragraphs. The top shows the verdict, a bar with one square per format check (🟩 done, ⬜ pending), and "Still to do" in words (for the open questions: "Answer the open questions (4 left, marked TO CONFIRM)") with what is done beside it. The console draws the same as segments (green done, amber a required check pending, grey advisory) with the pending list under it. Checks are carried in `FormatScore.checks`, so records from before this show a plain bar.

Screens on a story. An application can list the screens of its product in `policy.yaml` (`screens:`: a suite, the environment the pictures come from, and each screen's id, name and a sentence about it). Refine shows the rewrite that list, and it names the ones the story changes or shows (only ids from the list; an invented id is dropped). After the rewrite is applied, a picture of each is taken in the background by running the named suite once per screen with `CAPTURE_SCREEN` (the id) and `CAPTURE_OUT` (the PNG). The suite signs in as a read-only account and masks every email address on the page before the picture is taken (`pipeline/grooming/screens.ts`). The pictures are attached to the story and one comment lists them. It happens once per screen per story, never blocks or fails a refine, and is skipped when the stack is not answering, the sign-in is refused, or the tracker cannot attach files. The picture shows the screen as deployed in that environment, which can differ from the branch being built. `intake.refine.screenshots` turns it off.

Filling tracker fields at each stage (`intake.fill_fields`, the application's `policy.yaml` `fields:`, `platform/policy/fields.ts`, `pipeline/grooming/field-plan.ts`). The engine holds no field names or numbers: the application names its fields and its conventions. **At a refine** the rewrite also reports a size (XS to XL, from the sizes the application defines), a business value and one product area chosen from the tracker's own list (read from the issue's edit metadata). From these the plan fills the size and value fields, Story Points and Original Estimate (from the size), a story rating (from how many format checks the story followed as it was written, before the rewrite), Product Vertical, Components (from the code paths the story names, matched by rules) and Fix versions (from the branch the story builds on, matched by rules, and only if that version already exists). **When work starts** the start date is stamped, and **when it finishes** the end date. Rules that never bend: only a field that is empty is filled (read again just before writing from the console), a value the tracker does not offer is left out and said, a version is never created, and the comment on the story lists every field filled with its reason and every field left alone. Not filled: priority, sprint and assignee (decisions for people), and the Development Checklist and Dev Actual Effort (they need checks the agent cannot yet prove).

## Epic roadmap

`features/roadmap` draws an epic as a plan. `connectors/trackers/jira` reads everything under the epic with `listRoadmap` (status, created, resolved, the first move into progress from the issue history,
and the Blocks links) and posts or edits a comment with `upsertRichComment`. `model.ts` is pure: a story's **wave** is the longest chain of blockers behind it; its **state** is done, active (or its steps
have started), needs-info, blocked or to do; progress is a finished story at 100 and an active one by its sub-tasks; the **estimate** is the median days of the stories that finished (one day when none
did) laid out on as many slots as `work.max_concurrent`, each story after what blocks it; the **longest chain** is walked back from the story that ends last (a cycle is cut, never followed). By
default only stories are drawn (tasks and bugs with `?all=1`), unless the epic has none. Dates ahead are estimates and are labelled so.

`report.ts` writes the Jira comment in the converter's markdown (a coloured panel with the progress bar and expected finish, the counts, the plan by wave with status lozenges, a text timeline, what
needs attention, the longest chain). Its first line carries a marker, so `Roadmaps.publish` finds its own comment again and edits it (no notification) instead of adding another; it skips the edit
when nothing changed since the last one. With `intake.roadmap.enabled`, a sweep every five minutes updates each epic that carries the label (`roadmap`), at most once per `interval_minutes`.
The console's **Roadmap** screen (`GET /api/roadmap`, `/api/roadmap/epics`, `POST /api/roadmap/publish`) shows the same model: a progress ring, counts by state, the expected finish, a timeline with
today marked, the waves as cards, and what needs a person. It reads again every minute while open.

A roadmap is made without being asked for in four cases: the epic carries the label (`intake.roadmap.label`); it is in a status listed in `intake.roadmap.statuses` (default "In Development");
it has work in progress under it (`epicsWithActiveWork`, one search for in-progress issues whose parent is an epic; `auto: true`); or stories were just created under it, from the console's
epic planner or by the label `create-stories` (`afterPublish`). The sweep runs at start and every five minutes, makes a missing roadmap at once, and then edits it at most once per
`interval_minutes`, and only when something changed. An epic with no stories yet is skipped until it has some.

Epics that existed before the roadmap was switched on are left alone. The label is always a request. The statuses and the work-in-progress rule apply only to epics created after the time the
feature first started (kept in `<state>/roadmap/since.json`, or `intake.roadmap.created_after`) and to epics that already have a roadmap comment. The planner's `afterPublish` follows the same rule.

The roadmap also keeps a short **summary panel at the top of the epic's description** (`roadmapSummary`, `intake.roadmap.description`, on by default): the progress, the counts, the expected finish, what needs attention, and a link
to the console (`<console_url>/#roadmap/<EPIC>`, which opens the Roadmap screen on that epic). `upsertDescriptionBlock` edits the description document in place (`jira/block.ts`): it replaces the one panel whose
text carries the marker, or puts the panel first, and every other node is returned unchanged. A write that differs only by the "Updated <time>" stamp is skipped. The waves and the timeline stay in the
Roadmap comment. The panel follows the same rules as the comment about which epics get it.

## What the agent is made of (the "How it works" screen)

`features/about/catalog.ts` describes every agent and service (purpose, trigger, whether it uses an AI session, what it may touch, guardrails, the files that implement it), the AI engines, the outside
systems and the layers. `buildAbout` adds the libraries (read from the backend and UI package.json files, plus the packages loaded only on demand) and works out each stage's access from
`phaseIsReadOnly`, the function that decides which tools an agent session gets, so "read-only" is never typed by hand. The console shows it on **How it works** (`GET /api/about`), and
`npm run docs:agents` writes the same catalogue to `docs/agents.md`. `test/about.test.ts` fails when a listed file is gone, a package is not described, a stage has no agent, or `docs/agents.md`
differs from the catalogue.

## Policies screen

`features/policies/index.ts` turns the loaded configuration of one application (`policy.yaml`, `application.yaml`, `delivery.yaml`, `testing.yaml`, and the installation's `agent.yaml` intake and privacy settings) into
sections of plain-words blocks (facts, tables, lists): the application, ticket formats and readiness, epics, security and masking, the data guide, tracker fields, reviews, delivery, testing, the UI audit and
the labels that change a run. Each section names the file that sets it. `GET /api/policies` returns it (and a Markdown file with `?format=md`); the console's **Policies** screen draws it, and **Save as PDF / Print**
uses the browser's print dialog with a print stylesheet (menu and controls hidden, light colours). Nothing secret is included: credentials are only environment variable names in the config and are not shown,
and people appear by display name, never by account id. `test/policies.test.ts` checks that, against a copy of the shipped example configuration.
