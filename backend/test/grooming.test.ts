import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { checkStory, vagueCriteria } from "../src/pipeline/grooming/checklist.js";
import { assessReadiness, groomComment, groomMarkdown, groomPrompt, groomStory, parseGrooming, storyGuide } from "../src/pipeline/grooming/groom.js";
import { Intake, IntakeTracker } from "../src/pipeline/intake/intake.js";
import type { RunOutcome } from "../src/pipeline/intake/outcome.js";
import { normalizeIntake } from "../src/pipeline/intake/settings.js";
import { memoryStore } from "../src/pipeline/intake/store.js";
import type { CliOptions } from "../src/types.js";
import { fakeAgent, story, testConfig } from "./helpers.js";

const ready = story("ACME-1", {
  summary: "Show admin role on the profile page",
  description: "As an admin I want to see my role on the profile page so I know what I can do.\n\nAcceptance criteria\n- The profile page shows the role name under the user's name\n- A user with no role sees no role line",
});

test("the checklist judges the text of a story, not an opinion", () => {
  const passed = checkStory(ready);
  assert.deepEqual(passed.filter((check) => !check.passed), []);

  const empty = checkStory(story("ACME-2", { summary: "Fix it", description: "Make the export better." }));
  const failed = empty.filter((check) => !check.passed).map((check) => check.id);
  assert.deepEqual(failed, ["description", "criteria", "title"]);
  assert.match(empty.find((check) => check.id === "criteria")!.detail, /Found 0/);

  const vague = checkStory(story("ACME-3", { summary: "Export invoices to CSV", description: "Finance needs invoices as CSV every month so they can reconcile.\n\nAcceptance criteria\n- The export is fast\n- It handles errors appropriately\n- The file has 12 columns and loads in under 5 s" }));
  const testable = vague.find((check) => check.id === "testable")!;
  assert.equal(testable.passed, false);
  assert.match(testable.detail, /"The export is fast"/);
  assert.match(testable.detail, /appropriately/);
  assert.doesNotMatch(testable.detail, /12 columns/);
  assert.deepEqual(vagueCriteria(["Responds in under 200 ms, fast enough"]), [], "a number makes it testable");

  assert.equal(checkStory(story("ACME-4", { summary: "Export invoices to CSV", description: "Finance needs invoices as CSV. TBD which columns.\n\nAcceptance criteria\n- One row per invoice" })).find((check) => check.id === "placeholders")?.passed, false);
});

const analysis = (ambiguities: object[], extra: object = {}) => `Summary.\n\n\`\`\`json\n${JSON.stringify({ summary: "Mostly clear.", ambiguities, missing: [], edgeCases: ["User with two roles"], dependencies: ["Roles API"], suggestedCriteria: ["Role is hidden when the API fails"], gherkin: [{ criterion: "Role is shown", scenario: "Scenario: show\n  Given an admin\n  When the page opens\n  Then the role shows" }], estimate: { size: "S", reason: "One component" }, technical: ["web/src/Profile.tsx"], ...extra })}\n\`\`\``;

test("the agent's analysis is read strictly: unknown severities and empty questions are dropped", () => {
  const parsed = parseGrooming(analysis([{ severity: "blocker", about: "Roles", question: "Which roles exist?" }, { severity: "scary", question: "x" }, { severity: "major", question: "" }, { severity: "minor", question: "Sort order?" }]));
  assert.deepEqual(parsed?.ambiguities.map((item) => [item.severity, item.question]), [["blocker", "Which roles exist?"], ["minor", "Sort order?"]]);
  assert.equal(parsed?.estimate?.size, "S");
  assert.equal(parsed?.gherkin.length, 1);
  assert.equal(parseGrooming("no json here"), null);
});

test("readiness is computed here: a blocker or major ambiguity stops a story however well it scores, and minor ones do not", () => {
  const withBlocker = assessReadiness(ready, parseGrooming(analysis([{ severity: "blocker", about: "Roles", question: "Which roles exist?" }]))!, []);
  assert.equal(withBlocker.ready, false);
  assert.deepEqual(withBlocker.questions, ["Which roles exist?"]);
  assert.equal(withBlocker.score, 75);

  const minorOnly = assessReadiness(ready, parseGrooming(analysis([{ severity: "minor", about: "Order", question: "Sort order?" }]))!, []);
  assert.equal(minorOnly.ready, true);
  assert.equal(minorOnly.score, 98);

  const failedChecks = assessReadiness(story("ACME-2", { summary: "Fix the export bug", description: "Broken." }), undefined, []);
  assert.equal(failedChecks.ready, false);
  assert.match(failedChecks.questions.join("\n"), /acceptance criteria/i);

  assert.equal(assessReadiness(ready, parseGrooming(analysis([{ severity: "major", question: "Q?" }, { severity: "major", question: "Q2?" }]))!, [], { minScore: 90, minCriteria: 1, minDescriptionChars: 40 }).ready, false);
});

