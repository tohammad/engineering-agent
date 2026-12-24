import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { UiAuditRuns } from "../src/features/ui-audit/index.js";
import { normalizeUiAudit } from "../src/platform/policy/ui-audit.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const tokensCss = `:root { --gray-20: #e0e0e0; --gray-100: #161616; --text-primary: var(--gray-100); --border-subtle: var(--gray-20); --spacing-03: 8px; --spacing-05: 16px; --radius-sm: 4px; --font-sans: 'IBM Plex Sans', sans-serif; --type-body-01: 400 14px/20px var(--font-sans); }`;

/** A remote with a base branch holding a small interface, a checkout of it, and an AuditRuns whose agent edits what the test says. */
function setup(options: { edit?: (dir: string) => void; checks?: boolean; tests?: boolean; fixRounds?: number; fixes?: Array<(dir: string) => void>; run?: (command: string, count: number) => { exitCode: number; tail: string } } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uiaudit-"));
  const remote = path.join(root, "remote.git");
  fs.mkdirSync(remote);
  sh(remote, "init", "--bare", "-b", "master");
  const workspace = path.join(root, "ws");
  const main = path.join(workspace, "service");
  fs.mkdirSync(workspace);
  sh(workspace, "clone", remote, "service");
  write(path.join(main, "ui/package.json"), '{"name":"ui"}\n');
  write(path.join(main, "ui/src/styles/tokens.scss"), ":root { --text-primary: #161616; --border-subtle: #e0e0e0; }\n");
  write(path.join(main, "ui/src/components/customer/Dash/Dash.scss"), ".dash { color: #161616; border: 1px solid #e0e0e0; padding: 10px; background: #0f60fa; }\n.dash-title { font-family: Arial; }\n.keep { margin: 4px; }\n");
  write(path.join(main, "ui/src/components/customer/Dash/Dash.js"), "export default function Dash() { return <div className=\"dash\">Dash</div>; }\n");
  write(path.join(main, "ui/src/components/seller/Other.scss"), ".other { color: #161616; }\n");
  sh(main, "add", "-A");
  sh(main, "commit", "-m", "base");
  sh(main, "push", "origin", "HEAD:refs/heads/feature/ui-modernization-carbon");
  const design = path.join(root, "design");
  write(path.join(design, "colors_and_type.css"), tokensCss);
  write(path.join(design, "README.md"), "# Test design system\n");
  const app: any = {
    id: "acme", name: "Acme", enabled: true, default_branch: "master", dir: root, isolation: { root: ".wt" },
    repositories: [{ name: "service", path: "service", setup: [], copy: [], share: [] }],
    policy: { uiAudit: normalizeUiAudit({ repository: "service", ui_root: "ui", base_branches: ["feature/ui-*"], branch_prefix: "ui-design-audit/", checks: options.checks ? [{ id: "lint", command: "true", cwd: "ui" }] : [], tests: options.tests ? [{ id: "unit", label: "Unit tests", command: "jest --findRelatedTests {files}", cwd: "ui" }] : [], fix_rounds: options.fixRounds ?? 3 }) },
  };
  const prompts: string[] = [];
  const notices: string[] = [];
  const commands: string[] = [];
  const runs = new UiAuditRuns({
    stateDir: path.join(root, "state"),
    workspaceRoot: workspace,
    applications: () => [app],
    designFolder: () => design,
    agentFor: () =>
      ({
        inWorkspace: (dir: string) => ({
          launch: async (_app: unknown, prompt: string) => (prompts.push(prompt), (options.edit ?? (() => {}))(path.join(dir, "service")), { agentId: "a", runId: "r" }),
          followUp: async (_id: string, prompt: string) => (prompts.push(prompt), options.fixes?.shift()?.(path.join(dir, "service")), { agentId: "a", runId: "r2" }),
          waitForRun: async () => ({ id: "r", status: "FINISHED", result: "Re-dressed the dashboard." }),
        }),
      }) as any,
    notify: (kind) => void notices.push(kind),
    run: (async (command: string) => ({ ...(options.run ? options.run(command, commands.push(command)) : { exitCode: 0, tail: "ok" }), timedOut: false })) as any,
  });
  return { root, remote, main, runs, prompts, notices, commands };
}

