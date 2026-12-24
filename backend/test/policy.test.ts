import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkStory } from "../src/pipeline/grooming/checklist.js";
import { storyGuide } from "../src/pipeline/grooming/groom.js";
import { readApplicationPolicy } from "../src/platform/policy/index.js";
import { defaultTicketRules, normalizeTicketRules } from "../src/platform/policy/tickets.js";

const policy = { minCriteria: 1, minDescriptionChars: 40 };
const bug = { summary: "Totals are wrong on the invoice page", description: "Steps to reproduce\n1. Open an invoice\n2. Look at the total\nExpected: 110. Actual: 100. Environment: sandbox.\nAcceptance criteria\n- The total is 110" };

test("with no policy file the engine checks the default bug format, as before", () => {
  const checks = checkStory({ summary: "A bug with no detail here", description: "It is broken and nothing else is said about it at all, not even a list." }, policy, "bug");
  assert.deepEqual(checks.filter((check) => !check.passed).map((check) => check.id).sort(), ["actual", "criteria", "environment", "expected", "steps"]);
  assert.equal(checks.find((check) => check.id === "environment")!.required, false);
});

test("an application's own sections replace the engine's, with its own words and hints", () => {
  const rules = normalizeTicketRules({
    bug: { sections: [{ id: "customer", label: "Customer impact", match: ["customer impact"], required: true, hint: 'Say "Customer impact".' }] },
  });
  const checks = checkStory(bug, { ...policy, rules }, "bug");
  const customer = checks.find((check) => check.id === "customer")!;
  assert.equal(customer.passed, false);
  assert.equal(customer.required, true);
  assert.equal(customer.detail, 'Say "Customer impact".');
  assert.ok(!checks.some((check) => check.id === "steps"), "the engine's own bug sections are replaced, not added to");
  const ok = checkStory({ ...bug, description: `${bug.description}\nCustomer impact: all customers` }, { ...policy, rules }, "bug");
  assert.equal(ok.find((check) => check.id === "customer")!.passed, true);
});

test("an advisory section is said but does not stop the ticket", () => {
  const rules = normalizeTicketRules({ story: { sections: [{ id: "context", label: "Context", match: ["context"], required: false, hint: "Add context." }] } });
  const checks = checkStory({ summary: "Show the new tab first", description: "Acceptance criteria\n- The Overview tab is the first tab on the profile page of every seller" }, { ...policy, rules }, "story");
  const context = checks.find((check) => check.id === "context")!;
  assert.equal(context.passed, false);
  assert.equal(context.required, false);
});

test("thresholds, extra vague words and extra placeholders come from the policy", () => {
  const rules = normalizeTicketRules({ min_criteria: 2, title_min_words: 5, extra_vague_words: ["world-class"], extra_placeholders: ["\\bFIXME\\b"] });
  const checks = checkStory({ summary: "Short title here", description: "A description that is long enough to pass the length check on its own.\nAcceptance criteria\n- Support is world-class\nFIXME decide the copy" }, { ...policy, rules }, "story");
  const failed = checks.filter((check) => !check.passed).map((check) => check.id);
  assert.ok(failed.includes("criteria"), "two criteria are needed");
  assert.ok(failed.includes("testable"), "world-class is vague here");
  assert.ok(failed.includes("placeholders"), "FIXME is an open placeholder here");
  assert.ok(failed.includes("title"), "five words are needed");
});

test("a mistake in policy.yaml is an error that names the file and the part", () => {
  assert.throws(() => normalizeTicketRules({ bug: { sections: [{ id: "x", match: ["("] }] } }, "acme/policy.yaml"), /acme\/policy\.yaml tickets\.bug\.sections\[0\] \(x\) has "\(", which is not a valid regular expression/);
  assert.throws(() => normalizeTicketRules({ bug: { sections: [{ id: "x" }] } }), /needs match/);
  assert.throws(() => normalizeTicketRules({ bug: { sections: [{ id: "a", match: ["a"] }, { id: "a", match: ["b"] }] } }), /more than once/);
  assert.throws(() => normalizeTicketRules({ min_criteria: "many" }), /min_criteria must be a number/);
});

test("the writing guide uses the application's advice after its template's headings", () => {
  const guide = storyGuide("# T\n## Steps\n## Impact\n", "bug", ["Say what you saw in a browser."]);
  assert.equal(guide, "How to write a bug the agent can fix:\nUse these sections: Steps, Impact.\nSay what you saw in a browser.");
  assert.match(storyGuide("# T\n## Steps\n", "bug"), /Steps to reproduce: a numbered list/);
});

test("policy.yaml is read from the application's folder, and a missing file means the defaults", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "policy-"));
  assert.equal(readApplicationPolicy(dir), undefined);
  fs.writeFileSync(path.join(dir, "policy.yaml"), "tickets:\n  min_criteria: 3\n  bug:\n    guide: [Be exact.]\n");
  const policyFile = readApplicationPolicy(dir)!;
  assert.equal(policyFile.tickets.minCriteria, 3);
  assert.deepEqual(policyFile.tickets.kinds.bug?.guide, ["Be exact."]);
  assert.ok(defaultTicketRules.kinds.bug?.sections?.length);
});

test("costs: what is set up, how each tool is charged, which ones warn, and the application's own word wins", async () => {
  const { buildCosts } = await import("../src/interfaces/server/costs.js");
  const config = {
    accounts: [{ id: "claude", engine: "claude", email: "a@b.c", apiKeyEnv: "X", oauthEnv: "CLAUDE_CODE_OAUTH_TOKEN" }],
    applications: [
      {
        enabled: true,
        scm: { provider: "bitbucket" },
        delivery: { deploy: { jenkins: { url: "x" }, environments: [] } },
        logs: { provider: "datadog", apiKeyEnv: "DD_API_KEY" },
        testManagement: { provider: "xray" },
        policy: { tickets: { kinds: {} }, costs: { jenkins: { summary: "Our builds are free.", warn: false } } },
      },
    ],
  };
  const items = buildCosts(config as never, { JIRA_API_TOKEN: "t", XRAY_CLIENT_ID: "x" });
  const by = Object.fromEntries(items.map((item) => [item.id, item]));
  assert.equal(by.claude.level, "metered");
  assert.equal(by.claude.warn, true);
  assert.equal(by.jira.warn, false);
  assert.equal(by.jira.configured, true);
  assert.equal(by.bitbucket.level, "free");
  assert.equal(by.xray.level, "licensed");
  assert.equal(by.xray.configured, true);
  assert.equal(by.datadog.configured, false, "no key is set, so it is shown as not set up");
  assert.equal(by.jenkins.level, "infrastructure");
  assert.equal(by.jenkins.summary, "Our builds are free.", "the application's note replaces the engine's");
  assert.equal(by.jenkins.warn, false, "and so does its choice about warning");
  assert.throws(() => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "policy-costs-"));
    fs.writeFileSync(path.join(dir, "policy.yaml"), "costs:\n  claude:\n    level: pricey\n");
    readApplicationPolicy(dir);
  }, /costs\.claude\.level is "pricey"/);
});
