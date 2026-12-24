import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { UiVerifyRuns } from "../src/features/ui-verify/index.js";
import { compare, fillTemplate, flatten, notAllowed, passes, redact, type CheckerResult } from "../src/features/ui-verify/findings.js";
import { normalizeUiVerify } from "../src/platform/policy/ui-verify.js";
import { globToRegExp } from "../src/features/ui-audit/gates.js";

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

const rawPolicy = {
  base_branches: ["feature/*"],
  targets: [{ id: "customer", name: "Customer app", repository: "webapp", ui_root: "ui" }],
  environments: [{ id: "staging", label: "Staging", url: "https://staging.example.com/" }, { id: "staging-deployed", label: "Staging (deployed)", url: "https://staging.example.com/", served: false }],
  login: { path: "/login", email: "#email", password: "#password", submit: "button", success: "#home" },
  playwright: { repository: "webapp", dir: "." },
  deny: ["ui/src/services/**"],
  fix_rounds: 3,
};

const size = (viewport: string, findings: Array<{ rule: string; severity?: "error" | "warning"; selector?: string }>) => ({ viewport, width: 1280, theme: "default", picture: `${viewport}-default.png`, findings: findings.map((item) => ({ rule: item.rule, severity: item.severity ?? "error", selector: item.selector ?? "div.card", message: "m", text: "" })) });
const result = (sizes: ReturnType<typeof size>[], extra: Partial<CheckerResult> = {}): CheckerResult => ({ baseUrl: "https://staging.example.com", pagePath: "/p", signedIn: true, fatal: "", sizes, ...extra });

function setup(options: { looks: CheckerResult[]; edit?: (dir: string) => void; otp?: boolean; restrict?: boolean }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "uiverify-"));
  const remote = path.join(root, "remote.git");
  fs.mkdirSync(remote);
  sh(remote, "init", "--bare", "-b", "master");
  const workspace = path.join(root, "ws");
  const main = path.join(workspace, "webapp");
  fs.mkdirSync(workspace);
  sh(workspace, "clone", remote, "webapp");
  // The browser check is replaced in these tests, but a run still looks for Playwright before it starts anything.
  write(path.join(main, "node_modules/playwright/package.json"), '{"name":"playwright","main":"index.js"}\n');
  write(path.join(main, "node_modules/playwright/index.js"), "module.exports = {};\n");
  write(path.join(main, "ui/package.json"), '{"name":"ui"}\n');
  write(path.join(main, "ui/src/Card.scss"), ".card { width: 900px; }\n");
  write(path.join(main, "ui/src/services/api.js"), "export const x = 1;\n");
  sh(main, "add", "-A");
  sh(main, "commit", "-m", "base");
  sh(main, "push", "origin", "HEAD:refs/heads/feature/ui");
  const app: any = {
    id: "demo", name: "Demo", enabled: true, conventions: { commitMessage: "{key}: {message}" }, default_branch: "master", dir: root, isolation: { root: ".wt" },
    repositories: [{ name: "webapp", path: "webapp", setup: [], copy: [], share: [] }],
    policy: { uiVerify: normalizeUiVerify({ ...rawPolicy, ...(options.restrict ? { restrict_base: true } : {}) }) },
  };
  const prompts: string[] = [];
  const pullRequests: any[] = [];
  const looks = [...options.looks];
  const environments: Array<NodeJS.ProcessEnv> = [];
  const otpSeen: string[] = [];
  const runs = new UiVerifyRuns({
    stateDir: path.join(root, "state"),
    workspaceRoot: workspace,
    applications: () => [app],
    agentFor: () =>
      ({
        inWorkspace: (dir: string) => ({
          launch: async (_app: unknown, prompt: string) => (prompts.push(prompt), options.edit?.(path.join(dir, "webapp")), { agentId: "a", runId: "r" }),
          followUp: async (_id: string, prompt: string) => (prompts.push(prompt), options.edit?.(path.join(dir, "webapp")), { agentId: "a", runId: "r2" }),
          waitForRun: async () => ({ id: "r", status: "FINISHED", result: "Made the card fit." }),
        }),
      }) as any,
    openPullRequest: async (_app, input) => (pullRequests.push(input), { url: "https://git.example.com/pr/1" }),
    // The browser check is replaced: it writes the next prepared result where the real one would, and the account arrives only in its environment.
    run: (async (command: string, { env, onLine }: { env: NodeJS.ProcessEnv; onLine?: (text: string) => void }) => {
      environments.push(env);
      const config = JSON.parse(fs.readFileSync(/"([^"]+config\.json)"/.exec(command)![1], "utf8"));
      if (options.otp) {
        // The sign-in asks for a code: say so, then wait for it to arrive the way the real checker does.
        onLine?.("NEED_OTP\n");
        for (let waited = 0; waited < 100 && !fs.existsSync(path.join(config.outDir, "otp.txt")); waited += 1) await new Promise((resolve) => setTimeout(resolve, 50));
        otpSeen.push(fs.existsSync(path.join(config.outDir, "otp.txt")) ? fs.readFileSync(path.join(config.outDir, "otp.txt"), "utf8") : "");
      }
      assert.ok(!JSON.stringify(config).includes("hunter2"), "the password must not be written to the config");
      write(path.join(config.outDir, "result.json"), JSON.stringify(looks.shift()));
      return { exitCode: 0, tail: "", timedOut: false };
    }) as any,
  });
  return { root, remote, main, runs, prompts, pullRequests, environments, otpSeen };
}

