import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { normalizeApplication, resolveWorkflow } from "../src/platform/config/index.js";
import { buildPrompt } from "../src/pipeline/core/prompt.js";
import { splitWorkspaceDocuments } from "../src/pipeline/core/report.js";
import { analysisSections, impactDocumentsAreDetailed } from "../src/pipeline/core/document-quality.js";
import { createScmProvider } from "../src/connectors/scm/index.js";
import { jiraSite, story, workspaceConfig } from "./helpers.js";

const links = { label: "Jira", browseUrl: (key: string) => `${jiraSite}/browse/${key}` };

test("the impact analysis prompt gives the story's own link and asks for plain, short writing", () => {
  const { config, cleanup } = workspaceConfig();
  try {
    const app = normalizeApplication({ id: "shop", scm: { provider: "github", namespace: "acme" }, repositories: ["web"] });
    const workflow = resolveWorkflow(config.workflowConfig, "full", [], {}, {});
    const scope = { stories: [story("SHOP-1")], context: [], prMode: "separate" as const, branch: "SHOP-1", batchKeys: ["SHOP-1"], localWorkspace: true };
    const prompt = buildPrompt(app, workflow, "impact_analysis", { config, links, scm: createScmProvider(app.scm, {}), scope });
    assert.ok(prompt.includes(`- SHOP-1: ${jiraSite}/browse/SHOP-1`));
    assert.match(prompt, /plain words/);
    assert.match(prompt, /Do not add remarks about how you wrote it/);
  } finally {
    cleanup();
  }
});

test("what the agent says before the analysis heading is not saved", () => {
  const reply = "I have what I need. Writing the impact analysis now.\n\n# Impact Analysis - SHOP-1\n\n## 1. SUMMARY\nText.\n--- SUBTASKS ---\n# SHOP-1 – Story & Sub Tasks";
  const { analysis, subtasks } = splitWorkspaceDocuments(reply);
  assert.ok(analysis.startsWith("# Impact Analysis - SHOP-1"));
  assert.ok(subtasks.startsWith("# SHOP-1"));
});

test("a short analysis in plain words with every section of the default template is accepted", () => {
  const sections = analysisSections(fs.readFileSync("defaults/templates/impact-analysis.md", "utf8"));
  assert.deepEqual(sections, ["SUMMARY", "IMPACTED AREA", "APPROACH", "RISKS", "ACCEPTANCE CRITERIA"]);
  const analysis = [
    "# Impact Analysis - SHOP-1",
    "## 1. SUMMARY\nCustomers can save a cart and come back to it later. Today the cart is lost when the session ends, so we store it with the account.",
    "## 2. IMPACTED AREA\n### web\n* `src/cart/save.ts` — saves the cart for the signed-in customer\n**Not changed:** api, it already has the carts table.",
    "## 3. APPROACH\n1. Save the cart on change.\n2. Load it at sign-in.",
    "## 4. RISKS\nNone.",
    "## 5. ACCEPTANCE CRITERIA\n* **AC1:** a saved cart is back after sign-in — loaded in `loadCart()`",
  ].join("\n\n");
  const subtasks = "## Subtask 1: web – save the cart\n### Description\nSave it.\n### Files\n- src/cart/save.ts\n### Acceptance Criteria\n- [ ] saved";
  assert.equal(impactDocumentsAreDetailed(`${analysis}\n--- SUBTASKS ---\n${subtasks}`, sections), true);
  assert.equal(impactDocumentsAreDetailed(`# Impact Analysis - SHOP-1\nTBD\n--- SUBTASKS ---\n${subtasks}`, sections), false, "a placeholder is still sent back");
});
