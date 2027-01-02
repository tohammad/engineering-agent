import fs from "node:fs";
import path from "node:path";
import yaml from "yaml";
import { AgentConfig, issueKeyExample } from "../../platform/config/index.js";
import { buildCosts, CostItem } from "./costs.js";
import { buildSecurity, Security } from "./security.js";
import { actorEnv } from "../../platform/usercredentials/actor.js";

export interface CliOption {
  flag: string;
  /** What follows the flag, such as =<id>. Empty for a switch. */
  value: string;
  summary: string;
  /** The values it accepts, when there is a fixed list. */
  choices?: string[];
  default?: string;
}

export interface CliCommand {
  id: string;
  command: string;
  summary: string;
  examples: string[];
  /** Option groups the command takes. Run options are listed once, under the first command. */
  options?: CliOption[];
}

export interface OptionGroup {
  title: string;
  hint: string;
  options: CliOption[];
}

export interface ConfigFile {
  name: string;
  path: string;
  exists: boolean;
  /** What it controls, in a sentence. */
  controls: string;
  /** When to change it before running a story. */
  changeWhen: string;
  /** Top-level sections in the file, each with what it does. */
  sections?: Array<{ key: string; summary: string }>;
}

export interface Reference {
  runner: string;
  commands: CliCommand[];
  runOptions: OptionGroup[];
  labels: Array<{ label: string; flags: string[] }>;
  configFiles: ConfigFile[];
  environment: Array<{ name: string; group: string; summary: string; set: boolean }>;
  notes: string[];
  costs: CostItem[];
  security: Security;
}

const opt = (flag: string, summary: string, extra: Partial<CliOption> = {}): CliOption => ({ flag, value: "", summary, ...extra });
const val = (flag: string, value: string, summary: string, extra: Partial<CliOption> = {}): CliOption => ({ flag, value, summary, ...extra });

