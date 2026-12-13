import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { listStoryDocuments, readStoryDocument } from "../src/features/documents/index.js";
import { testConfig } from "./helpers.js";

test("the markdown the agent wrote for a story is listed and readable by id, and only that story's", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "docs-"));
  const paths = { ...testConfig().paths, workspaceRoot: root, outputs: { ...testConfig().paths.outputs, impactAnalysis: path.join(root, "impact"), rootCause: path.join(root, "rc"), subtasks: path.join(root, "sub"), pullRequests: path.join(root, "pr"), grooming: path.join(root, "g"), testPlans: path.join(root, "tp"), integrationTests: path.join(root, "it"), releases: path.join(root, "rel") } };
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  write(path.join(root, "impact", "IMPACT_ANALYSIS_ACME-1.md"), "# Impact");
  write(path.join(root, "impact", "IMPACT_ANALYSIS_ACME-2.md"), "# Other story");
  write(path.join(root, "rc", "ROOT_CAUSE_ACME-1.md"), "# Cause");
  write(path.join(root, "sub", "ACME-1", "ACME-1_SUBTASKS.md"), "# Tasks");
  write(path.join(root, "pr", "feature", "ACME-1-fix", "web", "ACME-1-fix.md"), "# PR");
  const documents = listStoryDocuments(paths, "ACME-1");
  assert.deepEqual(documents.map((item) => item.kind).sort(), ["impact", "pull-request", "root-cause", "subtasks"]);
  assert.ok(!documents.some((item) => item.file.includes("ACME-2")));
  const impact = documents.find((item) => item.kind === "impact")!;
  assert.equal(readStoryDocument(paths, "ACME-1", impact.id)?.markdown, "# Impact");
  assert.equal(readStoryDocument(paths, "ACME-1", "../../etc/passwd"), null);
  assert.deepEqual(listStoryDocuments(paths, "ACME-9"), []);
});
