# Backend

The orchestrator, the CLI, and the HTTP API behind the console. Run every command in this folder.

```bash
npm install
cp .env.example .env
npm run agent -- PROJ-123 --plan-only
```

## Folders

```text
backend/
  <AGENT_CONFIG_DIR>/          Your installation (kept outside the product, for example ../agent-config)
    agent.yaml                 Product name, tracker, workspace, output folders, server
    accounts.yaml              Agent accounts (Cursor or Claude) and the default
    workflow.yaml              Stages, gates, tracker behavior, and workflow modes
    applications/
      <id>/
        application.yaml       Projects, source control, repositories, conventions
        instructions.md        Agent rules for this application (optional)
        tools/                 Extra tracker, source control, or database tools (optional)
        logs.yaml              CloudWatch groups for dev, UAT, and prod (optional)
        aws.yaml               Read-only AWS inspector: Cognito pools and CloudTrail per environment (optional)
        templates/             Overrides for templates/*.md (optional)
  starter-config/              A generic starting installation (no product in it); copy it and set AGENT_CONFIG_DIR
    applications/demo/         A sample application with services, commands, log search and a test kit
    examples/                  Starters for GitHub, GitLab, Bitbucket, CodeCommit, Jira, PostgreSQL, MongoDB, CloudWatch
  defaults/
    prompts/agent.md           Base rules every agent run receives
    templates/                 Impact analysis, developer testing and Jira templates (an application can override them)
  docs/architecture.md         Stages, gates, and run flow
  src/                         See src/README.md for the full map
    interfaces/                How people and systems reach the agent: cli/ (npm run ...) and server/ (console API)
    pipeline/                  Taking a story to a PR: core/ (the run), stages/, delivery/, intake/, testing/, evidence/, grooming/, design/, live/
    features/                  Things built on top of the pipeline: epics/, pr-report/ (review PRs), references/
    connectors/                Outside systems: trackers/ (Jira), scm/ (hosts), engines/ (Cursor, Claude), jenkins/, logs/, aws/
    platform/                  Shared foundations: config/, auth/, security/, history/, usage/, policy/, run/, workspace/, scheduler/
    runtime.ts                 Shared start-up for every entry point
  test/                        node:test suites
```

## Configuration

Any YAML value can read the environment with `${NAME}` or `${NAME:-fallback}`. Secrets stay in `.env`; everything else is in `config/`. Set `AGENT_CONFIG_DIR` to keep the config folder elsewhere, for example one per installation.

Restart `npm run agent:listen` after changing configuration.

### config/agent.yaml

| Key | Meaning | Default |
|-----|---------|---------|
| `product.name` | Shown in the console, logs, and tracker comments | `Engineering Agent` |
| `tracker.type` | Issue tracker. `jira` | `jira` |
| `tracker.base_url` | Tracker site | `${JIRA_BASE_URL}` |
| `tracker.key_pattern` | Regular expression for one issue key | `[A-Z][A-Z0-9]+-\d+` |
| `tracker.not_started_statuses` | Statuses that mean work has not started, for roadmap start dates | `["To Do", "Backlog", "Open"]` |
| `tracker.done_statuses` | Statuses that end the work on the roadmap, even ones the tracker counts as in progress | `["Done", "Closed", "Resolved"]` |
| `workspace.root` | Folder with the checkouts and generated documents, relative to `backend/` | `../..` |
| `outputs.impact_analysis` | Impact analysis documents, relative to the workspace | `impact_analysis` |
| `outputs.subtasks` | Subtask documents | `subtasks` |
| `outputs.pull_requests` | Pull request descriptions | `pull_requests` |
| `outputs.integration_tests` | Integration reports, Playwright HTML reports, and suite output | `integration_tests` |
| `state.dir` | Saved run state, relative to `backend/` | `.agent-runs` |
| `history.driver` | `off`, `postgres`, or `mongodb`. `off` does not connect | `off` |
| `history.url` | Connection url. Required unless the driver is `off` | empty |
| `history.database` | MongoDB database when the url has none | `engineering_agent` |
| `server.port` | Listener port | `8787` |
| `server.token` | Bearer token for the API and console. Empty is open access | empty |
| `server.ui_dist` | Built console | `../ui/dist` |

`receipts` turns on [delivery receipts](docs/delivery-receipts.md), which are off by default: a record of what was approved, tested and committed, whose fingerprint is published to a Hedera topic so someone outside the company can check it.

### applications/&lt;id&gt;/application.yaml

