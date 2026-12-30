import { normalizeUi } from "../src/platform/config/index.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { accountCredential, resolveAccount, saveActiveAccount } from "../src/platform/config/accounts.js";
import { interpolate } from "../src/platform/config/env.js";
import {
  applicationByProject,
  issueKeyExample,
  issueKeyRegExp,
  loadConfig,
  applyApplicationIssueTypes,
  normalizeApplication,
  normalizeHistory,
  normalizeWorkflowConfig,
  resolveApplication,
  resolveWorkflow,
  stepsOf,
} from "../src/platform/config/index.js";
import { backendRoot } from "../src/platform/config/paths.js";
import { planPhases } from "../src/platform/run/phases.js";
import { Application, Workflow } from "../src/types.js";
import { jiraSite, shippedConfig, testConfig } from "./helpers.js";

test("the Acme application folder uses the Bitbucket Cloud repositories in this workspace", () => {
  const { applications } = testConfig();
  const app = applications.find((item) => item.id === "acme");
  assert.ok(app);
  assert.equal(app.name, "Acme Platform");
  assert.equal(app.scm.provider, "bitbucket");
  assert.equal(app.scm.namespace, "acme-team");
  assert.equal(app.execution, "local");
  assert.equal(app.default_branch, "master");
  assert.equal(app.enabled, true);
  assert.deepEqual(app.projects, ["ACME"]);
  assert.equal(app.conventions.branch, "{key}");
  assert.match(app.instructions ?? "", /legacy-peer-deps/);
  assert.ok(app.repositories.length <= 20);

  const names = app.repositories.map((repo) => repo.name);
  for (const name of ["core-api", "web-app", "ledger", "partner-portal", "ai-service", "public-api", "integration-hub"]) {
    assert.ok(names.includes(name), name);
  }
  for (const repo of app.repositories) {
    assert.equal(repo.url, `https://bitbucket.org/acme-team/${repo.name}`);
    assert.equal(repo.path, repo.name);
  }
});

test("agent.yaml sets the product, tracker, workspace, and output folders", () => {
  const config = testConfig({ AGENT_WORKSPACE: "/srv/workspace" });
  assert.equal(config.product.name, "Acme Engineering Agent");
  assert.equal(config.product.slug, "acme-engineering-agent");
  assert.equal(config.tracker.type, "jira");
  assert.equal(config.tracker.baseUrl, jiraSite);
  assert.equal(config.paths.backendRoot, backendRoot);
  assert.equal(config.paths.workspaceRoot, "/srv/workspace");
  assert.equal(config.paths.outputs.subtasks, "/srv/workspace/Stories and Subtasks");
  assert.equal(config.paths.outputs.pullRequests, "/srv/workspace/PRs");
  assert.equal(config.paths.stateDir, path.join(backendRoot, ".agent-runs"));
  assert.equal(config.history.driver, "off");
  assert.equal(config.paths.uiDist, path.resolve(backendRoot, "../ui/dist"));

  // Without AGENT_WORKSPACE the workspace is the folder that holds this project.
  assert.equal(testConfig().paths.workspaceRoot, path.resolve(backendRoot, "../.."));
  assert.equal(testConfig({ MOBILE_TRIGGER_TOKEN: "secret" }).server.token, "secret");
  assert.equal(testConfig({ PORT: "9000" }).server.port, 9000);
});

test("history is off unless a database url is set", () => {
  assert.deepEqual(normalizeHistory(undefined), { driver: "off", url: "", database: "engineering_agent" });
  assert.equal(normalizeHistory({ driver: "mongodb", url: "mongodb://localhost:27017", database: "runs" }).database, "runs");
  assert.throws(() => normalizeHistory({ driver: "postgres" }), /RUN_HISTORY_URL/);
  assert.throws(() => normalizeHistory({ driver: "mysql", url: "mysql://localhost" }), /Unknown history.driver/);
});

test("environment references in YAML resolve with fallbacks", () => {
  const env = { HOST: "example.org", EMPTY: "" };
  assert.equal(interpolate("https://${HOST}/x", env), "https://example.org/x");
  assert.equal(interpolate("${MISSING:-../..}", env), "../..");
  assert.equal(interpolate("${EMPTY:-fallback}", env), "fallback");
  assert.equal(interpolate("${MISSING}", env), "");
  assert.deepEqual(interpolate({ list: ["${HOST}"], port: 1 }, env), { list: ["example.org"], port: 1 });
});