/** Every option `npm run agent` takes, by what it is for. The test checks these against the usage text. */
export const runOptionGroups: OptionGroup[] = [
  {
    title: "What to run",
    hint: "Which stages run, and for how long the agent works.",
    options: [
      val("--only", "=<mode>", "Run part of the workflow.", { choices: ["story", "analysis", "code-only", "manual-subtasks", "investigate-bug", "resolve-bug", "deploy"], default: "the full workflow" }),
      val("--skip", "=<stage,stage>", "Skip stages, such as impact-analysis, integration-testing, unit-tests, or developer-testing."),
      val("--with", "=<stage,stage>", "Turn on stages that are off by default, such as test-design or developer-testing."),
      val("--effort", "=<level>", "How much thinking the agent does. Lower is faster.", { choices: ["low", "medium", "high", "xhigh", "max"] }),
      opt("--plan-only", "Plan the work and stop before any code is written."),
      opt("--fresh", "Start over and ignore the saved state of an earlier run."),
      val("--context", "=KEY,KEY", "Other stories to read for background. They are not implemented."),
    ],
  },
  {
    title: "Branch and pull request",
    hint: "Where the code goes.",
    options: [
      val("--pr", "=<mode>", "One pull request per story, or one for all of them.", { choices: ["separate", "one"], default: "separate" }),
      val("--branch", "=<name>", "The branch to use. For one story, or for --pr=one."),
      val("--base", "=<branch>", "The branch the pull request goes into. Defaults to the story's target branch, then the application's default."),
      val("--start-from", "=<branch>", "Start a new story branch from this branch instead of the base, such as the branch of the story it builds on. The pull request still goes to the base. Epic runs set it for each stacked story."),
      opt("--parallel", "Run several stories at the same time (needs --pr=separate)."),
      val("--order", "=<order>", "The same as --parallel, written out.", { choices: ["sequence", "parallel"], default: "sequence" }),
    ],
  },
  {
    title: "Review, merge and deploy",
    hint: "What happens after the code is written. All of it is off unless you name it.",
    options: [
      val("--review", "=<level>", "AI review of the pull request.", { choices: ["mild", "standard", "strict"], default: "off" }),
      val("--review-account", "=<id>", "A second account to give a second opinion. Needs --review."),
      val("--merge", "[=<mode>]", "Merge the pull request. A bare --merge means approval.", { choices: ["off", "approval", "auto"], default: "off" }),
      val("--merge-strategy", "=<strategy>", "How the pull request is merged.", { choices: ["merge", "squash", "fast-forward"] }),
      val("--deploy", "=<env>", "Deploy to an environment from the application's delivery settings, such as sandbox or uat."),
      val("--deploy-order", "=<order>", "Deploy before or after the merge.", { choices: ["after-merge", "before-merge"], default: "after-merge" }),
      val("--deploy-ref", "=<ref>", "Deploy the story's branch or the base branch.", { choices: ["branch", "base"], default: "branch" }),
      opt("--deploy-approval", "Stop for approval before the deploy."),
      opt("--deploy-auto-approve", "Skip the deploy approval, where the environment allows it."),
    ],
  },
  {
    title: "Approvals and tests",
    hint: "Gates you add to a run, and the optional suites.",
    options: [
      val("--gate", "=<gate>", "Stop for approval at this point. You can repeat it.", { choices: ["implementation", "pr", "merge", "deploy"] }),
      opt("--approve", "Approve the gate a paused run is waiting at, and continue."),
      opt("--approve-all", "Approve every remaining gate."),
      val("--with-suite", "=<name>", "Also run an optional test suite from the application's integration_testing settings."),
      val("--tier", "=<tier>", "Run the suites in a test tier, optional ones included. Name several with commas.", { choices: ["smoke", "sanity", "regression"], default: "the default suites" }),
      val("--skip-suite", "=<name>", "Do not run this test suite."),
    ],
  },
  {
    title: "Tools, account and engine",
    hint: "Which services and which agent account to use.",
    options: [
      val("--account", "=<id>", "The agent account to use. See: npm run account."),
      opt("--local", "Run the agent on this machine."),
      opt("--cloud", "Run the agent in the cloud, where the account supports it."),
      val("--tracker", "=<tool>", "The tracker, or off for a run that does not touch it.", { choices: ["jira", "off"] }),
      val("--scm", "=<tool>", "The source host.", { choices: ["bitbucket", "github", "gitlab", "codecommit"] }),
      val("--database", "=<tool>", "The run-history database.", { choices: ["postgres", "mongodb", "off"] }),
      opt("--update-status", "Move the story through its statuses as the run goes."),
      opt("--skip-subtasks", "Do not create sub-tasks for the stages."),
    ],
  },
  {
    title: "Extra context for the agent",
    hint: "Anything you want the agent to read before it starts.",
    options: [
      val("--notes", '="text"', "Instructions or background, as text."),
      val("--notes-file", "=<path>", "The same, read from a file."),
      val("--attach", "=<path,path>", "Files to read: documents, screenshots, logs. Up to 10."),
      val("--files", "=<repo/path,...>", "Files in the repositories to focus on."),
    ],
  },
  {
    title: "Writing a story",
    hint: "Draft a story from a requirement instead of implementing one.",
    options: [
      opt("--write-story", "Write a story from a requirement."),
      val("--app", "=<id>", "The application the story is for."),
      val("--project", "=<KEY>", "The tracker project to publish into."),
      val("--requirement", '="text"', "What the story should be about."),
      val("--requirement-file", "=<path>", "The same, read from a file."),
      opt("--publish", "Publish the written story to the tracker."),
      opt("--implement", "Implement the story after writing it."),
      val("--from-story", "=<draft-id>", "Implement a story that was already written."),
    ],
  },
];