An application's `testing.yaml` and `delivery.yaml` may hold its test and delivery sections (`integration_testing`, `isolation`, `test_management`; `delivery`, `intake`) to keep `application.yaml` short. They are read as if they were part of it, and a section may be in one file only.

A story runs against the application whose `projects` list holds its key prefix: `PROJ-123` belongs to the application with `PROJ`. Writing the prefix as `PROJ-` works too. When no project matches, `routing_keywords` are matched against the story text.

```yaml
id: storefront
name: Storefront
enabled: true
projects: [SHOP]
routing_keywords: [storefront, checkout]

# Optional. Use it when this application lives on a different Jira site than tracker.base_url.
# tracker:
#   base_url: https://acme.atlassian.net
#   email_env: JIRA_EMAIL_ACME          Falls back to JIRA_EMAIL when unset
#   token_env: JIRA_API_TOKEN_ACME

scm:
  provider: github            # bitbucket | github | gitlab | codecommit
  namespace: acme             # Bitbucket workspace, GitHub owner, or GitLab group path
  # web_url: https://github.example.com         GitHub Enterprise or self-managed GitLab
  # api_url: https://github.example.com/api/v3  When the API is not at the usual place
  # region: us-east-1                           CodeCommit only
  # clone_url_template: https://host/{namespace}/{name}
  # token_env: GITHUB_TOKEN_STOREFRONT          Credentials for this application only
  # user_env: BITBUCKET_EMAIL_TEAM              Bitbucket user, with token_env

default_branch: main
execution: local              # local | cloud (Cursor Cloud Agent)

conventions:
  branch: "feature/{key}"     # {key}: the story key, or keys joined with _ for one shared PR
  commit_message: "{key}: {message}"

instructions: instructions.md # appended to prompts/agent.md

repositories:
  - name: storefront-web
    stack: nextjs
    role: Customer-facing storefront.
    # path: apps/web          Checkout folder relative to workspace.root, when it differs from name
```

Each provider has a default clone URL:

| Provider | Clone URL | Pull request credentials |
|----------|-----------|--------------------------|
| `bitbucket` | `https://bitbucket.org/{namespace}/{name}` | `BITBUCKET_EMAIL` + `BITBUCKET_API_TOKEN`, or `BITBUCKET_USERNAME` + `BITBUCKET_APP_PASSWORD` |
| `github` | `https://github.com/{namespace}/{name}` | `GITHUB_TOKEN` or `GH_TOKEN` |
| `gitlab` | `https://gitlab.com/{namespace}/{name}` | `GITLAB_TOKEN` (GitLab opens merge requests) |
| `codecommit` | `https://git-codecommit.{region}.amazonaws.com/v1/repos/{name}` | Any AWS SDK credential source, such as `AWS_PROFILE` |

Without credentials the agent still pushes the branch. The orchestrator writes the description and logs a link to open the pull request by hand.

### Integration testing

The `integration_testing` stage runs after developer testing. It works in two parts:

1. **The agent writes tests.** It adds or updates Playwright tests for user-facing flows and integration tests for APIs, events, and data, so that every acceptance criterion is exercised against the running application. Set `write_tests: false` to skip this and only run what exists.
2. **The orchestrator runs every suite.** It starts the `services`, waits until each is ready, runs the `suites` in order, and stops the services. Every suite runs even after one fails, so one run reports everything. Failures, with the failing test names and error messages, go back to the agent to fix. The suites then run again, up to `max_fix_attempts` times.

```yaml
integration_testing:
  write_tests: true
  max_fix_attempts: 2
  on_failure: stop              # stop: the run stops before the pull request. continue: record it and go on
  services:                     # started before the suites, stopped after
    - name: web
      repository: storefront-web
      dir: apps/web             # optional folder inside the repository
      command: npm run dev
      ready_url: http://localhost:3000   # ready when it answers below 500; or ready_pattern: "listening on"
      timeout_seconds: 120
      env: { PORT: 3000 }
  suites:
    - name: web-e2e
      type: playwright          # default command: npx playwright test
      repository: storefront-web
      setup: npx playwright install chromium     # run once, before the first attempt
      base_url: http://localhost:3000            # passed as PLAYWRIGHT_BASE_URL and BASE_URL
      timeout_minutes: 30
    - name: api-integration
      type: command             # passes when the command exits 0
      repository: storefront-api
      command: npm run test:integration
```

