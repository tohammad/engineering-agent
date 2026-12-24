import { Criterion, criteriaPrompt } from "../evidence/criteria.js";
import { Application, Story, TestAutomation, TestCase, TestCaseKind, TestPlan } from "../../types.js";

const kinds: TestCaseKind[] = ["positive", "negative", "edge", "permission"];
const levels: TestAutomation[] = ["unit", "integration", "e2e", "manual"];

export interface TestDesignPromptInput {
  app: Pick<Application, "name" | "id" | "instructions" | "repositories">;
  stories: Array<Pick<Story, "key" | "summary" | "description">>;
  criteria: Criterion[];
  branch: string;
  /** The impact analysis file, relative to the workspace, when the planner wrote one. */
  impactAnalysis?: string;
  /** Suites the orchestrator runs, so cases are designed for tests that can actually run. */
  suites: Array<{ name: string; repository?: string; command: string }>;
  /** Set when test data lives in prefixed collections of the shared database. */
  testData?: { prefix: string; seed: string[] };
  /** The application's catalogue of test data scenarios, as the designer prompt describes it. Empty without one. */
  scenarios?: string;
}

export const defaultMaxCasesPerCriterion = 3;

export function testDesignPrompt(input: TestDesignPromptInput, maxCasesPerCriterion = defaultMaxCasesPerCriterion) {
  const { app, stories } = input;
  const repos = app.repositories.map((repo) => `- ${repo.name} (${repo.stack}): ${repo.role}`).join("\n");
  const suites = input.suites.length ? input.suites.map((suite) => `- ${suite.name}${suite.repository ? ` (${suite.repository})` : ""}: ${suite.command}`).join("\n") : "(none are configured; read each repository's own test setup)";
  return `You are a senior QA engineer designing the tests for ${app.name} before the code is written. You do not change anything.

THE STORIES:
${stories.map((story) => `${story.key}: ${story.summary}\n${story.description || "(no description)"}`).join("\n\n")}

ACCEPTANCE CRITERIA (use these ids):
${criteriaPrompt(input.criteria) || "(the story lists none: derive the cases from the description and say so in the summary)"}
${input.impactAnalysis ? `\nThe impact analysis is in ${input.impactAnalysis}. Read it first.\n` : ""}
REPOSITORIES (read-only):
${repos}

SUITES THE ORCHESTRATOR RUNS ON THIS BRANCH (${input.branch}):
${suites}
${input.testData ? `\nTEST DATA LIVES IN COLLECTIONS PREFIXED ${input.testData.prefix} of the shared database. Design each case's data as a seed set for those collections${input.testData.seed.length ? ` (loaded by: ${input.testData.seed.join("; ")})` : ""}, and name the seed set it needs.\n` : ""}${app.instructions?.trim() ? `\nRULES OF THIS APPLICATION:\n${app.instructions.trim()}\n` : ""}${input.scenarios ? `\n${input.scenarios}\n` : ""}
SCOPE (every case, at every level, is about this story's change and nothing else):
- A case checks something this change adds, removes, or alters. Do not design cases for behaviour the change leaves alone, for the whole test suite, or for how the team works. A criterion that only asks that a whole suite passes, or that something is reviewed, is not a test case: write none for it and say so in the summary.
- At most ${maxCasesPerCriterion} cases per criterion: one positive, one negative, edge, or permission case, and a third only if it covers a different risk. Do not repeat a check at a second level.
- Each case names the file or behaviour it exercises. The list of existing tests that could break holds only tests that cover the files this change touches.
- The browser (e2e) cases are few: only what a unit test cannot show.

WHAT TO DO:
1. Read how the repositories test: the unit, integration, and end-to-end setups, and the factories, fixtures, and scenarios they already have for test data.
2. For every acceptance criterion write at least one positive case and at least one negative, edge, or permission case. Cover empty data, an error from a dependency, and a user without the right role where they apply.
3. Give each case the lowest level that proves it: unit, then integration, then e2e. Use manual only when it cannot be automated, and say why.
4. Test data: say what each case needs. Name the existing factories, fixtures, or scenarios to reuse (real names you found) and list anything new that must be created. Data is synthetic: never real customer data, real emails, or secrets.
5. List the existing tests (real paths) that this change could break, and why.
Cases are short and exact: one thing each, with the steps and what is expected after each step.

REPLY with a two-sentence summary, then one fenced json block and nothing after it:
\`\`\`json
{
  "summary": "",
  "cases": [
    { "criterion": "KEY#1", "title": "short, says what is checked", "kind": "positive|negative|edge|permission", "priority": "high|medium|low",
      "automation": "unit|integration|e2e|manual", "manualReason": "", "scenario": "id from the catalogue, or new:<name>, or empty",
      "preconditions": [""], "steps": [{ "action": "", "expected": "" }],
      "data": { "summary": "", "reuses": [""], "creates": [""] } }
  ],
  "regression": [{ "path": "test/...", "reason": "" }]
}
\`\`\``;
}

const priorityRank: Record<string, number> = { high: 0, medium: 1, low: 2 };

/**
 * Keeps a plan to the size of the story: no repeated title, and at most `max` cases per criterion. A positive case and
 * a negative, edge, or permission case are kept first, then the rest by priority.
 */
export function limitCases(raw: Array<Record<string, any>>, criteria: Criterion[], max: number): Array<Record<string, any>> {
  const key = (item: Record<string, any>) => (criteria.find((criterion) => criterion.id.toLowerCase() === String(item?.criterion ?? "").trim().toLowerCase())?.id ?? String(item?.criterion ?? ""));
  const seen = new Set<string>();
  const unique = raw.filter((item) => {
    const id = `${key(item)}|${String(item?.title ?? "").trim().toLowerCase()}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const kept = new Set<Record<string, any>>();
  for (const id of new Set(unique.map(key))) {
    const own = unique.filter((item) => key(item) === id);
    const picked: Array<Record<string, any>> = [];
    const positive = own.find((item) => String(item.kind).toLowerCase() === "positive");
    const other = own.find((item) => String(item.kind).toLowerCase() !== "positive");
    for (const item of [positive, other]) if (item && picked.length < max) picked.push(item);
    const rest = own.filter((item) => !picked.includes(item)).sort((a, b) => (priorityRank[String(a.priority).toLowerCase()] ?? 1) - (priorityRank[String(b.priority).toLowerCase()] ?? 1));
    for (const item of rest) if (picked.length < max) picked.push(item);
    picked.forEach((item) => kept.add(item));
  }
  return unique.filter((item) => kept.has(item));
}

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);

/**
 * The agent's plan, checked. A case for a criterion that does not exist is dropped. Ids are assigned here, in order,
 * so a test's title can carry one that the agent cannot change later.
 */
export function parseTestPlan(reply: string, criteria: Criterion[], storyKeys: string[], maxPerCriterion = defaultMaxCasesPerCriterion): TestPlan | null {
  const blocks = [...reply.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((match) => match[1]);
  const candidates = blocks.length ? blocks.reverse() : [reply.slice(reply.indexOf("{"), reply.lastIndexOf("}") + 1)];
  for (const candidate of candidates) {
    try {
      const body = JSON.parse(candidate) as Record<string, unknown>;
      if (!body || !Array.isArray(body.cases)) continue;
      const counters = new Map<string, number>();
      const cases: TestCase[] = [];
      for (const raw of limitCases(body.cases as Array<Record<string, any>>, criteria, maxPerCriterion)) {
        const criterion = criteria.find((item) => item.id.toLowerCase() === text(raw?.criterion).toLowerCase() || (criteria.length === 1 && text(raw?.criterion) === "1"));
        const kind = text(raw?.kind).toLowerCase() as TestCaseKind;
        // The orchestrator assigns the case id. An id the agent wrote at the start of the title would disagree with it.
        const title = text(raw?.title).replace(/^[A-Z][A-Z0-9]*-\d+-TC\d+\b[\s:.\-–]*/, "");
        const steps = (Array.isArray(raw?.steps) ? raw.steps : []).map((step: any) => ({ action: text(step?.action), expected: text(step?.expected) })).filter((step: { action: string }) => step.action);
        if (!criterion || !kinds.includes(kind) || !title || steps.length === 0) continue;
        const automation = levels.includes(text(raw.automation).toLowerCase() as TestAutomation) ? (text(raw.automation).toLowerCase() as TestAutomation) : "integration";
        const n = (counters.get(criterion.story) ?? 0) + 1;
        counters.set(criterion.story, n);
        cases.push({
          id: `${criterion.story}-TC${n}`,
          criterion: criterion.id,
          title,
          kind,
          priority: ["high", "medium", "low"].includes(text(raw.priority).toLowerCase()) ? (text(raw.priority).toLowerCase() as "high") : "medium",
          automation,
          ...(automation === "manual" && text(raw.manualReason) ? { manualReason: text(raw.manualReason) } : {}),
          preconditions: list(raw.preconditions),
          steps,
          ...(text(raw.scenario) ? { scenario: text(raw.scenario).slice(0, 80) } : {}),
          data: { summary: text(raw.data?.summary), reuses: list(raw.data?.reuses), creates: list(raw.data?.creates) },
        });
      }
      const plan: TestPlan = {
        storyKeys,
        summary: text(body.summary),
        cases,
        regression: (Array.isArray(body.regression) ? (body.regression as Array<Record<string, unknown>>) : []).map((item) => ({ path: text(item?.path), reason: text(item?.reason) })).filter((item) => item.path),
        gaps: [],
        generatedAt: new Date().toISOString(),
      };
      plan.gaps = coverageGaps(plan, criteria);
      return plan;
    } catch {
      continue;
    }
  }
  return null;
}

/** What the plan lacks, decided here: every criterion needs a positive case and a negative, edge, or permission case. */
export function coverageGaps(plan: Pick<TestPlan, "cases">, criteria: Criterion[]): string[] {
  const gaps: string[] = [];
  for (const criterion of criteria) {
    const own = plan.cases.filter((item) => item.criterion === criterion.id);
    if (own.length === 0) gaps.push(`${criterion.id} has no test case.`);
    else {
      if (!own.some((item) => item.kind === "positive")) gaps.push(`${criterion.id} has no positive case.`);
      if (!own.some((item) => item.kind !== "positive")) gaps.push(`${criterion.id} has no negative, edge, or permission case.`);
    }
  }
  return gaps;
}

/** Asks for what is missing, naming it. */
export function gapPrompt(gaps: string[]) {
  return `The test plan is missing:\n${gaps.map((gap) => `- ${gap}`).join("\n")}\nReply again with the complete plan in the same json format, with these added. Keep every case you already gave.`;
}

/**
 * The comment a story gets when its test cases are designed: every case, so the people reading the story see the same list the console
 * shows and the same ids the automated tests carry. Shortened past 60 cases.
 */
export function testPlanComment(product: string, plan: TestPlan): string {
  const automated = plan.cases.filter((item) => item.automation !== "manual").length;
  const shown = plan.cases.slice(0, 60);
  const lines = [`${product} designed ${plan.cases.length} test cases for ${plan.storyKeys.join(", ")} (${automated} to automate, ${plan.cases.length - automated} manual).`];
  for (const item of shown) lines.push(`  ${item.id} [${item.kind}, ${item.automation}${item.priority === "high" ? ", high" : ""}] ${item.title} (${item.criterion})`);
  if (plan.cases.length > shown.length) lines.push(`  …and ${plan.cases.length - shown.length} more.`);
  if (plan.gaps.length) lines.push(`Not covered: ${plan.gaps.join(" ")}`);
  lines.push("An automated test carries its case id in its title, so the same cases can be run again from the console (Run tests, then pick this story).");
  return lines.join("\n");
}

export function testPlanMarkdown(plan: TestPlan): string {
  const lines = [`# Test plan: ${plan.storyKeys.join(", ")}`, "", plan.summary, ""];
  const automated = plan.cases.filter((item) => item.automation !== "manual").length;
  lines.push(`${plan.cases.length} cases, ${automated} to automate, ${plan.cases.length - automated} manual.`, "");
  if (plan.gaps.length) lines.push("## Not covered", "", ...plan.gaps.map((gap) => `- ${gap}`), "");
  lines.push("| Case | Criterion | Kind | Level | Title |", "|---|---|---|---|---|", ...plan.cases.map((item) => `| ${item.id} | ${item.criterion} | ${item.kind} | ${item.automation} | ${item.title.replace(/\|/g, "\\|")} |`), "");
  for (const item of plan.cases) {
    lines.push(`### ${item.id}: ${item.title}`, "", `Criterion ${item.criterion} · ${item.kind} · ${item.priority} priority · ${item.automation}${item.manualReason ? ` (${item.manualReason})` : ""}`, "");
    if (item.preconditions.length) lines.push("Preconditions:", ...item.preconditions.map((entry) => `- ${entry}`), "");
    lines.push("| Step | Expected |", "|---|---|", ...item.steps.map((step) => `| ${step.action.replace(/\|/g, "\\|")} | ${step.expected.replace(/\|/g, "\\|")} |`), "");
    if (item.data.summary || item.data.reuses.length || item.data.creates.length) {
      lines.push(`Data: ${item.data.summary}`, ...(item.data.reuses.length ? [`Reuses: ${item.data.reuses.join(", ")}`] : []), ...(item.data.creates.length ? [`Creates: ${item.data.creates.join(", ")}`] : []), "");
    }
  }
  if (plan.regression.length) lines.push("## Existing tests this change could break", "", ...plan.regression.map((item) => `- ${item.path}: ${item.reason}`), "");
  return lines.join("\n");
}

/** The cases given to the agent that writes the tests, with the rule that ties a test to its case. */
export function casesForCoder(plan: TestPlan): string {
  const automated = plan.cases.filter((item) => item.automation !== "manual");
  if (automated.length === 0) return "";
  return `TEST CASES TO AUTOMATE (designed for this story):
${automated
  .map((item) => `- ${item.id} [${item.automation}, ${item.kind}] ${item.title}${item.scenario ? `\n    scenario: ${item.scenario}` : ""}\n    steps: ${item.steps.map((step) => `${step.action} => ${step.expected}`).join("; ")}\n    data: ${item.data.summary || "none"}${item.data.reuses.length ? ` (reuse ${item.data.reuses.join(", ")})` : ""}${item.data.creates.length ? ` (create ${item.data.creates.join(", ")})` : ""}`)
  .join("\n")}
Write tests only for these cases, which are about this story's change: do not add, change, or run tests for code the change does not touch. Write one automated test per case, at the level shown, in the repository's own test setup. Put the case id at the start of the test's title, exactly, for example it("${automated[0].id} ${automated[0].title.slice(0, 40)}"), because the orchestrator finds each case by that id in the test results. Reuse the factories, fixtures, and scenarios named above before creating data. Test data is synthetic: no real customer data, emails, or secrets, and a test removes or isolates what it creates.${
    plan.regression.length ? `\nExisting tests this change could break (run them): ${plan.regression.map((item) => item.path).join(", ")}.` : ""
  }`;
}

/** Asks for the automated tests that the suites did not show. */
export function missingCasesPrompt(plan: TestPlan, ids: string[], branch: string) {
  const cases = plan.cases.filter((item) => ids.includes(item.id));
  return `The suites passed, but the orchestrator found no test whose title carries these case ids, so these cases are not shown to pass:
${cases.map((item) => `- ${item.id} [${item.automation}] ${item.title}\n    ${item.steps.map((step) => `${step.action} => ${step.expected}`).join("; ")}`).join("\n")}
Write an automated test for each, at the level shown, in the repository's own test setup, with the case id at the start of its test title. Reuse existing factories and fixtures. If a case cannot be automated, say why in your reply. Run the tests, commit on ${branch}, and do not push yet.`;
}
