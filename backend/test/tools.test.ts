import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { normalizeApplication } from "../src/platform/config/index.js";
import { applicationToolChoices, applyToolSelection, loadToolFiles, resolveRunTools } from "../src/platform/config/tools.js";
import { testConfig } from "./helpers.js";

test("an application offers its own source control and leaves the others for its tools folder", () => {
  const config = testConfig();
  const app = config.applications.find((item) => item.id === "acme");
  assert.ok(app);
  const choices = applicationToolChoices(app, config);
  assert.equal(choices.defaults.tracker, "jira");
  assert.equal(choices.defaults.scm, "bitbucket");
  assert.equal(choices.defaults.database, "off");
  assert.equal(choices.scm.find((item) => item.id === "bitbucket")?.ready, true);
  assert.equal(choices.scm.find((item) => item.id === "github")?.ready, false);
  assert.equal(choices.database.find((item) => item.id === "postgres")?.ready, false);
  assert.match(choices.scm.find((item) => item.id === "codecommit")?.reason ?? "", /tools\/codecommit\.yaml/);

  const selected = resolveRunTools(app, {}, config);
  assert.equal(selected.summary, "Jira · Bitbucket · no database");
  assert.equal(applyToolSelection(app, selected, config.toolFiles), app);
  assert.throws(() => resolveRunTools(app, { scm: "gitlab" }, config), /Not set up/);
});

test("a tool file in the application folder selects that host and database", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-tools-"));
  const appDir = path.join(root, "applications", "claims");
  fs.mkdirSync(path.join(appDir, "tools"), { recursive: true });
  fs.writeFileSync(
    path.join(appDir, "tools", "github.yaml"),
    "id: github\nkind: scm\nprovider: github\nnamespace: acme\ndescription: GitHub organization acme.\n"
  );
  fs.writeFileSync(
    path.join(appDir, "tools", "postgres.yaml"),
    "id: postgres\nkind: database\ndriver: postgres\nurl_env: APP_DATABASE_URL\ndescription: Application database.\n"
  );
  fs.writeFileSync(path.join(appDir, "tools", "broken.yaml"), "kind: svn\n");
  const app = normalizeApplication(
    { id: "claims", projects: ["CLM"], scm: { provider: "bitbucket", namespace: "acme-team" }, repositories: ["claims-api"] },
    appDir
  );
  try {
    assert.throws(() => loadToolFiles(root), /kind "svn"/);
    fs.rmSync(path.join(appDir, "tools", "broken.yaml"));
    const files = loadToolFiles(root);
    const config = { tracker: { baseUrl: "https://jira.example.com" }, toolFiles: files };
    const choices = applicationToolChoices(app, config);
    assert.equal(choices.scm.find((item) => item.id === "github")?.ready, true);
    assert.equal(choices.database.find((item) => item.id === "postgres")?.ready, true);
    const selected = resolveRunTools(app, { scm: "github", database: "postgres" }, config);
    assert.equal(selected.databasePrompt?.urlEnv, "APP_DATABASE_URL");
    const applied = applyToolSelection(app, selected, files);
    assert.equal(applied.scm.provider, "github");
    assert.equal(applied.repositories[0].url, "https://github.com/acme/claims-api");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