test("grooming asks the agent, falls back to the checklist when the agent cannot answer, and keeps similar stories", async () => {
  const app = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const prompts: string[] = [];
  const agent = fakeAgent({
    launch: async (_app, prompt, phase) => {
      prompts.push(`${phase}:${prompt}`);
      return { agentId: "a", runId: "r" };
    },
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: analysis([{ severity: "minor", about: "Order", question: "Sort order?" }]) }),
  });
  const similar = [{ key: "ACME-9", summary: "Show roles in the header", status: "Done" }];
  const report = await groomStory({ agent, app, findSimilar: async () => similar, log: () => {} }, ready);
  assert.equal(report.ready, true);
  assert.deepEqual(report.similar, similar);
  assert.match(prompts[0], /^grooming:/);
  assert.match(prompts[0], /ACME-9 \[Done\] Show roles in the header/);
  assert.match(groomMarkdown(report), /- \[x\] At least 1 acceptance criterion/);
  assert.match(groomMarkdown(report), /```gherkin/);

  const broken = fakeAgent({ launch: async () => { throw new Error("no credential"); } });
  const logs: string[] = [];
  const fallback = await groomStory({ agent: broken, app, log: (line) => logs.push(line) }, ready);
  assert.equal(fallback.ready, true, "the checklist alone passes this story");
  assert.match(fallback.analysisError ?? "", /no credential/);
  assert.match(logs.join("\n"), /Judging by the checklist alone/);
  assert.match(groomPrompt(app, ready, []), /Do not invent requirements\. Ask\./);
});

// ---- Intake ----

const settings = normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", claim_status: "AI In Progress", needs_info_status: "Needs Info", grooming: { enabled: true } });
const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;

function intakeWith(options: { description?: string; groomResult?: () => Promise<ReturnType<typeof assessReadiness>> }) {
  const comments: Array<[string, string]> = [];
  const moves: Array<[string, string]> = [];
  const started: CliOptions[] = [];
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { summary: ready.summary, description: options.description ?? ready.description }),
    getStatus: async () => "AI Implementation",
    findByStatus: async () => [{ key: "ACME-1", status: "AI Implementation" }],
    addComment: async (key, text) => void comments.push([key, text]),
    transitionTo: async (key, status) => void moves.push([key, status]),
  };
  const intake = new Intake({
    settings,
    applications: [acme],
    trackerFor: () => tracker,
    parseOptions: (args) => parseArgs(args),
    startRun: async (run) => {
      started.push(run);
      return { id: run.storyKey, outcome: new Promise<RunOutcome>(() => {}) };
    },
    store: memoryStore(),
    log: () => {},
    productName: "Engineering Agent",
    groom: options.groomResult,
  });
  return { intake, comments, moves, started };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("a story that is not ready goes back to the product owner with questions, and no agent run starts", async () => {
  const { intake, comments, moves, started } = intakeWith({
    groomResult: async () => assessReadiness(ready, parseGrooming(analysis([{ severity: "blocker", about: "Roles", question: "Which roles exist?" }]))!, [{ key: "ACME-9", summary: "Roles in header", status: "Done" }]),
  });
  await intake.poll();
  await tick();
  assert.equal(started.length, 0);
  assert.deepEqual(moves, [["ACME-1", "Needs Info"]]);
  assert.match(comments[0][1], /cannot start it yet \(75\/100\)/);
  assert.match(comments[0][1], /1\. Which roles exist\?/);
  assert.match(comments[0][1], /Possibly related: ACME-9 \(Done\)/);
});

test("a story that is ready starts, and the pick-up comment says so", async () => {
  const { intake, comments, started } = intakeWith({ groomResult: async () => assessReadiness(ready, parseGrooming(analysis([]))!, []) });
  await intake.poll();
  await tick();
  assert.equal(started.length, 1);
  assert.match(comments[0][1], /picked up this story\. Ready to build \(100\/100\)/);
});

test("a grooming fault never blocks a story that was asked for", async () => {
  const { intake, started } = intakeWith({ groomResult: async () => { throw new Error("agent down"); } });
  await intake.poll();
  await tick();
  assert.equal(started.length, 1);
});

test("the tracker comment lists the questions in order and is plain text", () => {
  const report = assessReadiness(story("ACME-2", { summary: "Fix the export bug", description: "Broken." }), parseGrooming(analysis([{ severity: "major", about: "Format", question: "Which format?" }]))!, []);
  const comment = groomComment(report, "Engineering Agent");
  assert.match(comment, /cannot start it yet/);
  assert.match(comment, /1\. The description is 7 characters/);
  assert.match(comment, /Which format\?/);
  assert.match(comment, /Suggested acceptance criteria:\n- Role is hidden when the API fails/);
  assert.doesNotMatch(comment, /```|\*\*/);
});