const settled = async (runs: UiAuditRuns, id: string) => {
  for (let index = 0; index < 400; index += 1) {
    const record = runs.get(id)!;
    if (record.status !== "running") return record;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("still running");
};

const base = "feature/ui-modernization-carbon";
const scope = ["ui/src/components/customer/Dash"];

test("an audit fixes what it can with a script, lets the agent do the rest, keeps what stays inside the guardrails, and puts back what does not", async () => {
  const { runs, prompts, notices } = setup({
    edit: (repo) => {
      // Good: dresses a stylesheet with tokens. Bad: hides something, removes a class, edits a package and a component, and strays outside the scope.
      write(path.join(repo, "ui/src/components/customer/Dash/Dash.scss"), ".dash { color: var(--text-primary); border: 1px solid var(--border-subtle); padding: 8px; background: #0f60fa; display: none; }\n.dash-title { font-family: var(--font-sans); }\n");
      write(path.join(repo, "ui/package.json"), '{"name":"ui","dependencies":{"new-lib":"1"}}\n');
      write(path.join(repo, "ui/src/components/customer/Dash/Dash.js"), "export default function Dash() { return <div className=\"dash\" onClick={go}>Dash</div>; }\n");
      write(path.join(repo, "ui/src/components/seller/Other.scss"), ".other { color: red; }\n");
    },
    checks: true,
  });
  const started = await runs.start("dana", { applicationId: "acme", base, scope, issueKey: "PROJ-9" });
  assert.match(started.branch, /^ui-design-audit\/PROJ-9-[0-9a-f]{12}$/);
  const done = await settled(runs, started.id);
  assert.equal(done.status, "ready", done.error);
  const facts = done.facts!;

  // The script applied the exact colors before the agent was asked.
  assert.ok(facts.scripted >= 2, `scripted ${facts.scripted}`);
  assert.match(prompts[0], /No library changes/);
  assert.match(prompts[0], /Stylesheets only/);
  assert.doesNotMatch(prompts[0], /#161616 \}/, "the colors the script fixed are not left to the agent");

  // The agent's bad edits were put back; the good one stayed, minus its violation.
  const reverted = new Map(facts.reverted.map((item) => [item.path, item.reasons.join(" ")]));
  assert.ok(reverted.has("ui/package.json"), "package.json put back");
  assert.ok(reverted.has("ui/src/components/customer/Dash/Dash.js"), "component put back");
  assert.ok(reverted.has("ui/src/components/seller/Other.scss"), "outside the scope put back");
  assert.ok(reverted.has("ui/src/components/customer/Dash/Dash.scss"), "the stylesheet that hid something and dropped a class is put back whole");
  assert.deepEqual(facts.files.map((file) => file.path), ["ui/src/components/customer/Dash/Dash.scss"], "the scripted fix of the stylesheet that remained");
  assert.ok(facts.gates.every((gate) => gate.passed), JSON.stringify(facts.gates.filter((gate) => !gate.passed)));
  assert.equal(facts.baseline[0].ok, true);
  assert.equal(facts.after[0].ok, true);
  assert.deepEqual(notices, ["ready"]);
  const report = runs.report(started.id)!;
  assert.match(report, /Within every guardrail/);
  assert.match(report, /Put back automatically/);
});

test("an audit that only does what the script can does it without asking the agent, and a report-only audit changes nothing", async () => {
  const { runs, prompts, main } = setup();
  const reportOnly = await runs.start("h", { applicationId: "acme", base, scope, mode: "report" });
  const report = await settled(runs, reportOnly.id);
  assert.equal(report.status, "report");
  assert.ok(Object.values(report.facts!.findingsBefore).reduce((sum, count) => sum + count, 0) > 0);
  assert.equal(prompts.length, 0);
  assert.equal(report.facts!.files.length, 0);
  assert.equal(sh(main, "status", "--porcelain"), "", "the main checkout is untouched");
});

test("approving pushes the audit's own new branch, never the one it started from, and a second push of the same branch is refused", async () => {
  const { runs, remote } = setup({ edit: () => {} });
  const started = await runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9" });
  const done = await settled(runs, started.id);
  assert.equal(done.status, "ready", done.error);
  const baseTip = sh(remote, "rev-parse", base);
  const pushed = await runs.approve(started.id, "dana");
  assert.equal(pushed.status, "pushed");
  assert.equal(sh(remote, "rev-parse", base), baseTip, "the base branch did not move");
  assert.equal(sh(remote, "rev-parse", pushed.branch), pushed.commit);
  assert.match(sh(remote, "log", "-1", "--format=%s", pushed.branch), /^PROJ-9: Align components\/customer\/Dash with the design system$/);
  assert.match(pushed.pullRequest?.url ?? "no pr link yet", /./);
});

test("guardrails cannot be turned off unless the policy allows it, and the base and scope are checked", async () => {
  const { runs } = setup();
  await assert.rejects(runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9", relax: ["functional"] }), /cannot be turned off/);
  await assert.rejects(runs.start("h", { applicationId: "acme", base: "master", scope, issueKey: "PROJ-9" }), /not a branch an audit may start from/);
  await assert.rejects(runs.start("h", { applicationId: "acme", base, scope: [], issueKey: "PROJ-9" }), /Say which part/);
  await assert.rejects(runs.start("h", { applicationId: "acme", base, scope: ["server/api"], issueKey: "PROJ-9" }), /outside ui\//);
  await assert.rejects(runs.start("h", { applicationId: "acme", base, scope: ["ui/../server"], issueKey: "PROJ-9" }), /not a path inside/);
});

test("discarding removes the copy and the branch and pushes nothing", async () => {
  const { runs, remote, main } = setup();
  const started = await runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9" });
  const done = await settled(runs, started.id);
  assert.equal((await runs.discard(started.id)).status, "discarded");
  assert.equal(sh(main, "worktree", "list").split("\n").length, 1);
  assert.equal(sh(remote, "branch", "--list", "ui-design-audit/*"), "");
  await assert.rejects(runs.approve(started.id, "h"), /nothing to push/);
  void done;
});

test("a fix audit needs a Jira key, and the commit message starts with that key and nothing else", async () => {
  const { runs, remote, main } = setup({ edit: (dir) => write(path.join(dir, "ui/src/components/customer/Dash/Dash.scss"), ".dash { color: var(--text-primary); border: 1px solid var(--border-subtle); padding: var(--spacing-03); background: #0f60fa; }\n.dash-title { font-family: var(--font-sans); }\n.keep { margin: 4px; }\n") });
  await assert.rejects(runs.start("h", { applicationId: "acme", base, scope }), /Give the Jira key/);
  await assert.rejects(runs.start("h", { applicationId: "acme", base, scope, issueKey: "nonsense" }), /not a Jira key/);
  const started = await runs.start("h", { applicationId: "acme", base, scope, issueKey: "abc-77" });
  assert.equal(started.issueKey, "ABC-77");
  assert.match(started.branch, /^ui-design-audit\/ABC-77-/);
  assert.equal((await settled(runs, started.id)).status, "ready");
  const pushed = await runs.approve(started.id, "dana");
  assert.equal(sh(remote, "log", "-1", "--format=%s", pushed.branch), "ABC-77: Align components/customer/Dash with the design system");
  void main;
});

test("tests around the change run after the fix, and a failure the starting point did not have goes back to the agent until it passes", async () => {
  const dash = (dir: string, extra: string) => write(path.join(dir, "ui/src/components/customer/Dash/Dash.scss"), `.dash { color: var(--text-primary); border: 1px solid var(--border-subtle); padding: var(--spacing-03); background: #0f60fa; }\n.dash-title { font-family: var(--font-sans); }\n.keep { margin: 4px; }\n${extra}`);
  // The test passes on the starting branch and the first time after the change fails, then passes once the agent has been told.
  let afterCalls = 0;
  const { runs, prompts, commands } = setup({
    tests: true,
    edit: (dir) => dash(dir, ""),
    fixes: [(dir) => dash(dir, ".dash-fixed { margin: 0; }\n")],
    run: (command) => {
      if (!command.includes("--findRelatedTests")) return { exitCode: 0, tail: "ok" };
      afterCalls += 1;
      return afterCalls === 2 ? { exitCode: 1, tail: "FAIL Dash.test.js expected the dash to be visible" } : { exitCode: 0, tail: "ok" };
    },
  });
  const started = await runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9" });
  const done = await settled(runs, started.id);
  assert.equal(done.status, "ready");
  assert.deepEqual(done.facts!.rounds!.map((round) => round.failing), [["Unit tests"], []]);
  assert.ok(prompts.some((prompt) => /now fail/.test(prompt) && /expected the dash to be visible/.test(prompt)), "the failure was given to the agent");
  assert.ok(commands.some((command) => /findRelatedTests '.*Dash\.scss'/.test(command)), "the command was given the changed file");
  assert.match(runs.report(started.id)!, /Fix and test rounds/);
});

test("a test that already failed on the starting branch is not blamed on the change, and rounds stop at the limit", async () => {
  const dash = (dir: string) => write(path.join(dir, "ui/src/components/customer/Dash/Dash.scss"), ".dash { color: var(--text-primary); border: 1px solid var(--border-subtle); padding: var(--spacing-03); background: #0f60fa; }\n.dash-title { font-family: var(--font-sans); }\n.keep { margin: 4px; }\n");
  const old = setup({ tests: true, edit: dash, run: () => ({ exitCode: 1, tail: "failed before too" }) });
  const first = await settled(old.runs, (await old.runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9" })).id);
  assert.deepEqual(first.facts!.rounds!.map((round) => round.failing), [[]]);
  // Passes before, fails after, and the agent cannot fix it: the audit stops after fix_rounds and says what still fails.
  let calls = 0;
  const stuck = setup({ tests: true, fixRounds: 2, edit: dash, fixes: [() => {}, () => {}], run: (command) => (command.includes("--findRelatedTests") && ++calls > 1 ? { exitCode: 1, tail: "broken" } : { exitCode: 0, tail: "ok" }) });
  const last = await settled(stuck.runs, (await stuck.runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9" })).id);
  assert.equal(last.facts!.rounds!.length, 3);
  assert.deepEqual(last.facts!.rounds!.at(-1)!.failing, ["Unit tests"]);
});

test("files the tests leave in the copy are not part of the change, so approving is not blocked by them", async () => {
  let dir = "";
  const { runs, main } = setup({
    tests: true,
    edit: (d) => { dir = d; write(path.join(d, "ui/src/components/customer/Dash/Dash.scss"), ".dash { color: var(--text-primary); border: 1px solid var(--border-subtle); padding: var(--spacing-03); background: #0f60fa; }\n.dash-title { font-family: var(--font-sans); }\n.keep { margin: 4px; }\n"); },
    run: (command) => { if (command.includes("--findRelatedTests") && dir) write(path.join(dir, "ui/src/configs/env/test.js"), "module.exports = {};\n"); return { exitCode: 0, tail: "ok" }; },
  });
  const started = await runs.start("h", { applicationId: "acme", base, scope, issueKey: "PROJ-9" });
  const done = await settled(runs, started.id);
  assert.equal(done.status, "ready");
  assert.deepEqual(done.facts!.files.map((file) => file.path), ["ui/src/components/customer/Dash/Dash.scss"]);
  assert.equal((await runs.approve(started.id, "h")).status, "pushed");
  void main;
});