test("the issue key pattern and each application's projects are configurable", () => {
  const config = testConfig();
  assert.equal(issueKeyRegExp(config).test("ACME-41763"), true);
  assert.equal(issueKeyRegExp(config).test("acme-1"), false);
  assert.equal(issueKeyExample(config), "ACME-123");

  // A tracker with lowercase or numeric keys, such as 2024-17, is one line in agent.yaml.
  const numeric = issueKeyRegExp("\\d{4}-\\d+");
  assert.equal(numeric.test("2024-17"), true);
  assert.equal(numeric.test("ACME-1"), false);
  assert.equal(numeric.test("x2024-17"), false);

  // A trailing dash in projects is accepted, so "ACME-" and "ACME" mean the same.
  const app = normalizeApplication({ id: "a", projects: ["ACME-"], scm: { provider: "github", namespace: "acme" } });
  assert.deepEqual(app.projects, ["ACME"]);
});

test("project key resolves Acme and unknown projects fail", () => {
  const { applications } = testConfig();
  assert.equal(resolveApplication(applications, { projectKey: "ACME", summary: "frontend", description: "" }).id, "acme");
  assert.throws(
    () => resolveApplication(applications, { projectKey: "ABC", summary: "frontend", description: "unrelated" }),
    /No enabled application claims project ABC/
  );
});

test("an application can use its own Jira site and CodeCommit", () => {
  const app = normalizeApplication({
    id: "claims",
    projects: ["CLM"],
    tracker: { base_url: "https://jira.example.com/", email_env: "JIRA_EMAIL_CLAIMS", token_env: "JIRA_API_TOKEN_CLAIMS" },
    scm: { provider: "codecommit", region: "ap-southeast-1" },
    repositories: ["claims-api"],
  });
  assert.equal(app.scm.provider, "codecommit");
  assert.equal(app.tracker?.baseUrl, "https://jira.example.com");
  assert.equal(app.tracker?.emailEnv, "JIRA_EMAIL_CLAIMS");
  const typed = normalizeApplication({
    id: "claims",
    projects: ["CLM"],
    tracker: {
      subtask_issue_type: "Analysis",
      subtask_issue_types: { impact: "Analysis", development: "Coding", testing: "UT Case Execution", integration: "Testing Execution" },
    },
    scm: { provider: "github", namespace: "acme" },
    repositories: ["claims-api"],
  });
  const workflow = applyApplicationIssueTypes(resolveWorkflow(testConfig().workflowConfig, "full"), typed);
  assert.equal(workflow.tracker.subtask_issue_types.development, "Coding");
  assert.equal(workflow.tracker.subtask_issue_types.integration, "Testing Execution");
  assert.equal(workflow.tracker.subtask_issue_type, "Analysis");
  assert.equal(applyApplicationIssueTypes(resolveWorkflow(testConfig().workflowConfig, "full"), app).tracker.subtask_issue_type, "Sub-task");
  assert.equal(app.repositories[0].url, "https://git-codecommit.ap-southeast-1.amazonaws.com/v1/repos/claims-api");
  assert.equal(applicationByProject([app], "CLM-2930")?.id, "claims");
  assert.equal(applicationByProject([app], "PAY-1"), undefined);
});

test("disabled applications do not win a duplicate project match", () => {
  const enabled: Application = normalizeApplication({ id: "live", projects: ["APP"], scm: { provider: "bitbucket", namespace: "w" } });
  const disabled: Application = { ...enabled, id: "old", enabled: false };
  assert.equal(resolveApplication([disabled, enabled], { projectKey: "APP", summary: "", description: "" }).id, "live");
});