For a `playwright` suite the orchestrator adds `--reporter=line,json,html` (unless the command names its own reporters) and reads the JSON results for passed, failed, flaky, and skipped counts and each failing test's error. The HTML report is kept under `outputs.integration_tests`. Suites run with `CI=1`. Make `playwright.config` read `process.env.PLAYWRIGHT_BASE_URL`; the agent sets that up when a repository has no Playwright config.

Suites test whatever each checkout has. The orchestrator warns when a repository is not on the run's branch, and does not switch it.

The orchestrator can only run suites on this machine. With no suites listed, or with `--cloud`, the agent finds and runs the repositories' own integration and end-to-end suites and reports their counts in its completion report.

The result is written to `<outputs.integration_tests>/<KEY>/INTEGRATION_TESTS_<KEY>.md` and added to the pull request description. A run stopped by failing suites starts integration testing again when re-run.

A file in `config/applications/<id>/templates/` replaces the shared template of the same name for that application. The impact analysis quality check reads its numbered `## 1. TITLE` headings, so a custom template sets its own required sections.

The earlier single `config/applications.yaml` with an `applications:` list still loads.

### applications/&lt;id&gt;/kafka.yaml

Optional. Lists the Kafka clusters the console's Kafka page (`#kafka`) can look into, and notes on the application's topics. Without it the page says no clusters are set up.

```yaml
clusters:
  - id: local
    label: Local
    brokers: ["localhost:9092"]
    produce: true                       # the console may send messages (off unless set)
  - id: qa
    label: QA
    brokers: ${CONSOLE_KAFKA_QA_BROKERS}           # host:port, a comma list, or a JSON array
    security_protocol: sasl_ssl                    # plaintext | ssl | sasl_plaintext | sasl_ssl
    sasl_mechanism: scram-sha-512                  # plain | scram-sha-256 | scram-sha-512
    username: ${CONSOLE_KAFKA_QA_USER}
    password: ${CONSOLE_KAFKA_QA_PASSWORD}         # must be a ${NAME}: a password written in the file is refused
    ca_cert: ${CONSOLE_KAFKA_QA_CA_CERT:-}         # a CA file to trust, for ssl
    confirm: true                                  # type the cluster id before sending
    mask: true                                     # personal data masked before it reaches the browser
    admins_only: false
    topic_prefix: qa_                              # notes on "orders" also show for "qa_orders"
topics:
  - name: orders
    description: An order was placed.
    producers: ["checkout API (src/orders/publish.ts)"]
    consumers: ["billing (group billing-orders)"]
    key: orderId
    aliases: ["orders-v2*"]
    example: |
      {"orderId": "o-1", "total": 12.5}
```

`${NAME}` values are read from backend/.env when the page connects and never reach the browser; variables named `CONSOLE_KAFKA_*` are kept out of the agent's and the suites' environments. Reading never joins an application's consumer group: each read uses `engineering-agent-browse-<uuid>` (prefix set by `settings.browse_group_prefix`), commits nothing, and deletes the group afterwards.

### applications/&lt;id&gt;/aws.yaml

Optional. Lets the orchestrator read live AWS settings, read-only, as evidence for a story or bug. When a story's summary or description contains one of `triggers` (by default Cognito words), the planner, investigator and coder are given a masked summary of each `pipeline_environments` environment: every configured Cognito user pool (sign-in attributes, schema and which attributes are mutable, Lambda triggers) and every app client in it (auth flows, OAuth scopes, read and write attributes, token lifetimes, revocation), plus checks computed from them, and the `cloudtrail.events` of the last `cloudtrail.days` days (counts, failures, attribute names changed).

- **Read-only in code.** Only `cognito-idp:DescribeUserPool`, `ListUserPoolClients`, `DescribeUserPoolClient` and `cloudtrail:LookupEvents` can be sent (`connectors/aws/client.ts`); any other call is refused before it leaves the machine, whatever the key allows. Changes to AWS are written by the agent as a runbook for a person to run.
- **Keys per environment.** Each environment names its own `access_key_env` and `secret_key_env` (and optional `session_token_env`); there is no fallback to `AWS_ACCESS_KEY_ID`, and two environments may not share a variable. Give each key only the policy `npm run aws -- policy --app=<id>` prints, and rotate it.
- **Masked.** Client secrets are never copied; CloudTrail callers become a hash that holds only within one report; attribute values, IPs and user agents are dropped. The text then goes through the secret masker and the engine's privacy masker.

`npm run aws -- inspect --app=<id> [--env=uat]` prints the same report. See `starter-config/examples/aws.yaml`.

