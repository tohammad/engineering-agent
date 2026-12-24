import assert from "node:assert/strict";
import test from "node:test";
import { checkStory } from "../src/pipeline/grooming/checklist.js";
import { guideOf, normalizeTicketRules, titleFollows, titleRuleFor } from "../src/platform/policy/tickets.js";

const rules = normalizeTicketRules({
  story: {
    title: { pattern: "^(customers?|sellers?|admins?|partner api clients?)\\b", required: true, hint: "Start the title with the person it is for.", examples: ["Customer sees the Order Summary first"] },
    guide: ["Acceptance criteria are the most important part."],
  },
});

const body = "## User story\n\nAs a customer, I want the tab first, so that I see the summary.\n\n## Acceptance criteria\n\n- The tab is first when AI is enabled for the customer.\n";

test("a title that does not start with the person it is for stops a story, and says how to write it", () => {
  const bad = checkStory({ summary: "Order Summary tab on seller profile page", description: body }, { minCriteria: 1, minDescriptionChars: 40, rules }, "story").find((check) => check.id === "title-form")!;
  assert.equal(bad.passed, false);
  assert.equal(bad.required, true);
  assert.match(bad.detail, /Start the title with the person it is for[\s\S]*Customer sees the Order Summary first/);
  const good = checkStory({ summary: "Customer sees the Order Summary first on the seller profile", description: body }, { minCriteria: 1, minDescriptionChars: 40, rules }, "story").find((check) => check.id === "title-form")!;
  assert.equal(good.passed, true);
});

test("a ticket number in front of the title is ignored when judging it, and a title rule is not applied to other kinds", () => {
  const rule = titleRuleFor(rules, "story")!;
  assert.equal(titleFollows("PROJ-43315 Customer sees the tab", rule), true);
  assert.equal(titleFollows("Customers can see the tab", rule), true);
  assert.equal(titleFollows("Add a tab", rule), false);
  assert.equal(checkStory({ summary: "Fix it", description: body }, { minCriteria: 1, minDescriptionChars: 40, rules }, "task").some((check) => check.id === "title-form"), false);
  assert.equal(checkStory({ summary: "Anything goes", description: body }, { minCriteria: 1, minDescriptionChars: 40 }, "story").some((check) => check.id === "title-form"), false, "no rule, no check");
});

test("the author's guide starts with the title rule and its examples, then the application's own advice", () => {
  const guide = guideOf(rules, "story")!;
  assert.match(guide[0], /^Title: Start the title with the person it is for\. For example: "Customer sees the Order Summary first"\.$/);
  assert.equal(guide[1], "Acceptance criteria are the most important part.");
  assert.equal(guideOf(rules, "bug"), undefined);
});

test("a title rule needs a pattern that is a real regular expression", () => {
  assert.throws(() => normalizeTicketRules({ story: { title: { hint: "x" } } }), /needs pattern/);
  assert.throws(() => normalizeTicketRules({ story: { title: { pattern: "(" } } }), /not a valid regular expression/);
});

test("a TO CONFIRM line left by a rewrite keeps the story from being built until it is answered", () => {
  const rules2 = normalizeTicketRules({});
  const open = checkStory({ summary: "Customer sees the tab", description: `${body}\n- TO CONFIRM: what a seller sees.` }, { minCriteria: 1, minDescriptionChars: 40, rules: rules2 }, "story").find((check) => check.id === "placeholders")!;
  assert.equal(open.passed, false);
  assert.equal(open.required, true);
  assert.match(open.detail, /TO CONFIRM:/);
  assert.equal(checkStory({ summary: "Customer sees the tab", description: body }, { minCriteria: 1, minDescriptionChars: 40, rules: rules2 }, "story").find((check) => check.id === "placeholders")!.passed, true);
});