const settled = async (runs: UiVerifyRuns, id: string) => {
  for (let index = 0; index < 600; index += 1) {
    const record = runs.get(id)!;
    if (record.status !== "running") return record;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("still running");
};

const input = { applicationId: "demo", environment: "staging", targets: ["customer"], base: "feature/ui", page: "/orders/123#details", email: "me@example.com", password: "hunter2", issueKey: "PROJ-1", story: "The card must fit at every size." };

test("the policy needs what a run cannot guess, and says what is missing", () => {
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, environments: [] }), /needs environments/);
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, targets: [] }), /needs targets/);
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, login: { path: "/login" } }), /login needs email/);
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, base_branches: [], restrict_base: true }), /needs base_branches/);
  assert.doesNotThrow(() => normalizeUiVerify({ ...rawPolicy, base_branches: [] }), "the list is only a suggestion unless the policy restricts it");
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, environments: [{ id: "x", url: "staging.example.com" }] }), /http/);
  const policy = normalizeUiVerify(rawPolicy)!;
  assert.equal(policy.environments[0].url, "https://staging.example.com");
  assert.ok(policy.viewports.some((item) => item.width === 390), "the phone size is tested by default");
});

test("two looks are compared by what is wrong where, not by the wording", () => {
  const before = flatten(result([size("desktop", [{ rule: "text-cut-off" }, { rule: "low-contrast", selector: "p" }]), size("mobile", [{ rule: "text-cut-off" }])]));
  const after = flatten(result([size("desktop", [{ rule: "low-contrast", selector: "p" }, { rule: "page-scrolls-sideways", selector: "body" }]), size("mobile", [])]));
  const delta = compare(before, after);
  assert.equal(delta.fixed.length, 2);
  assert.equal(delta.remaining.length, 1);
  assert.deepEqual(delta.introduced.map((item) => item.rule), ["page-scrolls-sideways"]);
  assert.equal(passes(flatten(result([size("d", [{ rule: "small-touch-target", severity: "warning" }])]))), true, "warnings do not keep the loop going");
  assert.equal(passes(after), false);
});

test("sign-in details are removed from any line, and the agent may not change packages, tests or denied folders", () => {
  assert.equal(redact("fill me@example.com with hunter2", ["me@example.com", "hunter2"]), "fill *** with ***");
  assert.equal(fillTemplate("{env}/x {port:plugin}/y", { env: "https://e", ports: { plugin: 3001 } }), "https://e/x http://localhost:3001/y");
  const deny = ["ui/src/services/**"].map(globToRegExp);
  assert.equal(notAllowed("ui/package.json", deny), true);
  assert.equal(notAllowed("ui/src/Card.test.js", deny), true);
  assert.equal(notAllowed("ui/src/services/api.js", deny), true);
  assert.equal(notAllowed("ui/src/Card.scss", deny), false);
});