### applications/&lt;id&gt;/test-kits/&lt;KEY&gt;.yaml

Optional. One file per story or bug, named by its ticket key: how to test it, the messages to send and the log lines that prove each step. The console's Test kits page (`#testkits`) lists them. On **Local** a step sends its Kafka message (to the first cluster with `produce: true` and no `confirm`, or the step's `cluster`) and watches the log of each `service` (a `services.yaml` id) for its lines. On an environment from `logs.yaml` nothing is sent: do the step there, and the lines are searched in its logs under `log_service`. A step with no `send` and no `expect` is checked by hand. `{name}` is replaced with a variable's value and `{now}` with the time in milliseconds. Results are kept per environment in `.agent-runs/test-kits/<application>/<KEY>.json`, and "Copy results for the PR" gives them as a Markdown table. See `starter-config/examples/test-kits/ORD-12.yaml`.

```yaml
title: A paid order sends one receipt
variables:
  - { name: order, label: Order id }
steps:
  - id: first-payment
    title: The first payment sends a receipt
    send:
      kafka: { topic: orderPaid, key: "{order}", value: { orderId: "{order}" } }
    expect:
      - { log: "receipt sent for order {order}", service: orders, log_service: orders-api }
    wait_seconds: 20                    # 1 to 600; default 20
```

### config/workflow.yaml

`defaults` turns each stage on or off. `commands` defines the workflow modes passed with `--only`. `gates` sets where a run waits for `--approve`.

`test_kit: true` under `defaults` turns on the **Test kit** step for every run (it is off otherwise). Either way a run can choose it with `--with=test-kit` or leave it out with `--skip=test-kit`, and the console's "Choose the steps" list has it. After the tests, the agent writes the story's kit from the change into `applications/<id>/test-kits/<KEY>.yaml` (updating one already there). When the run works in the main checkouts on this machine and the services the kit reads are running, the orchestrator runs it, asks the agent up to twice to fix a failed step (the code, or the kit if it expects the wrong thing), and adds the results table to each pull request under "Test kit". Otherwise the pull request says why it was not run. A step with no message and no log line is left for a person.

`tracker` controls the tracker:

| Key | Meaning |
|-----|---------|
| `update_status` | Move the story to `start_status`, then `pull_request_status`. Also `--update-status` or `JIRA_UPDATE_STATUS` |
| `add_comments` | Post stage, gate, and closeout comments. Also `JIRA_ADD_COMMENTS` |
| `create_subtasks` | Create subtasks in the tracker, or only write them to `outputs.subtasks`. Also `--skip-subtasks` or `JIRA_CREATE_SUBTASKS` |
| `subtask_issue_type`, `subtask_issue_types` | Issue type names to create subtasks with |
| `subtask_titles` | Titles of the stage subtasks. Existing subtasks with these titles are reused |

### config/accounts.yaml

Each account names its engine and the `.env` variable with its API key. `npm run account -- <id>` saves the default in `.active-account`. `--account=<id>` overrides it for one run.

## Commands

```bash
npm run agent -- --write-story --app=storefront --requirement="Customers can export invoices"
npm run agent -- --write-story --app=storefront --requirement-file=brief.md --publish
npm run agent -- --write-story --app=storefront --requirement="Customers can export invoices" --publish --implement
npm run agent -- --from-story=draft-customers-can-export-invoices
npm run agent -- --from-story=draft-customers-can-export-invoices --publish
npm run agent -- PROJ-123                                   # full workflow
npm run agent -- PROJ-123 --base=feature/checkout-redesign
npm run agent -- PROJ-123 --only=analysis                   # or pr-only, code-only, integration, manual-subtasks
npm run agent -- PROJ-123 --only=integration                # only integration testing, on the story's existing branch
npm run agent -- PROJ-123 --skip=integration-testing
npm run agent -- PROJ-123 --skip=impact-analysis-subtask
npm run agent -- PROJ-123 --approve                         # pass the next gate; --approve-all for every gate
npm run agent -- PROJ-123 --plan-only                       # show the stages, change nothing
npm run agent -- PROJ-123 --update-status
npm run agent -- PROJ-123 --skip-subtasks                   # write subtasks to files, not the tracker
npm run agent -- PROJ-123 --local                           # or --cloud
npm run agent -- PROJ-123 --fresh                           # ignore the saved run
npm run agent -- PROJ-124 PROJ-125 --context=PROJ-98   # several stories, with background stories
npm run agent -- PROJ-124 PROJ-125 --parallel            # start each story at the same time; needs Cursor Cloud
npm run agent -- PROJ-123 --tracker=off                  # read the story, do not update the tracker
npm run agent -- PROJ-123 --scm=github --database=postgres   # host and database configured for that application
npm run agent -- PROJ-124 PROJ-125 --pr=one --branch=bulk-export
npm run agent -- PROJ-123 --notes="Reuse PriceService; keep the API stable"   # or --notes-file=notes.md
npm run agent -- PROJ-123 --attach=specs/checkout.pdf,screen.png             # reference files for the agent
npm run agent -- PROJ-123 --files=core-api/src/price/price-service.ts       # repository files to start from
npm run account                                               # list accounts; npm run account -- claude
claude setup-token                                            # Claude subscription token for CLAUDE_CODE_OAUTH_TOKEN, used when ANTHROPIC_API_KEY is empty
npm run publish-docs -- PROJ-123                            # push files written with --skip-subtasks
npm run aws -- inspect --app=storefront --env=uat           # read-only: Cognito pools and CloudTrail events, masked
npm run aws -- policy --app=storefront                      # the IAM policy each environment's read-only key needs
npm run receipt -- verify RECEIPT.json --topic=0.0.12345     # check a delivery receipt; needs no account
npm run agent:listen                                          # HTTP API and console
npm test
npm run typecheck
```

