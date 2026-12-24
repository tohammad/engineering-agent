import assert from "node:assert/strict";
import test from "node:test";
import { writingStyle } from "../src/platform/writing/style.js";
import { groomPrompt } from "../src/pipeline/grooming/groom.js";
import { refinePrompt } from "../src/pipeline/grooming/refine.js";
import { epicPrompt } from "../src/features/epics/plan.js";
import { fixPrompt } from "../src/pipeline/delivery/review.js";

const app = { name: "App", id: "app", instructions: "", repositories: [] } as never;
const story = { key: "A-1", summary: "Show the score", description: "As a customer I want to see the score.", comments: [] } as never;

test("the style is for an analyst or a developer, and always says to keep formats as they are", () => {
  assert.match(writingStyle("analyst"), /business analyst/);
  assert.match(writingStyle("analyst"), /Acceptance criteria|acceptance criteria/);
  assert.match(writingStyle("developer"), /developer/);
  assert.match(writingStyle("developer"), /review/);
  for (const audience of ["analyst", "developer", "everyone"] as const) assert.match(writingStyle(audience), /Keep every format/);
});

test("every prompt that makes the agent write for people carries the style of its audience", () => {
  assert.match(refinePrompt(app, story, "template"), /business analyst of the team/);
  assert.match(groomPrompt(app, story, []), /business analyst of the team/);
  assert.match(epicPrompt({ applicationName: "App", productName: "P", documentName: "d.md", documentPath: "/tmp/d.md", template: "t", maxStories: 5 } as never), /business analyst of the team/);
  assert.match(fixPrompt("standard" as never, "b", []), /developer on the team/);
});

test("the analyst style asks for the business reason and a story a business person can read", () => {
  const style = writingStyle("analyst");
  assert.match(style, /business reason/);
  assert.match(style, /TO CONFIRM/);
  assert.match(style, /ticket numbers/);
  assert.match(style, /split/);
  assert.match(refinePrompt(app, story, "template"), /readable by a business person/);
  assert.match(refinePrompt(app, story, "template"), /Why it matters/);
  assert.doesNotMatch(writingStyle("developer"), /business reason/);
});