test("a run looks, lets the agent fix, looks again, keeps only what is allowed, and opens the pull request after approval", async () => {
  const bad = result([size("desktop", [{ rule: "text-cut-off" }]), size("mobile", [{ rule: "page-scrolls-sideways", selector: "body" }])]);
  const clean = result([size("desktop", []), size("mobile", [])]);
  const { runs, prompts, pullRequests, environments, root } = setup({
    looks: [bad, clean],
    edit: (repo) => {
      write(path.join(repo, "ui/src/Card.scss"), ".card { width: 100%; max-width: 900px; }\n");
      write(path.join(repo, "ui/package.json"), '{"name":"ui","dependencies":{"left-pad":"1"}}\n');
      write(path.join(repo, "ui/src/services/api.js"), "export const x = 2;\n");
    },
  });
  const started = await runs.start("me", input);
  assert.equal(JSON.stringify(started).includes("hunter2"), false);
  const record = await settled(runs, started.id);
  assert.equal(record.status, "ready", record.error);
  assert.equal(record.facts!.stoppedBecause, "clean");
  assert.equal(record.facts!.rounds.length, 1);
  assert.deepEqual(record.facts!.files.map((file) => file.path), ["ui/src/Card.scss"]);
  assert.ok(record.facts!.reverted.some((file) => file.endsWith("ui/package.json")) && record.facts!.reverted.some((file) => file.endsWith("ui/src/services/api.js")));
  assert.match(prompts[0], /The card must fit at every size/);
  assert.match(prompts[0], /text-cut-off/);
  assert.equal(prompts[0].includes("hunter2"), false, "the agent is never given the password");
  assert.equal(environments[0].UI_VERIFY_PASSWORD, "hunter2", "the checker gets the account in its environment");
  // Nothing on disk holds the account.
  const saved = fs.readdirSync(path.join(root, "state", "ui-verify", record.id), { recursive: true }).map(String).filter((name) => /\.(json|md)$/.test(name)).map((name) => fs.readFileSync(path.join(root, "state", "ui-verify", record.id, name), "utf8")).join("\n");
  assert.equal(saved.includes("hunter2"), false);
  assert.equal(saved.includes("me@example.com"), false);
  assert.match(runs.report(record.id)!, /Errors \| 0|\| After \| 0/);

  const pushed = await runs.publish(record.id, "me");
  assert.equal(pushed.status, "pushed");
  assert.equal(pullRequests.length, 1);
  assert.equal(pullRequests[0].destination, "feature/ui");
  assert.match(pullRequests[0].title, /^PROJ-1:/);
  assert.equal(execFileSync("git", ["ls-remote", "--heads", path.join(root, "remote.git"), `refs/heads/${record.branch}`], { encoding: "utf8" }).includes(record.branch), true);
});

test("a run that is clean from the start asks the agent for nothing, and a refused sign-in stops everything", async () => {
  const clean = setup({ looks: [result([size("desktop", [])])] });
  const done = await settled(clean.runs, (await clean.runs.start("me", input)).id);
  assert.equal(done.status, "nothing");
  assert.equal(clean.prompts.length, 0);

  const refused = setup({ looks: [result([], { signedIn: false, fatal: "Could not sign in at https://staging.example.com/login: timeout" })] });
  const failed = await settled(refused.runs, (await refused.runs.start("me", input)).id);
  assert.equal(failed.status, "failed");
  assert.equal(refused.prompts.length, 0);
  assert.match(failed.facts!.fatal!, /Could not sign in/);
});