## HTTP API

`npm run agent:listen` serves the console and these endpoints. When `server.token` is set, send `Authorization: Bearer <token>`.

| Method | Path | Body or query | Returns |
|--------|------|---------------|---------|
| GET | `/health` | | `{ ok: true }` |
| GET | `/api/config` | | Product, tracker, applications, accounts, modes |
| GET | `/api/stories` | | Stories written by the agent |
| GET | `/api/runs` | | Saved runs and the ones in progress |
| GET | `/api/history` | `?key=PROJ-123&limit=50` | Database run history when `history.driver` is postgres or mongodb. `driver` is `off` and `runs` is empty otherwise |
| GET | `/api/runs/log` | `?id=PROJ-123` | Output of a run started by this server |
| GET | `/api/runs/events` | `?key=PROJ-123&after=<seq>` | The run's timeline after a sequence number: stages, tool calls, test results, plan, reports |
| POST | `/api/preview` | Run form | The equivalent `npm run agent` command |
| POST | `/api/runs` | Run form | Starts a run; `202` |
| POST | `/api/attachments` | File bytes, `X-File-Name` header | Saves an upload under `outputs.attachments`; `{ id, name, size, type }` |
| DELETE | `/api/attachments` | `?id=` | Removes an upload |
| GET | `/api/files` | `?app=<id>&q=price service` | Files in the application's local checkouts that match every word |
| GET | `/api/logs` | `?app=<id>&env=dev&view=error&minutes=60&q=&groups=` | CloudWatch lines for that environment. `view` is `all`, `error`, `warn`, `memory`, or `gateway_timeout`. `env` is `dev`, `uat`, or `prod` |
| GET | `/api/branches` | `?app=<id>` | Each repository's base and its branches on origin |
| POST | `/api/logs/bug` | `{ application, mode, title, environment, provider, count, firstSeen, lastSeen, services, codes, lines, note? }` | Saves a failure found in the logs as a bug, with the lines masked. `mode` is `investigate`, `debug` or `fix`. Returns `{ id, only, notes }` to start with `POST /api/runs` as `fromStory` |
| GET | `/api/sequences` | | Your sequences: stories built one after another, with where each stands |
| POST | `/api/sequences` | a run request, plus `stack` and `at` | Builds the stories in the order given. `stack` (default true) starts each from the branch of the one before; `at` starts them later |
| POST | `/api/sequences/<id>/<action>` | `{ key }` for `skip` | `pause`, `resume`, `stop`, or `skip` a story |
| GET | `/api/receipts` | | Whether delivery receipts are on, the network and topic, and the receipts of the runs you may see |
| POST | `/api/receipts/verify` | `{ file, topicId, network }` | Checks a receipt's contents against the public ledger. `topicId` is the issuer's, never read from the file |
| GET | `/api/kafka` | | The application's Kafka clusters (no addresses or secrets; `ready` and `missing` tell what backend/.env lacks) and its topic notes |
| GET | `/api/kafka/overview` | `?cluster=&fresh=1` | Brokers, topics (messages, partitions, replication, lag) and consumer groups. Kept 10 s unless `fresh=1` |
| GET | `/api/kafka/topic` | `?cluster=&topic=` | A topic's partitions and offsets, settings, and every group's committed offset and lag per partition |
| GET | `/api/kafka/group` | `?cluster=&group=` | A consumer group's members, assignment, and lag per topic and partition |
| POST | `/api/kafka/messages` | `{ cluster, topic, mode, limit, partition?, offset?, timestamp?, cursor?, filter?, scan? }` | Messages. `mode` is `newest`, `oldest`, `offset`, `timestamp` or `after` (the `cursor` from an earlier read: live tail). Each read uses a throwaway consumer group that commits nothing and is deleted |
| POST | `/api/kafka/produce` | `{ cluster, topic, value, key?, partition?, headers?, confirm? }` | Sends one message. Only where the cluster has `produce: true`, only from loopback, and `confirm` must be the cluster id when it has `confirm: true` |
| GET | `/api/test-kits` | | The application's test kits, with passed and failed counts per environment, and the environments (`local` and each ready `logs.yaml` environment) |
| GET | `/api/test-kits/kit` | `?key=` | A kit, its saved results and the environments |
| POST | `/api/test-kits/run` | `{ key, step, environment, values }` | Runs one step and waits for its log lines. Only from loopback |
| POST | `/api/test-kits/mark` | `{ key, step, environment, passed, detail? }` | Records a step checked by hand |
| POST | `/api/test-kits/clear` | `{ key, environment }` | Forgets an environment's results |
| GET | `/api/test-kits/report` | `?key=&environment=` | The results as a Markdown table |
| POST | `/trigger` | `{ "text": "Implement PROJ-123 --approve" }` | Starts a run from free text; `202` |