test("every provider has a default clone URL and checks its required settings", () => {
  const github = normalizeApplication({ id: "g", scm: { provider: "github", owner: "acme" }, repositories: ["web"] });
  assert.equal(github.repositories[0].url, "https://github.com/acme/web");
  assert.equal(github.default_branch, "main");

  const enterprise = normalizeApplication({ id: "e", scm: { provider: "github", namespace: "acme", web_url: "https://github.example.com/" }, repositories: ["web"] });
  assert.equal(enterprise.repositories[0].url, "https://github.example.com/acme/web");

  const gitlab = normalizeApplication({ id: "l", scm: { provider: "gitlab", group: "acme/platform" }, repositories: [{ name: "billing", path: "services/billing" }] });
  assert.equal(gitlab.repositories[0].url, "https://gitlab.com/acme/platform/billing");
  assert.equal(gitlab.repositories[0].path, "services/billing");

  const codecommit = normalizeApplication({ id: "c", scm: { provider: "codecommit", region: "eu-west-1" }, repositories: ["claims"] });
  assert.equal(codecommit.repositories[0].url, "https://git-codecommit.eu-west-1.amazonaws.com/v1/repos/claims");
  assert.equal(normalizeApplication({ id: "c", scm: { provider: "codecommit" } }, undefined, { AWS_REGION: "ap-south-1" }).scm.region, "ap-south-1");

  assert.throws(() => normalizeApplication({ id: "x", scm: { provider: "svn" } }), /bitbucket, github, gitlab, codecommit/);
  assert.throws(() => normalizeApplication({ id: "x", scm: { provider: "github" } }), /scm.namespace/);
  assert.throws(() => normalizeApplication({ id: "x", scm: { provider: "codecommit" } }, undefined, {}), /AWS_REGION/);
  assert.throws(() => normalizeApplication({ id: "x", scm: { provider: "github", namespace: "a" }, execution: "remote" }), /local or cloud/);
});

test("the earlier flat applications.yaml layout still loads", () => {
  const app = normalizeApplication({
    id: "acme",
    display_name: "Acme Platform",
    jira_projects: ["ACME"],
    provider: "bitbucket",
    bitbucket_workspace: "acme-team",
    execution: "cursor_cloud",
    default_branch: "master",
    clone_url_template: "https://bitbucket.org/acme-team/{name}",
    repositories: ["core-api"],
  });
  assert.equal(app.name, "Acme Platform");
  assert.deepEqual(app.projects, ["ACME"]);
  assert.equal(app.scm.namespace, "acme-team");
  assert.equal(app.execution, "cloud");
  assert.equal(app.repositories[0].url, "https://bitbucket.org/acme-team/core-api");
});

test("the starter applications in examples/ load as a config folder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-config-"));
  try {
    fs.cpSync(path.join(backendRoot, "starter-config"), dir, { recursive: true });
    fs.rmSync(path.join(dir, "applications"), { recursive: true });
    fs.cpSync(path.join(backendRoot, "starter-config", "examples", "applications"), path.join(dir, "applications"), { recursive: true });
    const config = loadConfig({ configDir: dir, env: {} });
    const byId = Object.fromEntries(config.applications.map((app) => [app.id, app]));
    assert.deepEqual(Object.keys(byId).sort(), ["claims", "payments", "platform", "storefront"]);
    assert.equal(byId.payments.scm.provider, "bitbucket");
    assert.equal(byId.payments.repositories[0].url, "https://bitbucket.org/acme-team/payments-api");
    assert.match(byId.payments.instructions ?? "", /minor units/);
    assert.equal(byId.storefront.scm.provider, "github");
    assert.equal(byId.storefront.conventions.branch, "feature/{key}");
    assert.match(byId.storefront.instructions ?? "", /Playwright|playwright/);
    assert.deepEqual(byId.storefront.integration.suites.map((suite) => [suite.name, suite.type]), [["web-e2e", "playwright"], ["api-integration", "command"]]);
    assert.deepEqual(byId.storefront.integration.services.map((service) => service.name), ["api", "web"]);
    assert.equal(byId.platform.integration.services[0].readyPattern, "billing-service.*Started");
    assert.equal(byId.platform.scm.provider, "gitlab");
    assert.equal(byId.platform.conventions.commitMessage, "[{key}] {message}");
    assert.equal(byId.claims.scm.provider, "codecommit");
    assert.equal(byId.claims.scm.region, "us-east-1");
    assert.equal(resolveApplication(config.applications, { projectKey: "SHOP", summary: "", description: "" }).id, "storefront");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a run can tick and untick single steps and sub-tasks of its mode", () => {
  const { workflowConfig } = testConfig();
  const full = stepsOf(resolveWorkflow(workflowConfig, "full", [], {}, {}));
  assert.equal(full["impact-analysis"], true);
  assert.equal(full["development-subtask"], true);

  // A quick change: only the code, its unit tests and a pull request, with no sub-tasks.
  const quick = stepsOf(
    resolveWorkflow(workflowConfig, "full", ["impact-analysis", "developer-testing", "integration-testing", "impact-analysis-subtask", "development-subtask", "developer-testing-subtask", "integration-testing-subtask", "tracker-comments", "tracker-updates"], {}, {})
  );
  assert.deepEqual(
    Object.entries(quick).filter(([, on]) => on).map(([name]) => name),
    ["development", "unit-tests", "pr"]
  );

  // A step switched on that its mode leaves off.
  const analysis = stepsOf(resolveWorkflow(workflowConfig, "analysis", [], { enables: ["developer-testing"] }, {}));
  assert.equal(analysis["developer-testing"], true);
  assert.equal(analysis.development, false);
});