test("the similar-story search sends only plain words to Jira, whatever the summary says", async () => {
  const requests: Array<{ url: string; body: string }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    requests.push({ url, body: String(init.body) });
    return new Response(JSON.stringify({ issues: [{ key: "PROJ-3", fields: { summary: "Export invoices", status: { name: "Done" } } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const { createTracker } = await import("../src/connectors/trackers/index.js");
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c1" });
    const found = await tracker.findSimilar!(["PROJ"], 'Export "invoices" \\ to CSV) OR project = X', "PROJ-9");
    assert.deepEqual(found, [{ key: "PROJ-3", summary: "Export invoices", status: "Done" }]);
    const jql = JSON.parse(requests[0].body).jql as string;
    assert.equal(jql, 'project in (PROJ) AND key != PROJ-9 AND summary ~ "export invoices project" ORDER BY updated DESC');
    await assert.rejects(() => tracker.findSimilar!(["PROJ"], "Export", "PROJ-9) OR (a"), /not valid in a JQL/);
    assert.deepEqual(await tracker.findSimilar!(["PROJ"], "a b", "PROJ-9"), []);
  } finally {
    globalThis.fetch = original;
  }
});

const template = "# <summary>\n\n## User story\n\nAs a <role>...\n\n## Acceptance criteria\n\n- [ ] <outcome>\n\n## Out of scope\n";

test("a story that is not ready comes back with a rewrite in the application's format and a guide for the author", async () => {
  const app = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const prompts: string[] = [];
  const reply = analysis([{ severity: "blocker", about: "Roles", question: "Which roles exist?" }], { suggestedStory: { summary: "Show the admin role on the profile page", description: "## User story\nAs an admin I want to see my role.\n\n## Acceptance criteria\n- The profile shows the role name\n- TO CONFIRM: what do users with no role see?" } });
  const agent = fakeAgent({
    launch: async (_app, prompt) => { prompts.push(prompt); return { agentId: "a", runId: "r" }; },
    waitForRun: async () => ({ id: "r", status: "FINISHED", result: reply }),
  });
  const report = await groomStory({ agent, app, template, log: () => {} }, ready);
  assert.match(prompts[0], /<story_format>\n# <summary>/);
  assert.match(prompts[0], /Never fill a gap with a guess/);
  assert.equal(report.ready, false);
  const comment = groomComment(report, "Engineering Agent");
  assert.match(comment, /Suggested rewrite \(copy it over the description/);
  assert.match(comment, /TO CONFIRM: what do users with no role see\?/);
  assert.match(comment, /How to write a story the agent can build:\nUse these sections: User story, Acceptance criteria, Out of scope\./);
  assert.match(comment, /"loads in under 2 seconds", not "fast"/);
  assert.match(groomMarkdown(report), /## Suggested rewrite/);
  // A story that is ready is not lectured.
  const fine = await groomStory({ agent: fakeAgent({ launch: async () => ({ agentId: "a", runId: "r" }), waitForRun: async () => ({ id: "r", status: "FINISHED", result: analysis([]) }) }), app, template, log: () => {} }, ready);
  assert.doesNotMatch(groomComment(fine, "Engineering Agent"), /How to write a story/);
  // Without a template the prompt does not ask for a rewrite.
  assert.doesNotMatch(groomPrompt(app, ready, []), /story_format/);
});

test("a story an author moves to the grooming request status is checked and nothing is built", async () => {
  const settings = normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info", grooming: { enabled: true, request_status: "Grooming", ready_status: "Ready" } });
  const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const run = async (good: boolean) => {
    const moves: string[] = [];
    const comments: string[] = [];
    const started: CliOptions[] = [];
    const store = memoryStore();
    const tracker: IntakeTracker = {
      getStory: async (key) => story(key, { summary: "Show admin role on the profile page", description: good ? ready.description : "Broken." }),
      getStatus: async () => "Grooming",
      findByStatus: async (_projects, status) => (status === "Grooming" ? [{ key: "ACME-5", status }] : []),
      addComment: async (_key, text) => void comments.push(text),
      transitionTo: async (_key, status) => void moves.push(status),
    };
    const intake = new Intake({
      settings, applications: [acme], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args),
      startRun: async (options) => { started.push(options); return { id: options.storyKey, outcome: new Promise<RunOutcome>(() => {}) }; },
      store, log: () => {}, productName: "Engineering Agent",
      groom: async (_app, item) => assessReadiness(item, undefined, []),
    });
    await intake.poll();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await intake.poll();
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { moves, comments, started, state: store.get("ACME-5") };
  };
  const good = await run(true);
  assert.deepEqual(good.moves, ["Ready"]);
  assert.match(good.comments[0], /ready to build/);
  assert.equal(good.started.length, 0);
  assert.deepEqual([good.state?.state, good.state?.mode], ["groomed", "groom"]);
  assert.equal(good.comments.length, 1, "the second poll does not check it again");

  const bad = await run(false);
  assert.deepEqual(bad.moves, ["Needs Info"]);
  assert.match(bad.comments[0], /cannot start it yet/);
  assert.equal(bad.started.length, 0);
});

test("grooming results become Jira field values, only for the fields that were named", async () => {
  const { groomFieldValues, evidenceFieldValues, writeFields } = await import("../src/pipeline/grooming/fields.js");
  const report = assessReadiness(ready, parseGrooming(analysis([{ severity: "blocker", about: "Roles", question: "Which roles exist?" }], { businessValue: { level: "high", reason: "Admins need it." } }))!, []);
  assert.deepEqual(groomFieldValues(report, { readiness: "AI Readiness", score: "AI Story score", missing: "AI Missing pieces", size: "AI Size estimate", value: "AI Business value" }), {
    "AI Readiness": "Not ready", "AI Story score": 75, "AI Missing pieces": "1. Which roles exist?", "AI Size estimate": "S", "AI Business value": "High",
  });
  assert.deepEqual(groomFieldValues(report, { readiness: "AI Readiness" }), { "AI Readiness": "Not ready" });
  assert.equal(groomFieldValues(assessReadiness(ready, undefined, []), { missing: "M" }).M, "Nothing missing.");
  assert.match(groomComment(report, "EA"), /Business value \(the agent's reading\): high\. Admins need it\./);
  assert.deepEqual(evidenceFieldValues({ generatedAt: "", summary: { total: 4, verified: 3, failing: 0, partial: 1, unproven: 0 }, risk: { level: "medium", reasons: [] }, criteria: [] }, { evidence: "AI Evidence" }), { "AI Evidence": "3 of 4 criteria verified, risk medium" });

  const logs: string[] = [];
  await writeFields({ setFields: async () => ({ skipped: ["AI Size estimate"] }) }, "ACME-1", { "AI Size estimate": "S" }, (line) => logs.push(line));
  await writeFields({ setFields: async () => { throw new Error("Jira 400: bad option"); } }, "ACME-1", { x: 1 }, (line) => logs.push(line));
  await writeFields({}, "ACME-1", { x: 1 }, (line) => logs.push(line));
  assert.match(logs[0], /no field named "AI Size estimate"/);
  assert.match(logs[1], /Jira 400: bad option/);
  assert.equal(logs.length, 2);
});

test("Jira fields are filled the way each field type expects, and a field that does not exist is skipped", async () => {
  const requests: Array<{ url: string; method: string; body: string }> = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    requests.push({ url: String(url), method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (String(url).endsWith("/rest/api/3/field")) {
      return new Response(JSON.stringify([
        { id: "customfield_1", name: "AI Readiness", schema: { type: "option" } },
        { id: "customfield_2", name: "AI Story score", schema: { type: "number" } },
        { id: "customfield_3", name: "AI Missing pieces", schema: { type: "string", custom: "com.atlassian.jira.plugin.system.customfieldtypes:textarea" } },
        { id: "customfield_4", name: "AI Evidence", schema: { type: "string", custom: "com.atlassian.jira.plugin.system.customfieldtypes:textfield" } },
      ]), { status: 200 });
    }
    return new Response(null, { status: 204 });
  }) as typeof fetch;
  try {
    const { createTracker } = await import("../src/connectors/trackers/index.js");
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c1" });
    const result = await tracker.setFields!("PROJ-1", { "ai readiness": "Ready", "AI Story score": 88, "AI Missing pieces": "1. Q?", "AI Evidence": "3 of 4", "AI Nope": "x" });
    assert.deepEqual(result.skipped, ["AI Nope"]);
    const put = requests.find((item) => item.method === "PUT")!;
    const fields = JSON.parse(put.body).fields;
    assert.deepEqual(fields.customfield_1, { value: "Ready" });
    assert.equal(fields.customfield_2, 88);
    assert.equal(fields.customfield_3.type, "doc");
    assert.equal(fields.customfield_4, "3 of 4");
    assert.match(put.url, /\/issue\/PROJ-1$/);
  } finally {
    globalThis.fetch = original;
  }
});

test("an application can deploy every story by default, a story opts out with no-deploy, and approval is added by a label", async () => {
  const settings = normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", needs_info_status: "Needs Info" });
  const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const environment = (id: string) => ({ id, label: id, requireApproval: false, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] }, timeoutMinutes: 5, jobs: [] });
  const app = { ...acme, intake: { args: ["--review=standard", "--deploy=sandbox", "--deploy-order=before-merge"], requireTargetBranch: false }, delivery: { ...acme.delivery, deploy: { jenkins: undefined, environments: [environment("sandbox"), environment("uat")] } } };
  const run = async (labels: string[]) => {
    const started: CliOptions[] = [];
    const comments: string[] = [];
    const moves: string[] = [];
    const tracker: IntakeTracker = {
      getStory: async (key) => story(key, { description: "Do the thing.\nAcceptance: it works.", labels }),
      getStatus: async () => "AI Implementation",
      findByStatus: async () => [{ key: "ACME-1", status: "AI Implementation" }],
      addComment: async (_key, text) => void comments.push(text),
      transitionTo: async (_key, status) => void moves.push(status),
    };
    const intake = new Intake({ settings, applications: [app], trackerFor: () => tracker, parseOptions: (args) => parseArgs(args), startRun: async (options) => { started.push(options); return { id: options.storyKey, outcome: new Promise<RunOutcome>(() => {}) }; }, store: memoryStore(), log: () => {}, productName: "EA" });
    await intake.poll();
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { started, comments, moves };
  };
  const plain = await run([]);
  assert.equal(plain.started[0].delivery?.deployEnv, "sandbox", "deployed by default");
  assert.equal(plain.started[0].delivery?.deployApproval, undefined);
  assert.equal(plain.started[0].source, "intake");
  const approved = await run(["approve-deploy"]);
  assert.equal(approved.started[0].delivery?.deployApproval, true);
  assert.match(approved.comments[0], /deploy to sandbox after your approval/);
  const optedOut = await run(["no-deploy"]);
  assert.equal(optedOut.started[0].delivery?.deployEnv, undefined);
  const other = await run(["deploy-uat", "approve-deploy"]);
  assert.equal(other.started[0].delivery?.deployEnv, "uat");
  assert.equal(other.started[0].delivery?.deployApproval, true);
  const contradiction = await run(["no-deploy", "deploy-uat"]);
  assert.equal(contradiction.started.length, 0);
  assert.match(contradiction.comments[0], /both "no-deploy" and a deploy label/);
  assert.equal(contradiction.moves[0], "Needs Info");
});

test("labels add flags from the installation's own list, replace a default of the same flag, and cannot touch approvals or the base branch", async () => {
  const { argsWithLabels } = await import("../src/pipeline/intake/labels.js");
  const map = { "review-strict": ["--review=strict"], "no-integration": ["--skip=integration-testing"], "skip-subtasks": ["--skip-subtasks"], "no-unit": ["--skip=unit-tests"] };
  const result = argsWithLabels(["--review=standard", "--deploy=sandbox"], ["Review-Strict", "backend", "no-integration", "no-unit"], map);
  assert.deepEqual(result.args, ["--deploy=sandbox", "--review=strict", "--skip=integration-testing", "--skip=unit-tests"]);
  assert.deepEqual(result.applied, ["Review-Strict", "no-integration", "no-unit"]);
  assert.deepEqual(argsWithLabels(["--review=standard"], undefined, map), { args: ["--review=standard"], applied: [] });
  const settings = normalizeIntake({ label_args: { "Review-Strict": "--review=strict", Skip: ["--skip=integration-testing"] } });
  assert.deepEqual(settings.labelArgs, { "review-strict": ["--review=strict"], skip: ["--skip=integration-testing"] });
  assert.throws(() => normalizeIntake({ label_args: { x: ["review=strict"] } }), /Each entry is a flag/);
  assert.throws(() => normalizeIntake({ label_args: { x: ["--approve-all"] } }), /which a label may not do/);
  assert.throws(() => normalizeIntake({ label_args: { x: ["--deploy-approval"] } }), /which a label may not do/);
  assert.throws(() => normalizeIntake({ label_args: { x: ["--base=master"] } }), /which a label may not do/);

  // Through the intake: the story's labels change its run, and the pick-up comment says which.
  const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const started: CliOptions[] = [];
  const comments: string[] = [];
  const tracker: IntakeTracker = {
    getStory: async (key) => story(key, { description: "Do the thing.\nAcceptance: it works.", labels: ["review-strict", "skip-subtasks"] }),
    getStatus: async () => "AI Implementation",
    findByStatus: async () => [{ key: "ACME-1", status: "AI Implementation" }],
    addComment: async (_key, text) => void comments.push(text),
    transitionTo: async () => {},
  };
  const intake = new Intake({
    settings: normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", label_args: { "review-strict": ["--review=strict"], "skip-subtasks": ["--skip-subtasks"] } }),
    applications: [{ ...acme, intake: { args: ["--review=standard"], requireTargetBranch: false } }],
    trackerFor: () => tracker, parseOptions: (args) => parseArgs(args),
    startRun: async (options) => { started.push(options); return { id: options.storyKey, outcome: new Promise<RunOutcome>(() => {}) }; },
    store: memoryStore(), log: () => {}, productName: "EA",
  });
  await intake.poll();
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(started[0].delivery?.review, "strict");
  assert.equal(started[0].skipSubtasks, true);
  assert.match(comments[0], /Labels applied: review-strict, skip-subtasks\./);
});

test("a story can ask to skip the deploy approval, by label or by a Jira select field, but only where the environment allows it", async () => {
  const { applyDelivery, parseDelivery, deliveryArgs } = await import("../src/pipeline/delivery/options.js");
  const { resolveWorkflow } = await import("../src/platform/config/index.js");
  const { normalizeDelivery } = await import("../src/pipeline/delivery/settings.js");
  const workflow = resolveWorkflow(testConfig().workflowConfig, "full");
  const env = (extra: object) => ({ id: "uat", label: "UAT", requireApproval: true, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] }, timeoutMinutes: 5, jobs: [], ...extra });
  const gate = (args: string[], environment: object) => applyDelivery(workflow, parseDelivery(["--deploy=uat", ...args]), "full", env(environment) as never).gates.approve_before_deploy;
  assert.equal(gate([], { allowAutoApprove: true }), true, "the environment's gate stays unless the run asks");
  assert.equal(gate(["--deploy-auto-approve"], { allowAutoApprove: true }), false, "asked, and allowed");
  assert.equal(gate(["--deploy-auto-approve"], {}), true, "asked, but the environment does not allow it");
  assert.equal(gate(["--deploy-auto-approve", "--deploy-approval"], { allowAutoApprove: true }), true, "asking for approval wins");
  assert.deepEqual(deliveryArgs(parseDelivery(["--deploy=uat", "--deploy-auto-approve"])), ["--deploy=uat", "--deploy-auto-approve"], "a resumed run keeps it");
  assert.equal(normalizeDelivery({ deploy: { jenkins: { base_url: "https://j" }, environments: { uat: { job: "job/x", require_approval: true, allow_auto_approve: true } } } }, "acme", []).deploy.environments[0].allowAutoApprove, true);
  assert.equal(normalizeDelivery({ deploy: { jenkins: { base_url: "https://j" }, environments: { uat: { job: "job/x", require_approval: true } } } }, "acme", []).deploy.environments[0].allowAutoApprove, undefined);

  const settings = normalizeIntake({ enabled: true, poll_seconds: 0, trigger_status: "AI Implementation", deploy_approval_field: "Deploy approval" });
  const acme = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const environment = (id: string, extra: object = {}) => ({ id, label: id, requireApproval: true, policy: { requireReview: false, minPrApprovals: 0, allowedBaseBranches: [] }, timeoutMinutes: 5, jobs: [], ...extra });
  const run = async (labels: string[], field: string | undefined, envs: object[]) => {
    const started: CliOptions[] = [];
    const comments: string[] = [];
    const tracker: IntakeTracker = {
      getStory: async (key) => story(key, { description: "Do the thing.\nAcceptance: it works.", labels, fields: field ? { "deploy approval": field } : undefined }),
      getStatus: async () => "AI Implementation",
      findByStatus: async () => [{ key: "ACME-1", status: "AI Implementation" }],
      addComment: async (_key, text) => void comments.push(text),
      transitionTo: async () => {},
    };
    const intake = new Intake({
      settings, applications: [{ ...acme, intake: { args: ["--deploy=uat"], requireTargetBranch: false }, delivery: { ...acme.delivery, deploy: { jenkins: undefined, environments: envs as never } } }],
      trackerFor: () => tracker, parseOptions: (args) => parseArgs(args),
      startRun: async (options) => { started.push(options); return { id: options.storyKey, outcome: new Promise<RunOutcome>(() => {}) }; },
      store: memoryStore(), log: () => {}, productName: "EA",
    });
    await intake.poll();
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { delivery: started[0]?.delivery, comment: comments[0] ?? "" };
  };
  const allowed = [environment("uat", { allowAutoApprove: true })];
  const refused = [environment("uat")];
  assert.equal((await run(["auto-approve-deploy"], undefined, allowed)).delivery?.autoApproveDeploy, true);
  assert.match((await run(["auto-approve-deploy"], undefined, allowed)).comment, /without waiting for approval/);
  assert.equal((await run([], "Automatic", allowed)).delivery?.autoApproveDeploy, true, "the Jira select field works the same as the label");
  const ignored = await run(["auto-approve-deploy"], undefined, refused);
  assert.equal(ignored.delivery?.autoApproveDeploy, undefined);
  assert.match(ignored.comment, /request to skip the deploy approval was ignored: uat does not allow it/);
  const conflict = await run(["auto-approve-deploy", "approve-deploy"], undefined, allowed);
  assert.equal(conflict.delivery?.deployApproval, true);
  assert.equal(conflict.delivery?.autoApproveDeploy, undefined);
  assert.equal((await run(["auto-approve-deploy"], "Required", allowed)).delivery?.deployApproval, true, "Required in the field beats the label");
  assert.equal((await run([], undefined, allowed)).delivery?.autoApproveDeploy, undefined, "nothing asked: the gate stays");
});

test("the agent's analysis can be off, advisory, or blocking; only blocking lets its questions stop a story", async () => {
  const app = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const reply = analysis([{ severity: "blocker", about: "Roles", question: "Which roles exist?" }, { severity: "major", about: "Order", question: "Sort order?" }], { missing: [] });
  const policy = (mode: "off" | "advisory" | "blocking") => ({ minScore: 70, minCriteria: 1, minDescriptionChars: 40, analysis: mode });
  let launched = 0;
  const agent = fakeAgent({ launch: async () => { launched += 1; return { agentId: "a", runId: "r" }; }, waitForRun: async () => ({ id: "r", status: "FINISHED", result: reply }) });
  const run = (mode: "off" | "advisory" | "blocking") => groomStory({ agent, app, policy: policy(mode), log: () => {} }, ready);

  const blocking = await run("blocking");
  assert.equal(blocking.ready, false);
  assert.equal(launched, 1);
  assert.deepEqual(blocking.questions, ["Which roles exist?", "Sort order?"]);

  const advisory = await run("advisory");
  assert.equal(advisory.ready, true, "a blocker from the agent does not stop the story");
  assert.equal(advisory.score, 100, "and does not lower its score");
  assert.deepEqual(advisory.questions, []);
  assert.equal(launched, 2);
  const text = groomComment(advisory, "EA");
  assert.match(text, /ready to build \(100\/100\)/);
  assert.match(text, /Questions to consider \(they do not hold the story back\):\n- Which roles exist\?\n- Sort order\?/);

  launched = 0;
  const off = await run("off");
  assert.equal(off.ready, true);
  assert.equal(launched, 0, "no agent session at all");
  assert.equal(off.analysis, undefined);
  // The checklist still decides when the analysis is off.
  const empty = await groomStory({ agent, app, policy: policy("off"), log: () => {} }, story("ACME-2", { summary: "Fix the export bug", description: "Broken." }));
  assert.equal(empty.ready, false);
  assert.equal(launched, 0);
  assert.match(empty.questions.join("\n"), /acceptance criteri/i);
  assert.match(groomComment(empty, "EA"), /How to write a story the agent can build/);

  assert.equal(normalizeIntake({ grooming: { enabled: true } }).grooming.analysis, "blocking");
  assert.equal(normalizeIntake({ grooming: { analysis: "Off" } }).grooming.analysis, "off");
  assert.throws(() => normalizeIntake({ grooming: { analysis: "maybe" } }), /Use off, advisory, or blocking/);
});

test("a ticket is judged and written as a story, a bug, or a task, by its Jira issue type", async () => {
  const { kindOf, defaultIssueKinds } = await import("../src/pipeline/grooming/kinds.js");
  const kinds = { bug: ["Bug", "Production Issue"], task: ["Task", "QA Task"] };
  assert.deepEqual(["Story", "bug", "Production Issue", "qa task", "Reporting Story", "Epic", undefined, ""].map((name) => kindOf(name, kinds)), ["story", "bug", "bug", "task", "story", "story", "story", "story"]);
  assert.equal(kindOf("Defect", defaultIssueKinds), "bug");
  assert.equal(kindOf("Development Task"), "task");

  const bad = story("ACME-1", { summary: "Login fails for suppliers", description: "Suppliers cannot log in and it is broken. Please fix it soon so everyone can work again today." });
  const failed = (kind: "bug" | "task" | "story") => checkStory(bad, undefined, kind).filter((check) => !check.passed).map((check) => check.id);
  assert.deepEqual(failed("bug"), ["steps", "expected", "actual", "environment", "criteria"]);
  assert.deepEqual(failed("task"), ["criteria"]);
  assert.deepEqual(failed("story"), ["criteria"]);
  const required = checkStory(bad, undefined, "bug").filter((check) => !check.passed && check.required).map((check) => check.id);
  assert.deepEqual(required, ["steps", "expected", "actual", "criteria"], "where it happens is advice, not a stop");

  const goodBug = story("ACME-2", { summary: "Supplier login shows a blank page on Safari", description: "## Steps to reproduce\n1. Open the supplier login page in Safari 17\n2. Enter a valid email and password\n3. Click Sign In\n\n## Expected behavior\nThe supplier dashboard opens.\n\n## Actual behavior\nA blank white page, and the console shows TypeError: x is undefined.\n\n## Environment\nuat, build 26.8.4, supplier role, Safari 17\n\n## Acceptance criteria\n- After Sign In on Safari 17 the supplier dashboard opens\n- A test covers the sign-in on the login page" });
  assert.deepEqual(checkStory(goodBug, undefined, "bug").filter((check) => !check.passed), []);
  const bugCriteria = (await import("../src/pipeline/evidence/criteria.js")).extractCriteria(goodBug.description);
  assert.equal(bugCriteria.length, 2);

  const task = story("ACME-3", { summary: "Upgrade the logger wrapper in service", description: "Upgrade acme-logger-wrapper in service to the latest release so that all services log the request id.\n\n## Done when\n- [ ] service builds with the new version\n- [ ] the unit tests pass\n\n## Out of scope\nOther services" });
  assert.deepEqual(checkStory(task, undefined, "task").filter((check) => !check.passed), []);
  assert.deepEqual((await import("../src/pipeline/evidence/criteria.js")).extractCriteria(task.description), ["service builds with the new version", "the unit tests pass"]);
  assert.equal((await import("../src/pipeline/evidence/criteria.js")).extractCriteria("Definition of done: it ships").length, 1);
});

test("the guide and the agent's prompt follow the kind of ticket", () => {
  const app = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
  const template = "# <s>\n\n## Steps to reproduce\n\n## Expected behavior\n\n## Actual behavior\n\n## Acceptance criteria\n";
  const bug = storyGuide(template, "bug");
  assert.match(bug, /^How to write a bug the agent can fix:\nUse these sections: Steps to reproduce, Expected behavior, Actual behavior, Acceptance criteria\./);
  assert.match(bug, /Environment: where it happens/);
  assert.match(storyGuide(undefined, "task"), /^How to write a task the agent can do:[\s\S]*"Done when" is the most important part/);
  assert.match(storyGuide(undefined), /^How to write a story the agent can build:/);
  const prompt = groomPrompt(app, story("ACME-9", { summary: "x", description: "y" }), [], template, "bug");
  assert.match(prompt, /THE BUG ACME-9: x/);
  assert.match(prompt, /This is a BUG: also check that the steps to reproduce can be followed as written/);
  assert.match(groomPrompt(app, story("ACME-9", { summary: "x", description: "y" }), [], undefined, "task"), /This is a TASK/);
  assert.doesNotMatch(groomPrompt(app, story("ACME-9", { summary: "x", description: "y" }), []), /This is a (BUG|TASK)/);

  const report = assessReadiness(story("ACME-9", { summary: "Login fails for suppliers", description: "Suppliers cannot log in and it is broken. Please fix it soon so that work can go on." }), undefined, [], { minScore: 70, minCriteria: 1, minDescriptionChars: 40, analysis: "off" }, undefined, "bug");
  assert.equal(report.kind, "bug");
  assert.equal(report.ready, false);
  assert.match(report.questions.join("\n"), /No steps to reproduce/);
  assert.match(groomMarkdown(report), /^# Grooming: ACME-9 \(bug\) Login fails/);
});

test("a ticket's template is its own kind's, from the application's folder, with the story template as the fallback", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { storyTemplate } = await import("../src/pipeline/grooming/service.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "templates-"));
  fs.mkdirSync(path.join(root, "product"));
  fs.mkdirSync(path.join(root, "app", "templates"), { recursive: true });
  fs.writeFileSync(path.join(root, "product", "jira-story.md"), "PRODUCT STORY");
  fs.writeFileSync(path.join(root, "product", "jira-bug.md"), "PRODUCT BUG");
  fs.writeFileSync(path.join(root, "app", "templates", "jira-bug.md"), "APP BUG");
  const runtime = { config: { paths: { templatesDir: path.join(root, "product") } } } as never;
  const app = { dir: path.join(root, "app") } as never;
  try {
    assert.equal(storyTemplate(runtime, app, "bug"), "APP BUG", "the application's own template wins");
    assert.equal(storyTemplate(runtime, app, "story"), "PRODUCT STORY");
    assert.equal(storyTemplate(runtime, app), "PRODUCT STORY");
    assert.equal(storyTemplate(runtime, app, "task"), "PRODUCT STORY", "no task template anywhere: the story template");
    assert.equal(storyTemplate(runtime, { dir: undefined } as never, "bug"), "PRODUCT BUG");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the Jira issue type reaches the story, and the issue-type names come from agent.yaml", async () => {
  const original = globalThis.fetch;
  globalThis.fetch = (async (url: string) => {
    const body = String(url).includes("/comment") ? { comments: [] } : { key: "PROJ-7", fields: { summary: "Login fails", description: null, project: { key: "PROJ" }, issuetype: { name: "Production Issue" }, labels: [], subtasks: [], status: { name: "To Do" } } };
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  try {
    const { createTracker } = await import("../src/connectors/trackers/index.js");
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c1" });
    assert.equal((await tracker.getStory("PROJ-7")).issueType, "Production Issue");
  } finally {
    globalThis.fetch = original;
  }
  const settings = normalizeIntake({ grooming: { enabled: true, issue_types: { bug: ["Defect"], task: ["Chore"] } } });
  assert.deepEqual(settings.grooming.issueKinds, { bug: ["Defect"], task: ["Chore"] });
  assert.ok(normalizeIntake({}).grooming.issueKinds.bug.includes("Bug"), "the usual Jira names when agent.yaml says nothing");
});

test("a story search sends Jira only plain words or one key, whatever was typed, and leaves out epics and sub-tasks", async () => {
  const requests: string[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    requests.push(JSON.parse(String(init.body)).jql as string);
    return new Response(JSON.stringify({ issues: [{ key: "PROJ-3", fields: { summary: "Export invoices", status: { name: "In Progress" }, issuetype: { name: "Story" } } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const { createTracker } = await import("../src/connectors/trackers/index.js");
    const tracker = createTracker({ type: "jira", label: "Jira", baseUrl: "https://example.atlassian.net", keyPattern: "[A-Z]+-\\d+" }, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "t", JIRA_CLOUD_ID: "c1" });
    assert.deepEqual(await tracker.searchIssues!(["PROJ", "OTH"], "Export invoices"), [{ key: "PROJ-3", summary: "Export invoices", status: "In Progress", issueType: "Story" }]);
    assert.match(requests[0], /^project in \(PROJ, OTH\) AND issuetype in standardIssueTypes\(\) AND issuetype != Epic AND summary ~ "export invoices" ORDER BY updated DESC$/);
    await tracker.searchIssues!(["PROJ"], "proj-43312");
    assert.match(requests[1], /AND key = PROJ-43312 ORDER BY/);
    await tracker.searchIssues!(["PROJ", "OTH"], "43312");
    assert.match(requests[2], /AND key in \(PROJ-43312, OTH-43312\) ORDER BY/);
    await tracker.searchIssues!(["PROJ"], "");
    assert.doesNotMatch(requests[3], /summary ~|key =/, "an empty search lists the most recent");
    await tracker.searchIssues!(["PROJ"], 'x") OR project = SECRET OR summary ~ ("');
    // The typed quotes and brackets are gone; what is left is plain words inside the one quoted string.
    assert.equal(requests[4], 'project in (PROJ) AND issuetype in standardIssueTypes() AND issuetype != Epic AND summary ~ "or project secret summary" ORDER BY updated DESC');
    assert.deepEqual(await tracker.searchIssues!(["PROJ"], "!!"), [], "nothing searchable typed");
    assert.deepEqual(await tracker.searchIssues!([], "export"), []);
    await assert.rejects(() => tracker.searchIssues!(["PROJ) OR (a"], "export"), /not valid in a JQL/);
  } finally {
    globalThis.fetch = original;
  }
});
