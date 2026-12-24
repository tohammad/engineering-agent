import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/platform/config/index.js";
import { buildPolicies, policiesMarkdown } from "../src/features/policies/index.js";

/** A copy of the starter configuration with the shipped example application and policy, so this checks the real shape of what an application provides. */
function configWith(extraEnv: Record<string, string> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "policies-"));
  fs.cpSync("starter-config", dir, { recursive: true });
  const demo = path.join(dir, "applications", "demo");
  fs.cpSync(path.join("starter-config", "examples", "applications", "bitbucket"), demo, { recursive: true });
  fs.copyFileSync(path.join("starter-config", "examples", "policy.yaml"), path.join(demo, "policy.yaml"));
  return loadConfig({ env: { ...process.env, ...extraEnv, AGENT_CONFIG_DIR: dir } as never });
}

const config = configWith();
const app = config.applications.find((item) => item.id === "payments")!;

test("the policies of an application are described in sections that say where each is set", () => {
  assert.ok(app, "the starter configuration has an application");
  const doc = buildPolicies(app, config, new Date("2026-11-04T10:00:00Z"));
  const ids = doc.sections.map((section) => section.id);
  for (const id of ["overview", "tickets", "security", "reviews", "delivery", "testing", "labels"]) assert.ok(ids.includes(id), id);
  assert.ok(doc.sections.every((section) => section.title && section.about && section.source && section.blocks.length > 0), "every section is described and has content");
  assert.equal(doc.generatedAt, "2026-11-04T10:00:00.000Z");
});

test("nothing secret reaches the policies: no environment values, tokens, account ids or the masking salt", () => {
  const secrets = ["super-secret-token-value", "abcdef0123456789abcdef0123456789"];
  const withEnv = configWith({ JIRA_API_TOKEN: secrets[0], MOBILE_TRIGGER_TOKEN: secrets[0] });
  (withEnv.intake as any).data.askers = ["5f0000aa000000000000abcd", "Dana Reyes"];
  (withEnv.intake as any).adhoc.approvers = ["5f0000aa000000000000abcd", "Dana Reyes"];
  const text = JSON.stringify(buildPolicies(withEnv.applications.find((item) => item.id === "payments")!, withEnv));
  for (const secret of secrets) assert.ok(!text.includes(secret), "no secret value");
  assert.ok(!text.includes("5f0000aa000000000000abcd"), "an account id is not shown");
  assert.ok(!/salt/i.test(text), "no salt");
});

test("the document form has a heading for each section, tables, and no pipe that would break a table", () => {
  const doc = buildPolicies(app, config);
  const md = policiesMarkdown(doc);
  for (const section of doc.sections) assert.match(md, new RegExp(`## ${section.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  assert.match(md, /^# .*: policies/);
  const broken = md.split("\n").filter((line) => line.startsWith("| ") && line.split("|").length < 3);
  assert.deepEqual(broken, []);
});
