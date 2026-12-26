# Where things are

The engine holds no product's content. What a product says (its repositories, rules, templates, design system, test data) lives in the installation folder (`AGENT_CONFIG_DIR`, for example `agent-config/applications/<id>/`). Code here reads it; it never contains it.

```text
src/
  interfaces/   How people and systems reach the agent
    cli/          npm run agent | account | usage | pr-review | groom | epic | ...
    server/       npm run agent:listen: index.ts (HTTP, webhook, starting runs), routes/ (one module per area of the API), the Guide
  pipeline/     Taking a story to a merged, deployed change
    core/         The run: orchestrator, setup, loop, state, prompts, documents
    stages/       One module per role: planner, coder, tester, reviewer, releaser, closeout
    delivery/     Review, merge, deploy, release policy, self-heal
    intake/       Picks up stories moved to a Jira status (polling, webhook)
    grooming/     Checks a story is ready, writes questions and fields
    testing/      Test plans, results, Xray, the test database guard
    integration/  Running test suites and services, Playwright results
    evidence/     Acceptance criteria and the evidence report
    receipts/     Delivery receipts: a finished run's record, its published fingerprint, and verifying one
    scenarios/    The shared test-data catalogue
    design/       The application's design system, given to coding runs
    live/         Live progress of a run
  features/     Whole capabilities built on the pipeline
    pr-report/    Review any pull request: rating, profiles, posting, second opinion
    epics/        Stories and epics from a document
    references/   Reference library and public links
    ui-verify/    Test a live page, fix what is wrong, test again, open a pull request (see its README)
  connectors/   Outside systems, each behind an interface
    trackers/     IssueTracker, the Jira client
    scm/          ScmProvider, one file per host
    engines/      AgentRunners: Cursor (local, cloud) and Claude, and the wrapper that records their usage
    jenkins/      Jenkins client
    logs/         CloudWatch log search
    ledger/       The public ledger delivery receipts are published to (Hedera)
  platform/     Foundations everything uses
    config/       Loading agent.yaml, accounts, paths, environment (index), applications (application), workflows (workflow)
    auth/         Tokens and Microsoft SAML sign-in
    security/     Secrets and personal-data checks
    history/      Run history stores (Postgres, MongoDB, files)
    usage/        Token use, limits and quota warnings
    policy/       Per-application policy.yaml
    workspace/    Git worktrees, one checkout per run
    scheduler/    Runs scheduled for later
    run/          What a run is made of: phases, events, the output writer
  runtime.ts    Shared start-up for every entry point
  types.ts      Shared types (re-exports model/: options, application, testing, delivery, logs, workflow, run, agent)
```

Imports run downwards only: `interfaces` → `features` → `pipeline` → `connectors` → `platform`. Two honest exceptions: `platform/config` (index and application) and `platform/policy` read every area's settings (they parse the YAML for them), and `platform/security/enforce.ts` uses the pipeline's text extractor.
