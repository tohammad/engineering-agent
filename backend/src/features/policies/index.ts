import type { AgentConfig } from "../../platform/config/index.js";
import type { Application } from "../../types.js";

/** One piece of a section, in a form the console draws and a document can print. */
export type PolicyBlock =
  | { type: "facts"; rows: Array<[string, string]> }
  | { type: "table"; title?: string; columns: string[]; rows: string[][] }
  | { type: "list"; title?: string; items: string[] }
  | { type: "text"; text: string };

export interface PolicySection {
  id: string;
  title: string;
  /** What this part of the policy is for, in a line. */
  about: string;
  /** Where it is set, so a person knows which file to change. */
  source: string;
  blocks: PolicyBlock[];
}

export interface PolicyDocument {
  application: { id: string; name: string };
  generatedAt: string;
  sections: PolicySection[];
}

const yes = (value: unknown) => (value ? "Yes" : "No");
const list = (items: unknown): string => (Array.isArray(items) && items.length ? items.map(String).join(", ") : "none");
const some = (value: unknown, fallback = "not set") => (value === undefined || value === null || value === "" ? fallback : String(value));
// A display name is shown; an account id (a long hex or base64-like token) is not.
const person = (value: string) => (/^[0-9a-f]{16,}$/i.test(value) || /^[A-Za-z0-9:_-]{24,}$/.test(value) ? "" : value);
const people = (items: string[]) => {
  const names = items.map(person).filter(Boolean);
  return names.length ? names.join(", ") : items.length ? `${items.length} account${items.length === 1 ? "" : "s"}` : "anyone who can comment";
};

const secretsMeaning: Record<string, string> = {
  confirm: "A story, bug or document that looks like it holds a secret is held until a person confirms.",
  block: "Anything that looks like it holds a secret is refused.",
  mask: "A secret is replaced by a stand-in and the work goes on.",
  off: "Secrets are not looked for.",
};

/**
 * What the installation and one application say about how work is done, in plain words: the ticket formats, epics, security and masking, the data
 * guide, tracker fields, reviews, delivery, testing, the UI audit and the labels that change a run. Read from the loaded configuration, so it is
 * what the agent actually follows. Nothing secret is in it: a credential is only ever an environment variable name in the config and is not shown,
 * and a person is shown by display name, never by account id.
 */