export function referenceCommands(example: string): CliCommand[] {
  return [
    {
      id: "agent",
      command: "npm run agent -- <KEY> [more keys] [options]",
      summary: "Implement one or more stories: analysis, code, tests, pull request, and what you ask for after.",
      examples: [`npm run agent -- ${example}`, `npm run agent -- ${example} --effort=low --review=mild --deploy=sandbox`, `npm run agent -- ${example} --notes="Keep the API unchanged" --attach=./spec.pdf`, `npm run agent -- ${example} --plan-only`],
    },
    {
      id: "bug",
      command: "npm run agent -- <BUG KEY> --only=investigate-bug | --only=resolve-bug [options]",
      summary: "Investigate a bug: find the root cause and write a root cause report, changing no code. Resolve a bug: find the cause, fix it with a regression test, run the related tests and open a pull request that carries the report.",
      examples: [`npm run agent -- ${example} --only=investigate-bug`, `npm run agent -- ${example} --only=resolve-bug --effort=high --review=standard`, `npm run agent -- ${example} --only=investigate-bug --attach=./error.log --notes="Started after Tuesday's release"`],
    },
    {
      id: "story",
      command: 'npm run agent -- --write-story --app=<id> --requirement="text" [--publish] [--implement]',
      summary: "Write a story from a requirement. Add --publish to create it in the tracker, and --implement to build it.",
      examples: ['npm run agent -- --write-story --app=<id> --requirement="Let users export invoices as CSV" --publish', "npm run agent -- --from-story=<draft-id> --publish"],
    },
    {
      id: "listen",
      command: "npm run agent:listen",
      summary: "Start the server: this console, picking up stories from the tracker, and webhooks. Restart it after you change a config file.",
      examples: ["npm run agent:listen"],
    },
    {
      id: "pr-review",
      command: 'npm run pr-review -- <pull request URL | repository#123> [--app=<id>] [--account=<id>] [--profile=<id>] [--set=performance:skip,tests:strict] [--context="..."] [--second=off|auto|<account>] [--post] [--json] [--out=report.md]',
      summary: "Review a pull request and rate it. --second asks a different agent (for example Cursor when Claude reviews) for a second opinion and shows where the two agree. --profile says what kind of change it is (standard, one-time-script, prototype, hot-path, security-sensitive, or one your application defines), so a one-off script is not judged like a production service. --set changes how much a dimension matters (skip, relaxed, normal, strict). --post adds the findings to it.",
      examples: ["npm run pr-review -- repository#123 --post", "npm run pr-review -- post <review-id> --issues=1,3 --yes   (post only the findings you choose)", "npm run pr-review -- repository#123 --profile=one-time-script", "npm run pr-review -- repository#123 --second=auto   (ask for a second opinion up front)", "npm run pr-review -- second <review-id>   (ask for one after a review, only when you want it)", 'npm run pr-review -- repository#123 --set=performance:skip,scalability:skip --context="Runs once on the migration weekend"'],
    },
    {
      id: "groom",
      command: "npm run groom -- <KEY> [--account=<id>] [--post] [--json] [--out=report.md]",
      summary: "Check that a story is ready to implement, and say what is missing. --post writes the result to the story.",
      examples: [`npm run groom -- ${example} --post`],
    },
    {
      id: "comment",
      command: "npm run comment -- <KEY> --file=comment.md [--edit=<comment-id>] [--post]",
      summary: "Post a markdown file as a comment on an issue, from the account whose token is in .env. Without --post it only shows the account and the comment. Text that looks like a secret or personal data is refused. Write @[Name](accountid:ID) to tag a person.",
      examples: [`npm run comment -- ${example} --file=comment.md --post`],
    },
    {
      id: "epic",
      command: 'npm run epic -- plan <file> --app=<id> [--epic=<KEY> | --new-epic="name"] [--publish] | publish <draft-id> | list | show <EPIC-KEY> | create "name"',
      summary: "Turn a requirement document (a page, deck, document or text) into stories under an epic. plan only drafts them; publish (or --publish) creates the epic and stories in the tracker. show lists everything under an epic.",
      examples: ['npm run epic -- plan "docs/requirements.html" --app=<id> --new-epic="Checkout redesign pilot"', "npm run epic -- publish <draft-id> --new-epic=\"Seller Overview pilot\"", `npm run epic -- show ${example}`],
    },
    {
      id: "account",
      command: "npm run account -- [<id>]",
      summary: "Show the agent accounts, or switch the active one.",
      examples: ["npm run account", "npm run account -- <id>"],
    },
    {
      id: "usage",
      command: "npm run usage -- [--account=<id>] [--json]",
      summary: "Show the tokens and cost each agent account used today and this month, against the limits declared for it, with warnings.",
      examples: ["npm run usage", "npm run usage -- --account=claude --json"],
    },
    {
      id: "receipt",
      command: "npm run receipt -- verify <receipt.json> [document ...] [--topic=0.0.x] [--network=testnet|mainnet] | publish <KEY> | create-topic",
      summary: "Check a delivery receipt against the public ledger, publish one that could not be published when its run finished, or create the topic receipts go to. Verifying needs no account. Receipts are off unless agent.yaml turns them on.",
      examples: ["npm run receipt -- verify RECEIPT.json --topic=0.0.12345", `npm run receipt -- publish ${example}`],
    },
    {
      id: "notify",
      command: "npm run notify -- [test]",
      summary: "Show where notifications go (Teams, WhatsApp), or send a test message to each.",
      examples: ["npm run notify", "npm run notify -- test"],
    },
    {
      id: "jenkins",
      command: "npm run jenkins -- check [--app=<id>] [--env=<id>]",
      summary: "Check that the deploy jobs and credentials work, without deploying.",
      examples: ["npm run jenkins -- check --env=sandbox"],
    },
    {
      id: "isolation",
      command: "npm run isolation -- check [--app=<id>] [--offline]",
      summary: "Check that runs can use their own worktrees, so several stories can run at once.",
      examples: ["npm run isolation -- check"],
    },
    {
      id: "test-db",
      command: "npm run test-db -- status | reset | env [--allow-remote]",
      summary: "Look at, empty, or get the environment lines for the test database.",
      examples: ["npm run test-db -- status", "npm run test-db -- env"],
    },
    {
      id: "publish-docs",
      command: "npm run publish-docs -- <KEY>",
      summary: "Publish a story's documents (impact analysis, sub-task notes) to the tracker.",
      examples: [`npm run publish-docs -- ${example}`],
    },
    {
      id: "test",
      command: "npm test    |    npm run typecheck",
      summary: "Run the agent's own tests, or its type check.",
      examples: ["npm test", "npm run typecheck"],
    },
  ];
}

