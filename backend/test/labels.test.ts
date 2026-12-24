import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "../src/platform/config/index.js";
import { buildLabels, labelsMarkdown } from "../src/features/labels/index.js";

function configWith() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "labels-"));
  fs.cpSync("starter-config", dir, { recursive: true });
  const demo = path.join(dir, "applications", "demo");
  fs.cpSync(path.join("starter-config", "examples", "applications", "bitbucket"), demo, { recursive: true });
  fs.copyFileSync(path.join("starter-config", "examples", "policy.yaml"), path.join(demo, "policy.yaml"));
  return loadConfig({ env: { ...process.env, AGENT_CONFIG_DIR: dir } as never });
}

const config = configWith();
const app = config.applications.find((item) => item.id === "payments")!;

test("every label the configuration names is listed, under the name the configuration gives it", () => {
  const doc = buildLabels(app, config, new Date("2026-11-04T10:00:00Z"));
  const names = doc.labels.map((item) => item.label);
  for (const label of [config.intake.refine.label, config.intake.stories.label, config.intake.roadmap.label, config.intake.uiAudit.label, config.intake.adhoc.label, config.intake.noDeployLabel, config.intake.approveDeployLabel, config.intake.autoApproveDeployLabel, ...Object.keys(config.intake.labelArgs)]) {
    assert.ok(names.includes(label), label);
  }
  for (const env of app.delivery.deploy.environments) assert.ok(names.includes(`${config.intake.deployLabelPrefix}${env.id}`), env.id);
  assert.deepEqual(doc.labels.filter((item) => /\s/.test(item.label) || !item.does || item.appliesTo.length === 0).map((item) => item.label), []);
  assert.ok(doc.groups.every((group) => doc.labels.some((item) => item.group === group.id) || group.id === "agent" || group.id === "run"));
});

test("a run label shows the flags it adds, and the document lists the labels", () => {
  const doc = buildLabels(app, config);
  const run = doc.labels.find((item) => item.group === "run");
  if (run) assert.deepEqual(run.adds, config.intake.labelArgs[run.label]);
  const markdown = labelsMarkdown(doc);
  assert.match(markdown, new RegExp(`\`${config.intake.refine.label}\``));
});
