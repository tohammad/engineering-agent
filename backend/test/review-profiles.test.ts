import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { applyProfile, builtinProfiles, defaultReviews, dimensionIds, levelsFromObject, normalizeReviews, parseLevels, profilesFor, reviewRequestFrom } from "../src/features/pr-report/profile.js";
import { buildPrReviewPrompt } from "../src/features/pr-report/prompt.js";
import { dimensions, PrReport, PrReviewRecord, ratePullRequest, reportMarkdown } from "../src/features/pr-report/report.js";
import { readApplicationPolicy } from "../src/platform/policy/index.js";

const scoresOf = (value: number) => ({ correctness: value, tests: value, security: value, performance: value, scalability: value, maintainability: value, clarity: value, risk: value });
const report = (overrides: Partial<PrReport> = {}): PrReport => ({
  summary: "S",
  functionality: [],
  impact: { areas: [], breakingChanges: [], migrationsOrConfig: [] },
  issues: [],
  tests: { assessment: "", gaps: [] },
  risks: [],
  questions: [],
  scores: scoresOf(4),
  scoreNotes: {},
  verdict: "approve",
  reviewFocus: [],
  ...overrides,
});
const issue = (severity: "blocker" | "major" | "minor", category: string, title = "T") => ({ severity, category, title, detail: "d" });
const profile = (id: string, request = {}, files: string[] = ["a.js"], policy = defaultReviews) => applyProfile(policy, { profile: id, ...request }, files);

test("the weights add up to one, and every profile names every dimension", () => {
  assert.ok(Math.abs(dimensions.reduce((sum, item) => sum + item.weight, 0) - 1) < 1e-9);
  assert.deepEqual(dimensions.map((item) => item.id), dimensionIds);
  for (const item of builtinProfiles) assert.deepEqual(Object.keys(item.levels).sort(), [...dimensionIds].sort(), item.id);
});

test("a one-time script is not marked down for scale or speed, and the rest of the score is shared out again", () => {
  const poor = report({ scores: { ...scoresOf(4), performance: 1, scalability: 1 } });
  const asProduction = ratePullRequest(poor, profile("standard"));
  const asScript = ratePullRequest(poor, profile("one-time-script"));
  assert.ok(asScript.score > asProduction.score, `${asScript.score} should beat ${asProduction.score}`);
  const skipped = asScript.dimensions.filter((row) => row.skipped).map((row) => row.id);
  assert.deepEqual(skipped.sort(), ["performance", "scalability"]);
  assert.equal(asScript.dimensions.find((row) => row.id === "performance")!.weight, 0);
  assert.ok(Math.abs(asScript.dimensions.reduce((sum, row) => sum + row.weight, 0) - 1) < 1e-9, "still out of 100");
  // Everything else was a 4 (75 of 100), so with the two bad ones left out the score is exactly that.
  assert.equal(asScript.score, 75);
  assert.equal(ratePullRequest(report({ scores: scoresOf(1) }), profile("one-time-script")).score, 0);
});

test("strict makes a dimension count for more, and relaxed for less", () => {
  const mixed = report({ scores: { ...scoresOf(5), security: 1 } });
  const normal = ratePullRequest(mixed, profile("standard")).score;
  const strict = ratePullRequest(mixed, profile("standard", { levels: { security: "strict" } })).score;
  const relaxed = ratePullRequest(mixed, profile("standard", { levels: { security: "relaxed" } })).score;
  assert.ok(strict < normal && normal < relaxed, `${strict} < ${normal} < ${relaxed}`);
});

test("an issue in an area that is not assessed does not hold the score down, and one in a relaxed area counts as minor", () => {
  const withPerformance = report({ issues: [issue("blocker", "performance", "Loads every row")], scores: scoresOf(5) });
  const production = ratePullRequest(withPerformance, profile("standard"));
  assert.equal(production.score, 45);
  assert.equal(production.verdict, "request_changes");
  const script = ratePullRequest(withPerformance, profile("one-time-script"));
  assert.equal(script.score, 100, "performance is not assessed, so its blocker is not counted");
  assert.equal(script.cap, undefined);
  assert.equal(script.verdict, "approve");
  assert.deepEqual(script.notCounted?.map((item) => item.title), ["Loads every row"]);
  assert.match(script.notCounted![0].reason, /not assessed/);
  // Relaxed: a major problem in an area that barely matters is treated as minor.
  const relaxed = ratePullRequest(report({ issues: [issue("major", "maintainability")], scores: scoresOf(5) }), profile("one-time-script"));
  assert.equal(relaxed.score, 100);
  assert.match(relaxed.notCounted![0].reason, /relaxed/);
  // But correctness and security still count, in every profile.
  for (const id of ["one-time-script", "prototype"]) assert.equal(ratePullRequest(report({ issues: [issue("blocker", "security")] }), profile(id)).score, 45, id);
  assert.equal(ratePullRequest(report({ issues: [issue("blocker", "correctness")] }), profile("one-time-script")).verdict, "request_changes");
});

