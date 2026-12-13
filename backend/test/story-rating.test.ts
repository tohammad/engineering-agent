import assert from "node:assert/strict";
import test from "node:test";
import { ratingFromScore } from "../src/pipeline/grooming/field-plan.js";

const plan: any = { names: { rating: "Story Ratings" }, sizes: {}, ratings: [{ min: 90, value: "Excellent" }, { min: 70, value: "Good" }, { min: 50, value: "Average" }, { min: 0, value: "Poor" }], components: [], fixVersions: [], verticals: {} };
const story = (fields: Record<string, string> = {}): any => ({ key: "S-1", summary: "s", description: "", projectKey: "S", comments: [], fields });

test("a groomed story gets its rating from the readiness score, only when the rating field is empty", () => {
  assert.equal(ratingFromScore(plan, story(), 75)?.value, "Good");
  assert.equal(ratingFromScore(plan, story(), 100)?.value, "Excellent");
  assert.equal(ratingFromScore(plan, story(), 40)?.value, "Poor");
  assert.equal(ratingFromScore(plan, story(), 75)?.name, "Story Ratings");
  assert.equal(ratingFromScore(plan, story({ "story ratings": "Excellent" }), 40), undefined, "a person's value is never replaced");
  assert.equal(ratingFromScore(undefined, story(), 75), undefined, "no field plan, nothing to fill");
  assert.equal(ratingFromScore({ ...plan, names: {} }, story(), 75), undefined, "no rating field named");
});