export function buildPolicies(app: Application, config: AgentConfig, now = new Date()): PolicyDocument {
  const policy = app.policy;
  const intake = config.intake;
  const sections: PolicySection[] = [];
  const add = (section: PolicySection) => sections.push(section);

  add({
    id: "overview", title: "The application", about: "What the agent works on and how it names things.", source: "applications/<app>/application.yaml",
    blocks: [
      { type: "facts", rows: [
        ["Name", app.name], ["Tracker projects", list(app.projects)], ["Source control", `${app.scm.provider}${app.scm.namespace ? ` (${app.scm.namespace})` : ""}`],
        ["Default branch", app.default_branch], ["Execution", app.execution === "cloud" ? "A cloud agent" : "On this machine"],
        ["Branch name", app.conventions.branch], ["Commit message", app.conventions.commitMessage],
        ["Work in", app.isolation.mode === "worktree" ? `A worktree of its own for each run (${app.isolation.root})` : "The main checkout"],
      ] },
      { type: "table", title: "Repositories", columns: ["Repository", "Stack", "Starts from and merges into", "Role"], rows: app.repositories.map((repo) => [repo.name, repo.stack || "—", repo.baseBranch || `${app.default_branch} (default)`, repo.role || "—"]) },
    ],
  });

  const kinds = (policy?.tickets.kinds ?? {}) as Record<string, { title?: { pattern: string; required: boolean; hint: string; examples: string[] }; sections?: Array<{ label: string; required: boolean; hint: string }>; guide?: string[] }>;
  add({
    id: "tickets", title: "Jira stories, bugs and tasks", about: "What a ticket must contain before the agent starts it, and how it is judged ready.", source: "policy.yaml → tickets, agent.yaml → intake.grooming",
    blocks: [
      { type: "facts", rows: [
        ["Shortest description", `${some(policy?.tickets.minDescriptionChars, "the engine's default")} characters`], ["Fewest acceptance criteria", some(policy?.tickets.minCriteria, "the engine's default")],
        ["Shortest title", `${some(policy?.tickets.titleMinWords, "the engine's default")} words`],
        ["Readiness check", intake.grooming.enabled ? `On. A story needs ${intake.grooming.minScore} out of 100; the agent's questions are ${intake.grooming.analysis === "blocking" ? "able to stop it" : intake.grooming.analysis === "advisory" ? "advice only" : "not used"}.` : "Off"],
        ["Bug and task types", `Bugs: ${list(intake.grooming.issueKinds.bug)}. Tasks: ${list(intake.grooming.issueKinds.task)}. Anything else is a story.`],
        ["Needs info status", some(intake.needsInfoStatus)],
      ] },
      ...Object.entries(kinds).flatMap(([kind, rules]): PolicyBlock[] => [
        { type: "table", title: `A ${kind}: what it must have`, columns: ["Part", "Required", "What to tell the author"], rows: (rules.sections ?? []).map((item) => [item.label, yes(item.required), item.hint]) },
        ...(rules.title ? [{ type: "text" as const, text: `Title of a ${kind}: ${rules.title.hint} ${rules.title.required ? "(required)" : "(advice only)"}` }] : []),
        ...(rules.guide?.length ? [{ type: "list" as const, title: `Advice to the author of a ${kind}`, items: rules.guide }] : []),
      ]),
      ...(policy?.tickets.extraVagueWords?.length ? [{ type: "list" as const, title: "Words that make a criterion untestable", items: policy.tickets.extraVagueWords }] : []),
    ],
  });

  if (policy?.epics) {
    add({
      id: "epics", title: "Epics and stories made from a document", about: "How a requirement document becomes stories.", source: "policy.yaml → epics, agent.yaml → intake.stories",
      blocks: [{ type: "facts", rows: [
        ["Labels put on everything created", list(policy.epics.labels)], ["Most stories from one document", String(policy.epics.maxStories)], ["Target branch named on a story", some(policy.epics.targetBranch, "none: each repository's own base branch")],
        ["Started from Jira", intake.stories.enabled ? `By the label ${intake.stories.label}${intake.stories.commentTrigger ? ` or a comment starting "${intake.stories.phrase}"` : ""}` : "Off"], ["Stories are created", intake.stories.publish ? "Straight away" : "Only after a person reviews the plan"],
      ] }],
    });
  }

  const security = policy?.security;
  const privacy = config.privacy;
  add({
    id: "security", title: "Security and masking", about: "How secrets and personal data are kept from the AI.", source: "policy.yaml → security, agent.yaml → privacy",
    blocks: [
      { type: "facts", rows: [
        ["Secrets in a story or document", `${security?.secrets ?? "confirm"}: ${secretsMeaning[security?.secrets ?? "confirm"] ?? ""}`],
        ["Extra secret patterns", security?.extraPatterns.length ? security.extraPatterns.map((item) => item.name).join(", ") : "none beyond the built-in ones"],
        ["Environments that deserve a warning", list(security?.sensitiveEnvironments)],
        ["Personal data sent to the AI", privacy.settings.mode === "mask" ? "Masked: replaced by stand-ins before it leaves this machine, and the work goes on." : "Blocked: anything with personal data is stopped."],
        ["Kinds looked for", list(privacy.settings.categories)], ["Made-up test addresses left as they are", list(privacy.settings.allowEmailDomains)],
        ["Pictures and scans (cannot be read)", privacy.binaryAttachments === "skip" ? "Left out of what the AI sees" : "Handed over as they are, and said so"],
        ["Reported on the story", yes(privacy.reportInTracker)],
      ] },
      { type: "text", text: "Masking is applied once, around every AI engine, so nothing reaches an agent without passing it. Only counts are kept, never the values. It matches shapes and field names, so a name inside a sentence may not be caught." },
    ],
  });

  if (policy?.data) {
    const data = policy.data;
    add({
      id: "data", title: "Data guide", about: "What the data guide may read from the application's database.", source: "policy.yaml → data",
      blocks: [
        { type: "facts", rows: [["Database", data.database], ["Data dictionary", some(data.glossary, "none")], ["Rows may be returned", yes(data.allowRows)], ["Largest result", `${data.maxRows} rows`], ["Longest query", `${data.maxTimeMs / 1000} seconds`], ["Queries per question", String(data.maxQueries)], ["Asked from Jira", intake.data.enabled ? `Comment starting "${intake.data.phrase}", by ${people(intake.data.askers)}` : "Off"]] },
        { type: "table", title: "Collections it may ask about", columns: ["Collection", "Fields it may use", "Never shown (masked)", "Grouped by"], rows: data.collections.map((item) => [item.name, item.fields === "*" ? "any except masked" : String(item.fields.length), list(item.masked), list(item.categorical)]) },
      ],
    });
  }

  if (policy?.fields) {
    const fields = policy.fields;
    add({
      id: "fields", title: "Tracker fields the agent fills", about: "Which Jira fields the agent fills, and the team's scale for each.", source: "policy.yaml → fields",
      blocks: [
        { type: "text", text: `Only an empty field is ever filled${intake.fillFields ? "" : " (and filling is switched off in agent.yaml)"}. Every choice is listed in a comment on the story with its reason.` },
        { type: "table", title: "Fields", columns: ["What", "Jira field"], rows: Object.entries(fields.names).map(([key, name]) => [key, String(name)]) },
        { type: "table", title: "Sizes", columns: ["Size", "Story points", "Estimate", "About"], rows: Object.entries(fields.sizes).map(([size, rule]) => [size, some(rule.points, "—"), some(rule.estimate, "—"), some(rule.about, "")]) },
        { type: "table", title: "Rating of how well a story followed the format", columns: ["At least", "Rating"], rows: fields.ratings.map((item) => [`${item.min}%`, item.value]) },
      ],
    });
  }

  const reviews = policy?.reviews;
  add({
    id: "reviews", title: "Reviews", about: "How code and pull requests are judged.", source: "policy.yaml → reviews, application.yaml → delivery.review",
    blocks: [
      { type: "facts", rows: [["Default level of a run's review", `${app.delivery.review.defaultLevel} (up to ${app.delivery.review.maxRounds} fix rounds)`], ["Second opinion on a run", app.delivery.review.secondOpinionAccount ?? "none"], ["Default profile of a pull request report", reviews?.default ?? "standard"], ["Second opinion on a report", reviews?.secondOpinion ?? "off"]] },
      ...(reviews?.profiles.length ? [{ type: "table" as const, title: "Review profiles", columns: ["Profile", "Meant for", "Score it should reach"], rows: reviews.profiles.map((item) => [item.label, item.context, String(item.bar)]) }] : []),
      ...(reviews?.rules.length ? [{ type: "table" as const, title: "Which profile a change gets", columns: ["When every changed file matches", "Profile"], rows: reviews.rules.map((rule) => [list(rule.paths), rule.profile]) }] : []),
    ],
  });

  add({
    id: "delivery", title: "Delivery: merge and deploy", about: "When a change may be merged and deployed, and where.", source: "application.yaml and delivery.yaml → delivery",
    blocks: [
      { type: "facts", rows: [["Merge strategy", `${app.delivery.merge.strategy}${app.delivery.merge.closeSourceBranch ? ", close the branch" : ""}`], ["Wait for build checks", `${app.delivery.merge.waitForChecksMinutes} minutes`], ["Deploy tool", app.delivery.deploy.jenkins ? "Jenkins" : "none"],
        ["A story is not deployed", `With the label ${intake.noDeployLabel}`], ["A story waits for approval", `With the label ${intake.approveDeployLabel}`], ["Deploy label", `${intake.deployLabelPrefix}<environment>`]] },
      { type: "table", title: "Environments", columns: ["Environment", "Needs a person's approval", "Review must pass", "Pull request approvals", "Allowed base branches", "Tests after a deploy", "Auto-approve by label"], rows: app.delivery.deploy.environments.map((env) => [env.label || env.id, yes(env.requireApproval), yes(env.policy.requireReview), String(env.policy.minPrApprovals), list(env.policy.allowedBaseBranches), env.tests?.suites.length ? `${list(env.tests.suites)} (${env.tests.onFailure})` : "none", yes(env.allowAutoApprove)]) },
      ...(app.delivery.adhoc ? [{ type: "facts" as const, rows: [["Ad hoc changes may be pushed to", list(app.delivery.adhoc.pushBranches)], ["Then deployed to", some(app.delivery.adhoc.deployEnvironment, "nowhere")], ["Who approves them", intake.adhoc.enabled ? people(intake.adhoc.approvers) : "Jira requests are off"]] as Array<[string, string]> }] : []),
    ],
  });

  const suites = app.integration.suites;
  add({
    id: "testing", title: "Testing", about: "Which tests run, when, and how test data is handled.", source: "testing.yaml, policy.yaml → testing",
    blocks: [
      { type: "facts", rows: [["Agent writes tests for the criteria", yes(app.integration.writeTests)], ["Fix attempts after a failure", String(app.integration.maxFixAttempts)], ["A failure that remains", app.integration.onFailure === "stop" ? "Stops the run" : "Is recorded and the run goes on"], ["Test data cleanup", policy?.testing.data?.cleanup ?? "not set"], ["Scenarios known to the agent", String(policy?.testing.scenarios.length ?? 0)]] },
      { type: "table", title: "Suites", columns: ["Suite", "Type", "Tier", "Runs when a changed file matches", "Limit"], rows: suites.map((suite) => [suite.name, suite.type, some(suite.tier, "regression"), list(suite.when), `${suite.timeoutMinutes} min`]) },
      ...(app.integration.services.length ? [{ type: "list" as const, title: "Services started for the suites", items: app.integration.services.map((service) => service.name) }] : []),
    ],
  });

  if (policy?.uiAudit) {
    const audit = policy.uiAudit;
    add({
      id: "uiaudit", title: "UI design audit", about: "What an audit of the interface against the design system may change.", source: "policy.yaml → ui_audit",
      blocks: [
        { type: "facts", rows: [["Repository and folder", `${audit.repository}/${audit.uiRoot}`], ["May start from", list(audit.baseBranches)], ["Its own branch", `${audit.branchPrefix}<task key>-<id>`], ["Most files in one audit", String(audit.maxFiles)], ["Guardrails can be turned off", yes(audit.allowRelax)], ["Fix and test rounds", String(audit.fixRounds)], ["Browser suites run on the change", list(audit.e2eSuites)], ["Started from Jira", intake.uiAudit.enabled ? `By the label ${intake.uiAudit.label}; approved by ${people(intake.uiAudit.approvers)}` : "Off"]] },
        { type: "list", title: "Always checked on the diff", items: ["No library change: package files and imports of packages stay as they are.", "No functional change: nothing is shown, hidden, positioned or clickable differently.", "No breaking change: no class, id, variable, mixin or export is removed.", "Only the audit's own branch is pushed, after a person approves."] },
        { type: "table", title: "Parts of the interface offered", columns: ["Part", "Paths"], rows: audit.scopes.map((scope) => [scope.name, list(scope.paths)]) },
        { type: "list", title: "Never changed", items: audit.deny.length ? audit.deny : ["Only packages, lockfiles, tests and configuration (always)"] },
        { type: "table", title: "Checks and tests", columns: ["Name", "Command folder", "Limit"], rows: [...audit.checks, ...audit.tests].map((check) => [check.label, check.cwd, `${check.timeoutMinutes} min`]) },
      ],
    });
  }

  const labels = Object.entries(intake.labelArgs);
  add({
    id: "labels", title: "Jira labels and statuses", about: "What moves a story, and the labels that change how it runs.", source: "agent.yaml → intake",
    blocks: [
      { type: "facts", rows: [["A story starts when moved to", some(intake.triggerStatus)], ["Checked for readiness in", some(intake.groomingStatus, "—")], ["Waiting for a person", some(intake.waitingStatus)], ["Finished", some(intake.doneStatus)], ["Failed", some(intake.failedStatus)], ["Most stories at once from Jira", String(intake.maxParallel)], ["Agent sessions at once", `${config.work.maxConcurrent}; the rest wait their turn`], ["Target branch", `The Jira field "${intake.targetBranchField}"${intake.targetBranchFromDescription ? ' or a "Target branch:" line in the description' : ""}`], ["Refine story", intake.refine.enabled ? `By the label ${intake.refine.label}` : "Off"], ["Roadmap", intake.roadmap.enabled ? `On epics with the label ${intake.roadmap.label}, and new epics in ${list(intake.roadmap.statuses)} or with work started` : "Off"]] },
      ...(labels.length ? [{ type: "table" as const, title: "Labels that change a run", columns: ["Label", "What it adds"], rows: labels.map(([label, args]) => [label, args.join(" ")]) }] : []),
    ],
  });

  const costs = Object.entries(policy?.costs ?? {});
  if (costs.length) {
    add({ id: "costs", title: "Cost notes", about: "What using a tool costs here, shown as a warning where it matters.", source: "policy.yaml → costs", blocks: [{ type: "table", columns: ["Tool", "Level", "Warn", "Note"], rows: costs.map(([tool, item]) => [tool, some(item.level, "—"), yes(item.warn), some(item.summary, "")]) }] });
  }

  return { application: { id: app.id, name: app.name }, generatedAt: now.toISOString(), sections };
}