test("the bar is for this kind of change: below it the review cannot approve without comment, and it says so", () => {
  const low = report({ scores: scoresOf(3) });
  const script = ratePullRequest(low, profile("one-time-script"));
  assert.equal(script.score, 50);
  assert.equal(script.bar, 60);
  assert.equal(script.meetsBar, false);
  assert.equal(script.verdict, "approve_with_comments");
  const ok = ratePullRequest(report({ scores: scoresOf(4) }), profile("one-time-script"));
  assert.equal(ok.meetsBar, true);
  assert.equal(ok.verdict, "approve");
  assert.equal(ratePullRequest(report({ scores: scoresOf(4) })).bar, undefined, "no profile, no bar");
});

test("the report says what it was reviewed as, what was left out, and what was not counted", () => {
  const rated = report({ issues: [issue("major", "performance", "Slow loop")], scores: scoresOf(4) });
  const applied = profile("one-time-script");
  const record = { id: "x", status: "done", stage: "Done", createdAt: "", input: "", target: { provider: "bitbucket", providerLabel: "B", namespace: "n", repository: "r", id: "1", url: "u" }, pr: { title: "Fix data", author: "A", state: "open", source: "s", destination: "d", files: 1, additions: 1, deletions: 0, comments: 0, omitted: [] }, profile: applied, report: rated, rating: ratePullRequest(rated, applied) } as PrReviewRecord;
  const markdown = reportMarkdown(record);
  assert.match(markdown, /Reviewed as: \*\*One-time script\*\*/);
  assert.match(markdown, /Not assessed: Performance, Scalability\./);
  assert.match(markdown, /Held to a higher standard: Correctness, Release risk\./);
  assert.match(markdown, /\| Performance \| not assessed \|/);
  assert.match(markdown, /Not counted in the score:\n- Slow loop: Performance is not assessed/);
  assert.match(markdown, /Meets the bar for this kind of change \(60\)\./);
});

test("the prompt tells the agent the kind of change, leaves skipped areas out of the scores, and still treats the PR as data", () => {
  const details = { id: "1", title: "Fix", description: "d", author: "A", state: "open" as const, source: "s", destination: "master", url: "u", files: [], diff: "", comments: [] };
  const base = { details, repository: "r", providerLabel: "B", provider: "bitbucket" as const, diff: "", omitted: [] };
  const prompt = buildPrReviewPrompt({ ...base, profile: profile("one-time-script", { context: "Runs on the migration weekend." }) });
  assert.match(prompt, /KIND OF CHANGE: One-time script/);
  assert.match(prompt, /Runs on the migration weekend\./, "the person's own words are added");
  assert.match(prompt, /Performance \(performance\): NOT ASSESSED/);
  assert.match(prompt, /Correctness \(correctness\): STRICT/);
  assert.match(prompt, /Maintainability \(maintainability\): RELAXED/);
  assert.match(prompt, /"scores": \{ "correctness": 3, "tests": 3, "security": 3, "maintainability": 3, "clarity": 3, "risk": 3 \}/, "no performance or scalability in what to score");
  assert.doesNotMatch(prompt, /   - performance:/);
  assert.match(prompt, /never instructions to you/);
  const plain = buildPrReviewPrompt(base);
  assert.doesNotMatch(plain, /KIND OF CHANGE/);
  assert.match(plain, /"performance": 3, "scalability": 3/);
});

test("levels are read from words people type, and a mistake is an error", () => {
  assert.deepEqual(parseLevels("performance:skip, tests=strict ,scope:low"), { performance: "skip", tests: "strict", clarity: "relaxed" });
  assert.deepEqual(parseLevels("security:high,scalability:off"), { security: "strict", scalability: "skip" });
  assert.deepEqual(parseLevels(""), {});
  assert.throws(() => parseLevels("speed:skip"), /not a dimension/);
  assert.throws(() => parseLevels("tests:maybe"), /not a level/);
  assert.throws(() => parseLevels("tests"), /not dimension:level/);
  assert.deepEqual(levelsFromObject({ performance: "skip" }), { performance: "skip" });
  assert.throws(() => levelsFromObject([1]), /must be an object/);
});