test("a run is refused without the things it needs", async () => {
  const { runs } = setup({ looks: [] });
  await assert.rejects(runs.start("me", { ...input, issueKey: "" }), /needs the task key/);
  await assert.rejects(runs.start("me", { ...input, password: "" }), /email and password/);
  await assert.rejects(runs.start("me", { ...input, environment: "prod" }), /not an environment/);
  await assert.rejects(runs.start("me", { ...input, page: "seller" }), /starts with \//);
  await assert.rejects(runs.start("me", { ...input, targets: ["admin"] }), /not something/);
  const report = await runs.start("me", { ...input, issueKey: "", reportOnly: true });
  assert.equal((await settled(runs, report.id)).status, "failed", "no look was prepared here, so this run fails rather than hangs");
});

test("a sign-in that asks for a one-time code waits for it, takes it once, and never keeps it", async () => {
  const { runs, otpSeen, root } = setup({ looks: [result([size("desktop", [])])], otp: true });
  const started = await runs.start("me", input);
  for (let index = 0; index < 100 && !runs.get(started.id)!.awaitingOtp; index += 1) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(runs.get(started.id)!.awaitingOtp, true);
  assert.throws(() => runs.submitOtp(started.id, "12"), /usually 6 digits/);
  runs.submitOtp(started.id, "123 456");
  const done = await settled(runs, started.id);
  assert.equal(done.status, "nothing");
  assert.deepEqual(otpSeen, ["123456"]);
  assert.equal(done.awaitingOtp, false);
  assert.throws(() => runs.submitOtp(started.id, "123456"), /not waiting/);
  const saved = fs.readdirSync(path.join(root, "state", "ui-verify", started.id), { recursive: true }).map(String).filter((name) => /\.(json|md)$/.test(name)).map((name) => fs.readFileSync(path.join(root, "state", "ui-verify", started.id, name), "utf8")).join("\n");
  assert.equal(saved.includes("123456"), false);
});

const gitLog = (dir: string) => sh(dir, "log", "--format=%s", "-3");

test("in the person's own checkout the change is made in place, and can be committed on the branch it is on without being pushed", async () => {
  const { runs, main, remote } = setup({
    looks: [result([size("desktop", [{ rule: "text-cut-off" }])]), result([size("desktop", [])])],
    edit: (repo) => write(path.join(repo, "ui/src/Card.scss"), ".card { width: 100%; }\n"),
  });
  const started = await runs.start("me", { ...input, workspace: "checkout", delivery: "commit", base: "" });
  assert.equal(started.workspace, "checkout");
  assert.equal(started.branch, "master", "it works on the branch the checkout is on");
  const done = await settled(runs, started.id);
  assert.equal(done.status, "committed", done.error + JSON.stringify(done.log.slice(-4)));
  assert.match(gitLog(main), /^PROJ-1: /);
  assert.equal(fs.readFileSync(path.join(main, "ui/src/Card.scss"), "utf8"), ".card { width: 100%; }\n");
  assert.equal(execFileSync("git", ["ls-remote", "--heads", remote], { encoding: "utf8" }).includes("refs/heads/master"), false, "nothing was pushed");
});

test("a checkout with uncommitted work is refused, and a change left uncommitted can be put back without touching anything else", async () => {
  const dirty = setup({ looks: [] });
  write(path.join(dirty.main, "ui/src/mine.js"), "// my work\n");
  await assert.rejects(dirty.runs.start("me", { ...input, workspace: "checkout", delivery: "leave", base: "" }), /uncommitted/);

  const { runs, main } = setup({
    looks: [result([size("desktop", [{ rule: "text-cut-off" }])]), result([size("desktop", [])])],
    edit: (repo) => write(path.join(repo, "ui/src/Card.scss"), ".card { width: 100%; }\n"),
  });
  const done = await settled(runs, (await runs.start("me", { ...input, issueKey: "", workspace: "checkout", delivery: "leave", base: "" })).id);
  assert.equal(done.status, "left", done.error);
  assert.equal(fs.readFileSync(path.join(main, "ui/src/Card.scss"), "utf8"), ".card { width: 100%; }\n");
  assert.match(sh(main, "status", "--porcelain"), /Card\.scss/);
  await runs.discard(done.id);
  assert.equal(fs.readFileSync(path.join(main, "ui/src/Card.scss"), "utf8"), ".card { width: 900px; }\n");
  assert.equal(sh(main, "status", "--porcelain"), "");
});

test("an environment that is only deployed is looked at and reported, never fixed", async () => {
  const { runs, prompts } = setup({ looks: [result([size("desktop", [{ rule: "text-cut-off" }])])] });
  const started = await runs.start("me", { ...input, environment: "staging-deployed", issueKey: "" });
  assert.equal(started.reportOnly, true);
  const done = await settled(runs, started.id);
  assert.equal(done.status, "report", done.error);
  assert.equal(prompts.length, 0);
});

test("any branch can be given unless the policy restricts them, and then only the listed ones", async () => {
  const open = setup({ looks: [result([size("desktop", [])])] });
  const started = await open.runs.start("me", { ...input, base: "feature/ui" });
  assert.equal((await settled(open.runs, started.id)).status, "nothing");
  const restricted = setup({ looks: [], restrict: true });
  await assert.rejects(restricted.runs.start("me", { ...input, base: "master" }), /not a branch a run may use/);
});

test("a run reports its steps, its progress and a timeline of what happened, for the live view", async () => {
  const { runs } = setup({
    looks: [result([size("desktop", [{ rule: "text-cut-off" }])]), result([size("desktop", [])])],
    edit: (repo) => write(path.join(repo, "ui/src/Card.scss"), ".card { width: 100%; }\n"),
  });
  const started = await runs.start("me", { ...input, delivery: "ask" });
  assert.equal(started.steps[0].id, "prepare");
  const done = await settled(runs, started.id);
  assert.equal(done.progress, 100);
  assert.deepEqual(done.steps.map((item) => `${item.id}:${item.status}`), ["prepare:done", "serve:skipped", "before:done", "fix-1:done", "look-1:done"]);
  assert.match(done.steps.find((item) => item.id === "look-1")!.detail!, /1 fixed/);
  const timeline = runs.events(started.id);
  assert.ok(timeline.events.some((event) => event.type === "log" && /Round 1/.test((event as { text: string }).text)));
  assert.equal(runs.events(started.id, timeline.last).events.length, 0, "only what is new is returned");
});

test("a run says at once, before starting anything, that Playwright is missing, and the policy can point at a folder that has it", async () => {
  const { runs, main } = setup({ looks: [] });
  fs.rmSync(path.join(main, "node_modules"), { recursive: true });
  await assert.rejects(runs.start("me", input), /Playwright is not installed in .*policy\.yaml/);
  assert.equal(normalizeUiVerify({ ...rawPolicy, playwright: { path: "/opt/e2e" } })!.playwright.path, "/opt/e2e");
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, playwright: { path: "relative/dir" } }), /absolute/);
  assert.throws(() => normalizeUiVerify({ ...rawPolicy, playwright: {} }), /needs a repository/);
});