/** The same policies as a document, for saving or printing. */
export function policiesMarkdown(doc: PolicyDocument): string {
  const cell = (text: string) => text.replace(/\|/g, "/").replace(/\n/g, " ");
  const lines = [`# ${doc.application.name}: policies`, "", `Generated ${doc.generatedAt.slice(0, 16).replace("T", " ")} UTC from the engineering agent's configuration. Change a policy in the file named under each heading.`, ""];
  for (const section of doc.sections) {
    lines.push(`## ${section.title}`, "", `${section.about} _Set in ${section.source}._`, "");
    for (const block of section.blocks) {
      if (block.type === "facts") lines.push("| | |", "|---|---|", ...block.rows.map(([name, value]) => `| **${cell(name)}** | ${cell(value)} |`), "");
      else if (block.type === "table") lines.push(...(block.title ? [`**${block.title}**`, ""] : []), `| ${block.columns.map(cell).join(" | ")} |`, `|${block.columns.map(() => "---").join("|")}|`, ...(block.rows.length ? block.rows.map((row) => `| ${row.map(cell).join(" | ")} |`) : [`| ${block.columns.map((_, index) => (index === 0 ? "none" : "")).join(" | ")} |`]), "");
      else if (block.type === "list") lines.push(...(block.title ? [`**${block.title}**`, ""] : []), ...block.items.map((item) => `- ${item}`), "");
      else lines.push(block.text, "");
    }
  }
  return lines.join("\n");
}