test("workflow modes and skip flags stay independent", () => {
  const { workflowConfig } = testConfig();

  const analysis = resolveWorkflow(workflowConfig, "analysis", [], {}, {});
  assert.equal(analysis.impact_analysis, true);
  assert.equal(analysis.development, false);
  assert.equal(analysis.create_pr, false);
  assert.equal(analysis.tracker_updates, true);
  assert.equal(analysis.tracker.update_status, false);

  const codeOnly = resolveWorkflow(workflowConfig, "code-only", [], {}, {});
  assert.equal(codeOnly.impact_analysis, false);
  assert.equal(codeOnly.development, true);
  assert.equal(codeOnly.unit_tests, true);
  assert.equal(codeOnly.create_development_subtask, false);
  assert.equal(codeOnly.create_pr, false);

  const manual = resolveWorkflow(workflowConfig, "manual-subtasks", [], {}, {});
  assert.equal(manual.development, true);
  assert.equal(manual.create_impact_analysis_subtask, false);
  assert.equal(manual.create_developer_testing_subtask, false);
  assert.equal(manual.create_pr, true);

  const skipped = resolveWorkflow(workflowConfig, "full", ["impact-analysis-subtask", "pr", "jira-updates"], {}, {});
  assert.equal(skipped.impact_analysis, true);
  assert.equal(skipped.create_impact_analysis_subtask, false);
  assert.equal(skipped.create_pr, false);
  assert.equal(skipped.tracker_updates, false);

  assert.deepEqual(planPhases(resolveWorkflow(workflowConfig, "full", [], {}, {})), [
    "impact_analysis",
    "development",
    "developer_testing",
    "integration_testing",
    "gate_pr",
    "pull_request",
    "tracker_closeout",
  ]);
  assert.deepEqual(planPhases(resolveWorkflow(workflowConfig, "integration", [], {}, {})), ["integration_testing", "tracker_closeout"]);
  assert.equal(resolveWorkflow(workflowConfig, "full", [], {}, {}).story_writing, false);
  assert.deepEqual(planPhases(resolveWorkflow(workflowConfig, "story", [], {}, {})), ["story_writing"]);
  assert.equal(resolveWorkflow(workflowConfig, "story", [], {}, {}).tracker.story_issue_type, "Story");
  assert.equal(resolveWorkflow(workflowConfig, "analysis", [], {}, {}).integration_testing, false);
  // An analysis-only run plans test design only when it asked for it by name, as the console button does.
  assert.ok(!planPhases(resolveWorkflow(workflowConfig, "analysis", [], {}, {})).includes("test_design"));
  assert.deepEqual(planPhases(resolveWorkflow(workflowConfig, "analysis", [], { enables: ["test-design"] }, {})), ["impact_analysis", "test_design", "tracker_closeout"]);
  assert.equal(resolveWorkflow(workflowConfig, "code-only", [], {}, {}).integration_testing, false);
  assert.equal(resolveWorkflow(workflowConfig, "full", ["integration-testing"], {}, {}).integration_testing, false);
  assert.equal(resolveWorkflow(workflowConfig, "full", [], { skipSubtasks: true }, {}).create_integration_testing_subtask, false);
  assert.throws(() => resolveWorkflow(workflowConfig, "everything", [], {}, {}), /Use full, analysis, code-only, integration, manual-subtasks/);
});