const applicationSections: Record<string, string> = {
  id: "The application's id, used with --app.",
  name: "The name shown in this console.",
  home: "The words on the console's first screen.",
  enabled: "Turn the application on or off.",
  projects: "The tracker projects it owns, so a story is routed to it.",
  routing_keywords: "Words that route a story to this application.",
  scm: "The source host and namespace.",
  default_branch: "The branch pull requests go into when the story names none.",
  execution: "Whether the agent works on this machine or in the cloud.",
  tools: "Which tracker, source host and database tools it uses.",
  conventions: "Branch and commit naming.",
  instructions: "The file of rules the agent must follow for this application.",
  repositories: "The repositories, their stacks, and the commands to set up and test each.",
  integration_testing: "Which test suites run, the services they need, related-test selection, and test data.",
  delivery: "Review level, merge, and deploy environments and jobs.",
  intake: "The default flags for stories picked up from the tracker, and the rules of the pick-up.",
  isolation: "Whether each run works in its own worktree.",
  test_management: "Where designed test cases and results are kept, such as Xray.",
  skills: "Skill folders the Claude agent loads for this application.",
};

const agentSections: Record<string, string> = {
  product: "The product name shown in the console.",
  tracker: "The tracker, its key pattern, and its issue types.",
  workspace: "The folder that holds the checkouts and generated documents.",
  outputs: "Where generated documents go.",
  state: "Where saved run state is kept.",
  history: "The run-history database.",
  server: "The port, the access token, and the console build.",
  intake: "Which stories the agent picks up, the statuses it uses, and the label-to-flags map.",
};

const workflowSections: Record<string, string> = { workflow: "Which stages run by default, the approval gates, and how the tracker is updated." };

function sectionsOf(file: string, known: Record<string, string>) {
  if (!fs.existsSync(file)) return undefined;
  try {
    const body = yaml.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown> | null;
    return Object.keys(body ?? {}).map((key) => ({ key, summary: known[key] ?? "" }));
  } catch {
    return undefined;
  }
}