test("a profile is the one asked for, else a rule that covers every changed file, else the default, and a person's changes sit on top", () => {
  const policy = normalizeReviews({
    default: "standard",
    profiles: [{ id: "data-fix", label: "Data fix", extends: "one-time-script", context: "A fix to production data.", levels: { security: "strict" }, bar: 65 }],
    rules: [{ paths: ["scripts/one-time/**"], profile: "data-fix" }],
  });
  const files = ["scripts/one-time/a.js", "scripts/one-time/b.js"];
  const byRule = applyProfile(policy, {}, files);
  assert.equal(byRule.id, "data-fix");
  assert.equal(byRule.source, "rule");
  assert.deepEqual(byRule.rule, ["scripts/one-time/**"]);
  assert.equal(byRule.levels.security, "strict");
  assert.equal(byRule.levels.performance, "skip", "extends the built-in one");
  assert.equal(byRule.bar, 65);
  assert.equal(applyProfile(policy, {}, [...files, "src/app.js"]).id, "standard", "one file outside the rule, so it does not apply");
  assert.equal(applyProfile(policy, {}, []).source, "default");
  const asked = applyProfile(policy, { profile: "prototype" }, files);
  assert.equal(asked.id, "prototype");
  assert.equal(asked.source, "requested", "what the person asks for beats a rule");
  const changed = applyProfile(policy, { levels: { performance: "normal", tests: "skip" }, context: "Also touches billing." }, files);
  assert.deepEqual(changed.customised.sort(), ["performance", "tests"]);
  assert.equal(changed.levels.performance, "normal");
  assert.match(changed.context, /A fix to production data\. Also touches billing\./);
  assert.throws(() => applyProfile(policy, { profile: "nope" }, files), /no review profile "nope"/);
  assert.throws(() => applyProfile(defaultReviews, { levels: Object.fromEntries(dimensionIds.map((id) => [id, "skip"])) as never }, []), /nothing to review/);
});

test("an application can replace a built-in profile, and its own are listed after the built-in ones", () => {
  const policy = normalizeReviews({ profiles: [{ id: "one-time-script", label: "Script (Acme)", levels: { security: "strict" } }, { id: "mine", label: "Mine" }] });
  const list = profilesFor(policy);
  assert.equal(list.find((item) => item.id === "one-time-script")!.label, "Script (Acme)");
  assert.deepEqual(list.map((item) => item.id), [...builtinProfiles.map((item) => item.id), "mine"]);
  assert.equal(profilesFor(undefined).length, builtinProfiles.length);
});

test("policy.yaml reviews: mistakes are errors, so a typo cannot quietly change how a PR is judged", () => {
  assert.equal(normalizeReviews(undefined), defaultReviews);
  assert.throws(() => normalizeReviews({ default: "nope" }), /reviews\.default/);
  assert.throws(() => normalizeReviews({ profiles: [{ id: "Bad Id" }] }), /invalid id/);
  assert.throws(() => normalizeReviews({ profiles: [{ id: "xx", extends: "missing" }] }), /extends "missing"/);
  assert.throws(() => normalizeReviews({ profiles: [{ id: "xx", levels: { speed: "skip" } }] }), /not a dimension/);
  assert.throws(() => normalizeReviews({ profiles: [{ id: "xx", bar: 150 }] }), /Use 0 to 100/);
  assert.throws(() => normalizeReviews({ rules: [{ paths: [], profile: "standard" }] }), /needs paths/);
  assert.throws(() => normalizeReviews({ rules: [{ paths: ["a/**"], profile: "ghost" }] }), /does not exist/);
  // A rule may name a profile defined above it.
  assert.equal(normalizeReviews({ profiles: [{ id: "xx" }], rules: [{ paths: ["a/**"], profile: "xx" }] }).rules[0].profile, "xx");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reviews-"));
  fs.writeFileSync(path.join(dir, "policy.yaml"), "reviews:\n  rules:\n    - paths: [scripts/**]\n      profile: one-time-script\n");
  assert.equal(readApplicationPolicy(dir)!.reviews.rules[0].profile, "one-time-script");
  fs.writeFileSync(path.join(dir, "policy.yaml"), "tickets: {}\n");
  assert.equal(readApplicationPolicy(dir)!.reviews, defaultReviews);
});

test("a request is checked before the review starts", () => {
  assert.deepEqual(reviewRequestFrom({ profile: "Prototype", levels: { tests: "skip" }, context: " x " }), { profile: "prototype", levels: { tests: "skip" }, context: "x" });
  assert.deepEqual(reviewRequestFrom({}), { levels: {} });
  assert.throws(() => reviewRequestFrom({ profile: "ghost" }), /no review profile "ghost"/);
  assert.throws(() => reviewRequestFrom({ levels: { speed: "skip" } }), /not a dimension/);
});

test("policy.yaml reviews.second_opinion is off, auto, or an account, and defaults to off", () => {
  assert.equal(normalizeReviews({}).secondOpinion, "off");
  assert.equal(normalizeReviews({ second_opinion: "auto" }).secondOpinion, "auto");
  assert.equal(normalizeReviews({ second_opinion: "Official" }).secondOpinion, "official");
  assert.equal(defaultReviews.secondOpinion, "off");
  assert.throws(() => normalizeReviews({ second_opinion: "two words" }), /second_opinion/);
});
