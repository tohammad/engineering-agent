import { ssoOff } from "../src/platform/auth/settings.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { usage } from "../src/interfaces/cli/args.js";
import { buildReference, runOptionGroups } from "../src/interfaces/server/reference.js";

test("every option in the usage text is in the reference, so the two do not drift apart", () => {
  const documented = new Set(runOptionGroups.flatMap((group) => group.options.map((item) => item.flag)));
  const inUsage = [...new Set([...usage().matchAll(/--[a-z][a-z-]*/g)].map((match) => match[0]))];
  const missing = inUsage.filter((flag) => !documented.has(flag));
  assert.deepEqual(missing, [], `Add ${missing.join(", ")} to runOptionGroups in src/server/reference.ts`);
});

test("the reference lists the commands, the labels, and where each config file is", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "reference-"));
  fs.writeFileSync(path.join(dir, "agent.yaml"), "product:\n  name: X\nintake:\n  enabled: true\n");
  const config = {
    accounts: [],
    server: { token: "t", sso: ssoOff },
    workflowConfig: {},
    paths: { configDir: dir, backendRoot: dir },
    intake: { labelArgs: { urgent: ["--effort=low"] } },
    applications: [{ id: "shop", name: "Shop", enabled: true, projects: ["ACME"], delivery: { deploy: { environments: [] } }, dir: path.join(dir, "applications", "shop") }],
  };
  const reference = buildReference(config as never, { JIRA_EMAIL: "a@b.c", JIRA_API_TOKEN: "" });
  assert.ok(reference.commands.some((item) => item.command.startsWith("npm run agent:listen")));
  assert.ok(reference.commands[0].examples[0].includes("ACME"));
  assert.deepEqual(reference.labels, [{ label: "urgent", flags: ["--effort=low"] }]);
  const agent = reference.configFiles.find((item) => item.name === "agent.yaml")!;
  assert.equal(agent.path, path.join(dir, "agent.yaml"));
  assert.equal(agent.exists, true);
  assert.deepEqual(agent.sections?.map((item) => item.key), ["product", "intake"]);
  assert.equal(reference.configFiles.find((item) => item.name === "Shop: application.yaml")!.exists, false);
  assert.equal(reference.environment.find((item) => item.name === "JIRA_EMAIL")!.set, true);
  assert.equal(reference.environment.find((item) => item.name === "JIRA_API_TOKEN")!.set, false);
  assert.ok(!JSON.stringify(reference).includes("a@b.c"), "values are never shown, only whether a variable is set");
});