test("tracker status stays manual unless --update-status is passed", () => {
  const { workflowConfig } = testConfig();
  const full = resolveWorkflow(workflowConfig, "full", [], {}, {});
  assert.equal(full.tracker.update_status, false);
  assert.equal(full.tracker.add_comments, false);
  assert.equal(full.tracker.create_subtasks, true);
  assert.deepEqual(full.tracker.subtask_issue_types, { impact: "Sub-task", development: "Sub-task", testing: "Sub-task", integration: "Sub-task" });
  assert.deepEqual(full.tracker.subtask_titles, { impact: "Impact Analysis", development: "Development", testing: "Developer Testing", integration: "Integration Testing" });
  assert.equal(full.create_impact_analysis_subtask, true);

  const skipped = resolveWorkflow(workflowConfig, "full", [], { skipSubtasks: true }, {});
  assert.equal(skipped.tracker.create_subtasks, false);
  assert.equal(skipped.create_impact_analysis_subtask, false);
  assert.equal(skipped.create_development_subtask, false);
  assert.equal(skipped.create_developer_testing_subtask, false);
  assert.equal(skipped.impact_analysis, true);

  assert.equal(resolveWorkflow(workflowConfig, "full", [], { updateStatus: true }, {}).tracker.update_status, true);
  assert.equal(resolveWorkflow(workflowConfig, "full", [], {}, { JIRA_ADD_COMMENTS: "true" }).tracker.add_comments, true);
  assert.equal(resolveWorkflow(workflowConfig, "full", [], {}, { JIRA_CREATE_SUBTASKS: "false" }).tracker.create_subtasks, false);
});

test("the earlier jira: section and jira_updates flag map onto the tracker names", () => {
  const legacy = normalizeWorkflowConfig({
    defaults: { impact_analysis: true, create_impact_analysis_subtask: true, development: true, create_development_subtask: true, unit_tests: true, developer_testing: true, create_developer_testing_subtask: true, create_pr: true, jira_updates: false },
    jira: { add_comments: true, subtask_issue_types: { impact: "Analysis" } },
    commands: { quiet: { jira_updates: false } },
  });
  const workflow = resolveWorkflow(legacy, "full", [], {}, {});
  assert.equal(workflow.tracker_updates, false);
  assert.equal(workflow.tracker.add_comments, true);
  assert.equal(workflow.tracker.subtask_issue_types.impact, "Analysis");
  assert.equal(workflow.tracker.subtask_titles.testing, "Developer Testing");
  assert.equal(resolveWorkflow(legacy, "quiet", [], {}, {}).tracker_updates, false);
  // A workflow file from before integration testing existed keeps it off.
  assert.equal(workflow.integration_testing, false);
  assert.equal(workflow.create_integration_testing_subtask, false);
});

test("implementation approval gate is inserted only when development will run", () => {
  const workflow = {
    impact_analysis: true,
    create_impact_analysis_subtask: true,
    development: true,
    create_development_subtask: true,
    unit_tests: true,
    developer_testing: false,
    create_developer_testing_subtask: false,
    story_writing: false,
    integration_testing: false,
    create_integration_testing_subtask: false,
    create_pr: false,
    tracker_updates: false,
    gates: { approve_before_implementation: true, approve_before_pr: true, approve_before_merge: false, approve_before_deploy: false },
    delivery: { review: false, merge: false, deploy: false, deployFirst: false },
    tracker: {
      update_status: false,
      add_comments: false,
      create_subtasks: true,
      start_status: "In Progress",
      pull_request_status: "In Review",
      subtask_issue_type: "Sub-task",
      subtask_issue_types: { impact: "Analysis", development: "Coding", testing: "UT Case Execution", integration: "E2E" },
      subtask_titles: { impact: "Impact Analysis", development: "Development", testing: "Developer Testing", integration: "Integration Testing" },
      story_issue_type: "Story",
    },
  } satisfies Workflow;
  assert.deepEqual(planPhases(workflow), ["impact_analysis", "gate_implementation", "development"]);
});