const environmentVariables: Array<{ name: string; group: string; summary: string }> = [
  { name: "JIRA_BASE_URL", group: "Jira", summary: "Your Jira site, such as https://yourcompany.atlassian.net." },
  { name: "JIRA_EMAIL", group: "Jira", summary: "The account that owns the API token." },
  { name: "JIRA_API_TOKEN", group: "Jira", summary: "A Jira API token (with the read:jira-work and write:jira-work scopes)." },
  { name: "BITBUCKET_API_TOKEN", group: "Source host", summary: "Bitbucket access for pull requests." },
  { name: "GITHUB_TOKEN", group: "Source host", summary: "GitHub access, when the application uses GitHub." },
  { name: "ANTHROPIC_API_KEY", group: "Agent", summary: "Claude, with an API key. Or use CLAUDE_CODE_OAUTH_TOKEN for a subscription." },
  { name: "CLAUDE_CODE_OAUTH_TOKEN", group: "Agent", summary: "Claude, with a subscription token." },
  { name: "CLAUDE_MODEL", group: "Agent", summary: "Which Claude model the agent uses." },
  { name: "CLAUDE_EFFORT", group: "Agent", summary: "The default effort level when a run names none." },
  { name: "CLAUDE_SKILLS", group: "Agent", summary: "Set to off to stop loading skills." },
  { name: "CURSOR_API_KEY", group: "Agent", summary: "The second-opinion reviewer, when it is Cursor." },
  { name: "SSO_ENABLED", group: "Sign-in", summary: "true turns on Sign in with Microsoft (Entra). The settings are server.sso in agent.yaml." },
  { name: "SSO_ENTITY_ID", group: "Sign-in", summary: "The Identifier (Entity ID) you gave the agent's Entra application." },
  { name: "SSO_CALLBACK_URL", group: "Sign-in", summary: "The Reply URL you gave it. Ends with /auth/saml/callback; https except on localhost." },
  { name: "SSO_SESSION_SECRET", group: "Sign-in", summary: "At least 32 random characters that sign the login cookie. Changing it signs everyone out." },
  { name: "JENKINS_USER", group: "Deploy", summary: "The Jenkins user." },
  { name: "JENKINS_API_TOKEN", group: "Deploy", summary: "The Jenkins API token." },
  { name: "DD_API_KEY", group: "Logs", summary: "Datadog API key, for log search." },
  { name: "DD_APP_KEY", group: "Logs", summary: "Datadog application key (needs logs_read_data)." },
  { name: "AWS_REGION", group: "Logs", summary: "CloudWatch region, when logs use CloudWatch." },
  { name: "XRAY_CLIENT_ID", group: "Tests", summary: "Xray client id, for test cases and results." },
  { name: "XRAY_CLIENT_SECRET", group: "Tests", summary: "Xray client secret." },
  { name: "TEST_MONGODB_URL", group: "Tests", summary: "The test database, whose name ends in _test." },
  { name: "AGENT_CONFIG_DIR", group: "Where things are", summary: "The folder that holds the config files above." },
  { name: "INTAKE_ENABLED", group: "Intake", summary: "Turn on picking up stories from the tracker." },
  { name: "JIRA_UPDATE_STATUS", group: "Jira", summary: "Move stories through statuses as runs go." },
];