The run form is `{ stories, context, pr, branch, base, account, only, runtime, approve, planOnly, updateStatus, skipSubtasks, notes, attachments, files, intent, applicationId, requirement, publish, implement, fromStory }`. `intent` is `implement` or `write`. `attachments` holds upload ids and `files` holds `repository/path` strings. A write run needs `applicationId` and `requirement`. `publish` creates the tracker issue. `implement` continues into the selected workflow; without it the run stops once the story file is written. `fromStory` is the draft id of a story to implement, published or not. `with` and `skip` list steps and sub-tasks to switch on or leave out against the chosen mode (`impact-analysis`, `test-design`, `development`, `unit-tests`, `developer-testing`, `integration-testing`, `pr`, and `<step>-subtask` for the four stage sub-tasks); `GET /api/config` gives each mode's own `steps`. `POST /api/runs/resume` and `/api/runs/restart` take `steps: { with, skip }` to change a saved run's steps: they replace what it had, the stages are planned again, and finished stages stay done.

### Run context

Notes, attachments, and tagged files go into the agent's prompt as OPERATOR NOTES, ATTACHED FILES, and TAGGED FILES after the story. Text attachments are copied into the prompt (up to 24 KB each), so a Cursor Cloud Agent sees them too; a local agent also gets the path of every attachment and tagged file, so it can open images and PDFs. The context is saved with the run, so resuming after a gate keeps it; anything passed on the later run replaces that part, and `--fresh` drops it. Limits: 20,000 characters of notes, 10 attachments of up to 15 MB, and 40 tagged files.

```bash
curl -X POST http://127.0.0.1:8787/trigger \
  -H "Authorization: Bearer $MOBILE_TRIGGER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"text":"Implement PROJ-123", "base":"feature/checkout-redesign"}'
```

## Extending

- **Another source control host:** implement `ScmProvider` in `src/connectors/scm/types.ts`, add it to `src/connectors/scm/index.ts`, and add its default clone URL and label in `src/platform/config/index.ts`.
- **Another issue tracker:** implement `IssueTracker` in `src/connectors/trackers/types.ts`, add it to `src/connectors/trackers/index.ts`, and add the type to `trackerTypes` in `src/platform/config/index.ts`.
- **Another agent engine:** return an `AgentRunners` from `src/connectors/engines/index.ts`.

### Run timeline

Every run also writes `.agent-runs/<key>.events.jsonl`: stage starts and ends with durations, each tool call the agent makes (files read and edited with line counts, commands, searches), test results parsed from command output (Jest, Vitest, node:test, pytest, Playwright, Mocha), the agent's to-do plan, its messages, subtasks created, stage reports, and integration attempts. The console polls `/api/runs/events` for it. Both engines feed it: Claude through `tool_use`/`tool_result`, Cursor through `tool_call` events.