test("the saved agent account switches until a flag overrides it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-account-"));
  const shipped = testConfig();
  const config = { ...shipped, paths: { ...shipped.paths, backendRoot: dir } };
  try {
    assert.equal(resolveAccount(config).id, "official");
    saveActiveAccount(config, "personal");
    assert.equal(fs.readFileSync(path.join(dir, ".active-account"), "utf8").trim(), "personal");
    assert.equal(resolveAccount(config).id, "personal");
    assert.equal(resolveAccount(config, "official").email, "dev@example.com");
    assert.throws(() => resolveAccount(config, "work"), /official, personal, claude/);
    assert.equal(resolveAccount(config, "official").engine, "cursor");
    assert.equal(resolveAccount(config, "claude").engine, "claude");
    const claude = resolveAccount(config, "claude");
    assert.throws(() => accountCredential(claude, {}), /ANTHROPIC_API_KEY.*Anthropic API key.*claude setup-token.*CLAUDE_CODE_OAUTH_TOKEN/);
    assert.throws(() => accountCredential(resolveAccount(config, "personal"), {}), /CURSOR_API_KEY_PERSONAL/);
    assert.throws(() => accountCredential(resolveAccount(config, "personal"), { CLAUDE_CODE_OAUTH_TOKEN: "t" }), /CURSOR_API_KEY_PERSONAL/, "only Claude accounts use the subscription token");

    // An API key wins; without one, a Claude account uses the subscription token.
    assert.deepEqual(accountCredential(claude, { ANTHROPIC_API_KEY: "sk-key", CLAUDE_CODE_OAUTH_TOKEN: "t" }), { variable: "ANTHROPIC_API_KEY", value: "sk-key", label: "API key" });
    assert.deepEqual(accountCredential(claude, { ANTHROPIC_API_KEY: " ", CLAUDE_CODE_OAUTH_TOKEN: " t " }), { variable: "CLAUDE_CODE_OAUTH_TOKEN", value: "t", label: "Claude subscription" });

    // The earlier .cursor-account file is still read.
    fs.rmSync(path.join(dir, ".active-account"));
    fs.writeFileSync(path.join(dir, ".cursor-account"), "claude\n");
    assert.equal(resolveAccount(config).id, "claude");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("the shipped config is generic: no applications, and no installation's names", () => {
  const config = shippedConfig();
  assert.equal(config.product.name, "Engineering Agent");
  assert.deepEqual(config.applications.map((app) => app.id), ["demo"], "the starter ships one sample application");
  assert.deepEqual(config.accounts.map((account) => account.id), ["cursor", "claude"]);
  assert.equal(config.paths.outputs.subtasks, path.join(config.paths.workspaceRoot, "subtasks"));
  assert.throws(() => resolveApplication(config.applications, { projectKey: "PROJ", summary: "", description: "" }), /No enabled application/);

  // Shipped files carry no real person or company. Emails are example.com, and AGENT_FORBIDDEN_TERMS
  // (comma-separated) adds an installation's own names to check before a release.
  const shipped = [
    "starter-config",
    "defaults",
    "docs",
    "src",
    "README.md",
    ".env.example",
    "../README.md",
    "../ui/src",
    "../ui/README.md",
    "../ui/index.html",
  ].map((item) => path.join(backendRoot, item));
  const walk = (item: string): string[] => (fs.statSync(item).isDirectory() ? fs.readdirSync(item).flatMap((name) => walk(path.join(item, name))) : [item]);
  const files = shipped.flatMap((item) => walk(item));
  const forbidden = (process.env.AGENT_FORBIDDEN_TERMS ?? "")
    .split(",")
    .map((term) => term.trim().toLowerCase())
    .filter(Boolean);
  for (const file of files) {
    const text = fs.readFileSync(file, "utf8");
    for (const email of text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) ?? []) {
      assert.match(email, /@(example\.com|anthropic\.com)$/, `${file}: ${email}`);
    }
    for (const term of forbidden) assert.equal(text.toLowerCase().includes(term), false, `${file} mentions ${term}`);
  }
});

test("ui.voice is on unless turned off, and turning voice off turns all of it off", () => {
  assert.deepEqual(normalizeUi(undefined), { voice: { enabled: true, dictation: true, readAloud: true } });
  assert.equal(normalizeUi({ theme: { brand: "#0049C0" } }).theme?.brand, "#0049C0");
  assert.throws(() => normalizeUi({ theme: { brand: "blue" } }), /hex colour/);
  assert.deepEqual(normalizeUi({ voice: { dictation: false } }), { voice: { enabled: true, dictation: false, readAloud: true } });
  assert.deepEqual(normalizeUi({ voice: { read_aloud: "false" } }), { voice: { enabled: true, dictation: true, readAloud: false } });
  assert.deepEqual(normalizeUi({ voice: { enabled: false } }), { voice: { enabled: false, dictation: false, readAloud: false } });
  assert.deepEqual(normalizeUi({ voice: { enabled: "true", dictation: "" } }).voice.dictation, true);
});