export function buildReference(config: AgentConfig, env: NodeJS.ProcessEnv = actorEnv()): Reference {
  const dir = config.paths.configDir;
  const file = (name: string, relative: string, controls: string, changeWhen: string, known?: Record<string, string>): ConfigFile => {
    const target = path.join(dir, relative);
    return { name, path: target, exists: fs.existsSync(target), controls, changeWhen, ...(known ? { sections: sectionsOf(target, known) } : {}) };
  };
  const enabled = config.applications.filter((app) => app.enabled);
  const configFiles: ConfigFile[] = [
    file("agent.yaml", "agent.yaml", "The product, the tracker, where files go, the server, and which stories the agent picks up (intake).", "To change which stories are picked up, the Jira statuses it uses, or the labels that change a run.", agentSections),
    file("workflow.yaml", "workflow.yaml", "Which stages run by default, the approval gates, and how Jira is updated (statuses, sub-tasks, comments).", "To turn a stage on or off for every story, add an approval gate, or change how sub-tasks and statuses move.", workflowSections),
    file("accounts.yaml", "accounts.yaml", "The agent accounts and which one is the default. Each can declare its plan and daily and monthly limits (plan, limits, month_starts_on).", "To use a different agent account, add one, or set the limits you want to be warned about."),
    ...enabled.flatMap((app) => {
      const base = path.relative(dir, app.dir ?? path.join(dir, "applications", app.id)) || ".";
      return [
        file(`${app.name}: application.yaml`, path.join(base, "application.yaml"), "Repositories, tests, review, merge and deploy settings for this application.", "Before running a story: to change the default review, the deploy environment and approvals, which test suites run, or the flags used for stories picked up from Jira.", applicationSections),
        ...[["testing.yaml", "The test suites the agent runs, the isolated test stack and test management.", "To change which suites run, how they are started, or how results are recorded."], ["delivery.yaml", "Review, merge and deploy settings, and which Jira statuses start a run.", "To change the default review, the deploy environment and approvals, or what picks a story up."]]
          .filter(([name]) => fs.existsSync(path.join(config.paths.configDir, base, name)))
          .map(([name, controls, changeWhen]) => file(`${app.name}: ${name}`, path.join(base, name), controls, changeWhen, applicationSections)),
        file(`${app.name}: policy.yaml`, path.join(base, "policy.yaml"), "The application's own rules for its tickets: which parts a story, bug, or task must have, what to tell the author when one is missing, and the thresholds.", "To change what the agent requires before it starts a ticket, or how it tells the author to write one.", { tickets: "Ticket rules: minimum description, criteria and title, extra vague words and placeholders, and the required parts and advice for each of story, bug, and task.", testing: "QA's catalogue of test data scenarios: what exists, what is wanted, and how to use each.", security: "How secrets are handled and which environments are sensitive.", costs: "What using each tool costs here, when it differs from the default." }),
        file(`${app.name}: instructions.md`, path.join(base, "instructions.md"), "The rules and background the agent follows for this application.", "To change how the agent codes, tests, or behaves here."),
        file(`${app.name}: templates/`, path.join(base, "templates"), "The Jira templates for stories, bugs and tasks.", "To change what a well-written story looks like."),
        file(`${app.name}: design/`, path.join(base, "design"), "The design system the agent follows for any UI work: DESIGN.md (the rules), tokens (colors, type, spacing, themes) and the component guide.", "To change how new screens look and are built. Every run of this application reads it, so a change applies to the next story."),
        file(`${app.name}: references/`, path.join(base, "references"), "The reference library: files any story can pick as context when it starts (prototypes, specifications, analyses), with titles in references.yaml.", "To add or retire a reference. You can also add one from the story form with Keep in library."),
        file(`${app.name}: skills/`, path.join(base, "skills"), "Skills: coding conventions and best practices by language and framework.", "To teach the agent a convention."),
        ...(app.logs ? [file(`${app.name}: logs.yaml`, path.join(base, "logs.yaml"), "Where this application's logs are searched (Datadog or CloudWatch).", "To change an environment's query or the list of services.")] : []),
      ];
    }),
    { name: "backend/.env", path: path.join(config.paths.backendRoot, ".env"), exists: fs.existsSync(path.join(config.paths.backendRoot, ".env")), controls: "Secrets and tokens. This file is never shown here and never committed.", changeWhen: "To add or change a key or token. Restart `npm run agent:listen` afterwards." },
  ];
  return {
    runner: "npm run agent --",
    commands: referenceCommands(issueKeyExample(config)),
    runOptions: runOptionGroups,
    labels: Object.entries(config.intake.labelArgs).map(([label, flags]) => ({ label, flags })),
    configFiles,
    environment: environmentVariables.map((item) => ({ ...item, set: Boolean(env[item.name]?.trim()) })),
    costs: buildCosts(config, env),
    security: buildSecurity(config, env),
    notes: [
      "A change to a config file takes effect after you restart `npm run agent:listen`. A run that is already going keeps the settings it started with.",
      "A label on the Jira story adds flags to the application's defaults for that story only. A flag you pass on the command line replaces the same flag from a label.",
      "Approvals can only be added by a run, never taken away: a label or flag cannot skip an approval the application requires.",
    ],
  };
}
