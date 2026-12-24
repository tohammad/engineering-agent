import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { agents, engines, integrations, layers, onDemand } from "../src/features/about/catalog.js";
import { aboutMarkdown, buildAbout } from "../src/features/about/index.js";

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const roots = { backend, ui: path.resolve(backend, "..", "ui") };
const about = buildAbout(roots);

test("every file the catalogue points to exists, so the documentation cannot describe code that is gone", () => {
  const files = [...agents.flatMap((item) => item.where), ...engines.flatMap((item) => item.where), ...integrations.flatMap((item) => item.where)];
  const missing = files.filter((file) => !fs.existsSync(path.join(backend, "src", file)));
  assert.deepEqual(missing, []);
  for (const layer of layers) assert.ok(fs.existsSync(path.join(backend, "src", layer.where)), `${layer.where} exists`);
});

test("every package in the two package.json files is described, and the on-demand ones are named", () => {
  const undescribed = about.libraries.filter((item) => item.purpose === "Not described yet.").map((item) => `${item.area}:${item.name}`);
  assert.deepEqual(undescribed, [], "describe each new package in features/about/catalog.ts");
  for (const name of onDemand) assert.ok(about.libraries.some((item) => item.name === name && item.kind === "on demand"), name);
  assert.ok(about.libraries.some((item) => item.name === "@anthropic-ai/claude-agent-sdk" && item.version), "versions come from package.json");
});

test("every stage of a run that does work is covered by an agent, and its access comes from the program", () => {
  const covered = new Set(agents.map((item) => item.phase).filter(Boolean));
  const doesWork = about.phases.map((item) => item.phase).filter((phase) => !phase.startsWith("gate_") && phase !== "merge" && phase !== "deploy");
  assert.deepEqual(doesWork.filter((phase) => !covered.has(phase as never)), [], "a stage with no description");
  const access = (id: string) => about.agents.find((item) => item.id === id)!.access;
  assert.match(access("investigator"), /Read-only/);
  assert.match(access("planner"), /Read-only/);
  assert.match(access("coder"), /Can edit files/);
  assert.match(access("pr-report"), /no network/);
  assert.ok(about.agents.every((item) => item.access && item.access !== "Not stated."), "every entry says what it may touch");
});

test("the document in docs/ is the one the catalogue produces", () => {
  const written = fs.readFileSync(path.join(backend, "docs", "agents.md"), "utf8");
  assert.equal(written.trim(), aboutMarkdown(about).trim(), "run `npm run docs:agents` to regenerate docs/agents.md");
});
