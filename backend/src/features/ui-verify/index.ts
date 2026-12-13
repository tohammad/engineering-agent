import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import net from "node:net";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

import { runFailure } from "../../connectors/engines/cursor-cloud.js";
import type { AgentRunners } from "../../connectors/engines/index.js";
import { childEnvironment } from "../../platform/config/env.js";
import type { UiVerifyPolicy } from "../../platform/policy/ui-verify.js";
import { withUsageContext } from "../../platform/usage/context.js";
import { agentQueue } from "../../platform/work/queue.js";
import { git, gitOrThrow } from "../../platform/workspace/git.js";
import { prepareWorkspace } from "../../platform/workspace/worktrees.js";
import { branchAllowed } from "../../pipeline/delivery/release.js";
import { runCommand } from "../../pipeline/integration/runner.js";
import { eventsFile, readRunEvents, RunEventLog, withRunEvents } from "../../platform/run/events.js";
import { validBranch } from "../../pipeline/intake/target-branch.js";
import type { Application } from "../../types.js";
import { globToRegExp } from "../ui-audit/gates.js";
import { compare, counts, fillTemplate, flatten, notAllowed, passes, redact, verifyReport, type CheckerResult, type Finding, type RoundFact, type VerifyFacts } from "./findings.js";

export type VerifyStatus = "running" | "ready" | "report" | "nothing" | "left" | "committed" | "pushed" | "failed" | "discarded";

/** What happens to the change: wait for approval and open a pull request, open it on its own, commit and push the branch, commit only, or leave it uncommitted. */
export type Delivery = "ask" | "pull-request" | "push" | "commit" | "leave";

/** Where the code is changed: a copy of its own on a new branch, or the person's own checkout on the branch it is on. */
export type Workspace = "worktree" | "checkout";

export interface VerifyStep {
  id: string;
  label: string;
  status: "pending" | "running" | "done" | "failed" | "skipped";
  detail?: string;
  startedAt?: string;
  endedAt?: string;
}

export interface UiVerifyRecord {
  id: string;
  applicationId: string;
  environment: string;
  targets: string[];
  base: string;
  branch: string;
  /** The page to open, as a path on the environment, such as /orders/123#details. */
  page: string;
  /** The story or section to hold the page to: pasted text, or what the tracker said. */
  story: string;
  issueKey?: string;
  /** The run is at the sign-in page and needs a one-time code typed in (multi-factor). */
  awaitingOtp?: boolean;
  workspace: Workspace;
  delivery: Delivery;
  /** In the person's own checkout: the branch each repository was on. */
  branches?: Record<string, string>;
  /** Only look and report; change nothing. */
  reportOnly: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  status: VerifyStatus;
  stage?: string;
  /** The run as a list of steps, for a progress view. */
  steps: VerifyStep[];
  /** 0 to 100. */
  progress: number;
  /** The sizes a live picture of the page is being saved for, once the page is being watched. */
  live?: string[];
  log: string[];
  facts?: VerifyFacts;
  pullRequests?: Array<{ repository: string; url: string; existing?: boolean; manual?: boolean }>;
  error?: string;
}

export interface UiVerifyDeps {
  stateDir: string;
  workspaceRoot: string;
  applications: () => Application[];
  agentFor: (app: Application) => AgentRunners;
  /** The text of a tracker story, when a key is given instead of text. Absent or failing: the key alone is used. */
  fetchStory?: (app: Application, key: string) => Promise<string>;
  openPullRequest?: (app: Application, input: { repository: string; title: string; description: string; source: string; destination: string }) => Promise<{ url: string; existing?: boolean }>;
  newPullRequestUrl?: (app: Application, repository: string, source: string, destination: string) => string;
  run?: typeof runCommand;
  log?: (line: string) => void;
}

export interface StartInput {
  applicationId: string;
  environment: string;
  targets: string[];
  base: string;
  page: string;
  story?: string;
  issueKey?: string;
  /** The account to sign in with. Held in memory for this run only: never saved, never logged, never given to the agent. */
  email: string;
  password: string;
  /** The secret an authenticator app was enrolled with, so the run can make the one-time codes itself. Held in memory only. Optional: without it the run asks for a code when it needs one. */
  totpSecret?: string;
  workspace?: Workspace;
  delivery?: Delivery;
  /** Older form of delivery: true means "pull-request". */
  autoPullRequest?: boolean;
  reportOnly?: boolean;
}

/** The commit (and pull request) title in the application's own convention (conventions.commit_message), such as "{key}: {message}". */
const commitSubject = (app: Application, key: string, message: string) => app.conventions.commitMessage.replaceAll("{key}", key).replaceAll("{message}", message);

/** The first port from the preferred one up that nothing is listening on, so a run never collides with a development server the person already has running. */
async function freePort(preferred: number): Promise<number> {
  for (let port = preferred; port < preferred + 50; port += 1) {
    const free = await new Promise<boolean>((resolve) => {
      const server = net.createServer();
      server.once("error", () => resolve(false));
      server.once("listening", () => server.close(() => resolve(true)));
      server.listen(port);
    });
    if (free) return port;
  }
  throw new Error(`No free port from ${preferred} up. Stop some development servers and run again.`);
}

const here = path.dirname(fileURLToPath(import.meta.url));
const maxFindingsInPrompt = 60;

/**
 * Tests a live page and fixes what is wrong, in a loop. It signs in with an account a person gives for one run, opens the page at several sizes
 * and themes, and writes down what is wrong (errors on the page, content cut off or overlapping, a page that scrolls sideways, low contrast, failed
 * requests). The agent fixes it in a copy of the code, where the interface is served so the browser sees the change, and the page is looked at
 * again, until nothing is an error or the rounds run out. The diff is held to the target's folders on every round whatever the agent did, and the
 * result goes to a pull request into the branch the person chose. The sign-in details exist only in this process, only for the run.
 */
export class UiVerifyRuns {
  private readonly folder: string;
  /** Sign-in details by run, in memory only. */
  private readonly accounts = new Map<string, { email: string; password: string; totpSecret?: string }>();
  /** Where each run's checker is waiting for a typed one-time code. */
  private readonly otpDir = new Map<string, string>();
  /** Each run's timeline of what happened and what the agent did, for the live view. */
  private readonly eventLogs = new Map<string, RunEventLog>();

  constructor(private readonly deps: UiVerifyDeps) {
    this.folder = path.join(deps.stateDir, "ui-verify");
    fs.mkdirSync(this.folder, { recursive: true });
    for (const record of this.list(200)) {
      if (record.status === "running") this.save({ ...record, status: "failed", error: "The server stopped while this was running. Ask again.", updatedAt: new Date().toISOString() });
    }
  }

  private file(id: string) {
    if (!/^[0-9a-f]{12}$/.test(id)) throw new Error("That run is not known.");
    return path.join(this.folder, id, "record.json");
  }

  dir(id: string) {
    this.file(id);
    return path.join(this.folder, id);
  }

  private save(record: UiVerifyRecord) {
    fs.mkdirSync(path.dirname(this.file(record.id)), { recursive: true });
    fs.writeFileSync(this.file(record.id), JSON.stringify(record, null, 1));
    return record;
  }

  get(id: string): UiVerifyRecord | null {
    try {
      return JSON.parse(fs.readFileSync(this.file(id), "utf8")) as UiVerifyRecord;
    } catch {
      return null;
    }
  }

  list(limit = 30, owner?: string): UiVerifyRecord[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.folder).filter((name) => /^[0-9a-f]{12}$/.test(name));
    } catch {
      return [];
    }
    return names.map((name) => this.get(name)).filter((record): record is UiVerifyRecord => Boolean(record)).filter((record) => !owner || String(record.createdBy ?? "").trim().toLowerCase() === owner.trim().toLowerCase()).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit);
  }

  private application(id: string) {
    const app = this.deps.applications().find((item) => item.id === id && item.enabled);
    if (!app) throw new Error(`Application ${id} is not enabled.`);
    if (!app.policy?.uiVerify) throw new Error(`${app.name} has no ui_verify section in its policy.yaml, so its interface cannot be tested and fixed.`);
    return { app, policy: app.policy.uiVerify };
  }

  private note(id: string, line: string, stage?: string) {
    const safe = redact(line, this.secretsOf(id));
    this.deps.log?.(`UI verify ${id}: ${safe}`);
    const record = this.get(id);
    if (record) this.save({ ...record, log: [...record.log, safe].slice(-200), ...(stage ? { stage } : {}), updatedAt: new Date().toISOString() });
    this.eventLog(id).emit({ type: "log", text: safe, level: "info" });
  }

  private eventLog(id: string) {
    let log = this.eventLogs.get(id);
    if (!log) {
      log = new RunEventLog(eventsFile(this.deps.stateDir, `uiverify-${id}`), this.deps.workspaceRoot);
      this.eventLogs.set(id, log);
    }
    return log;
  }

  /** What happened in a run after a sequence number: the steps taken and everything the agent read, edited and ran. */
  events(id: string, after = 0) {
    this.file(id);
    return readRunEvents(this.deps.stateDir, `uiverify-${id}`, after);
  }

  /** Sets one step of the run (adding it if it is new) and moves the progress on. */
  private step(id: string, stepId: string, status: VerifyStep["status"], detail?: string, label?: string) {
    const record = this.get(id);
    if (!record) return;
    const now = new Date().toISOString();
    const steps = [...record.steps];
    let index = steps.findIndex((item) => item.id === stepId);
    if (index < 0) {
      steps.push({ id: stepId, label: label ?? stepId, status: "pending" });
      index = steps.length - 1;
    }
    const before = steps[index];
    steps[index] = { ...before, ...(label ? { label } : {}), status, ...(detail !== undefined ? { detail } : {}), ...(status === "running" && !before.startedAt ? { startedAt: now } : {}), ...(status === "done" || status === "failed" || status === "skipped" ? { endedAt: now } : {}) };
    // The number of steps is not known up front (each fix round adds two), so the bar counts against at least eight and never reaches 100 until the run ends.
    const finished = steps.filter((item) => item.status === "done" || item.status === "skipped").length + steps.filter((item) => item.status === "running").length * 0.5;
    const progress = record.status === "running" ? Math.min(97, Math.round((100 * finished) / Math.max(8, steps.length))) : record.progress;
    this.save({ ...record, steps, progress, updatedAt: now });
  }

  private secretsOf(id: string) {
    const account = this.accounts.get(id);
    return [account?.email, account?.password, account?.totpSecret];
  }

  private fail(id: string, error: unknown) {
    const record = this.get(id);
    this.accounts.delete(id);
    if (!record) return;
    const steps = record.steps.map((item) => (item.status === "running" ? { ...item, status: "failed" as const, endedAt: new Date().toISOString() } : item));
    this.save({ ...record, steps, status: "failed", stage: undefined, error: redact(error instanceof Error ? error.message : String(error), this.secretsOf(id)), updatedAt: new Date().toISOString() });
  }

  async start(by: string, input: StartInput): Promise<UiVerifyRecord> {
    const { app, policy } = this.application(input.applicationId);
    const environment = policy.environments.find((item) => item.id === input.environment);
    if (!environment) throw new Error(`"${input.environment}" is not an environment of ${app.name}. Choose one of: ${policy.environments.map((item) => item.id).join(", ")}.`);
    this.checkPlaywright(app, policy);
    const targets = [...new Set(input.targets)];
    if (targets.length === 0) throw new Error(`Choose what to test: ${policy.targets.map((item) => item.id).join(", ")}.`);
    for (const target of targets) if (!policy.targets.some((item) => item.id === target)) throw new Error(`"${target}" is not something ${app.name} can test. Choose from: ${policy.targets.map((item) => item.id).join(", ")}.`);
    if (policy.targets.filter((target) => targets.includes(target.id) && target.host).length > 1) throw new Error("Choose one app to open. Several apps that a person opens in the browser are tested in separate runs; a micro-frontend that one of them loads can be added to it.");
    const workspace: Workspace = input.workspace === "checkout" ? "checkout" : "worktree";
    const delivery: Delivery = input.delivery ?? (input.autoPullRequest ? "pull-request" : "ask");
    if (!["ask", "pull-request", "push", "commit", "leave"].includes(delivery)) throw new Error(`"${delivery}" is not a way to deliver the change.`);
    // An environment that is only deployed can be looked at, not fixed: nothing the agent changes is in it.
    const reportOnly = input.reportOnly === true || !environment.served;
    const base = input.base.trim().replace(/^(?:refs\/heads\/|origin\/)/, "");
    // A new branch starts from a base, and a pull request goes into one. Committing or pushing the branch the person is on needs neither.
    const needsBase = workspace === "worktree" || delivery === "ask" || delivery === "pull-request";
    if (needsBase || base) {
      if (!base || !validBranch(base)) throw new Error("Choose the branch the pull request goes into.");
      if (policy.restrictBase && !branchAllowed(base, policy.baseBranches)) throw new Error(`${base} is not a branch a run may use. Allowed: ${policy.baseBranches.join(", ")}.`);
    }
    const page = input.page.trim() || "/";
    if (!page.startsWith("/") || /[\s\0]/.test(page)) throw new Error(`The page must be a path on the environment that starts with /, such as /orders/123#details.`);
    if (!input.email.trim() || !input.password) throw new Error("Give the email and password of the account to sign in with.");
    const issueKey = (input.issueKey ?? "").trim().toUpperCase();
    if (issueKey && !/^[A-Z][A-Z0-9]+-\d+$/.test(issueKey)) throw new Error(`"${input.issueKey}" is not a task key. Use the form PROJ-123.`);
    // Every commit starts with the task it is for, so a run that will commit cannot start without one.
    if (!reportOnly && delivery !== "leave" && !issueKey) throw new Error("A run that commits its change needs the task key the commit starts with, for example PROJ-123. Give it, or choose to leave the change uncommitted, or ask for a report only.");
    let branches: Record<string, string> | undefined;
    if (workspace === "checkout" && !reportOnly) {
      // The person's own checkout is changed in place, so it must start clean: what the run does to files outside its folders is undone, which would also undo the person's own edits there.
      branches = {};
      for (const entry of await this.checkouts(app.id, policy.targets.filter((target) => targets.includes(target.id)))) {
        if (!entry.branch) throw new Error(`${entry.repository} is not on a branch (detached HEAD). Check one out first.`);
        if (entry.dirty > 0) throw new Error(`Your checkout of ${entry.repository} has ${entry.dirty} uncommitted ${entry.dirty === 1 ? "change" : "changes"}. Commit or stash them first, so the run's changes are not mixed with yours, or choose a separate copy of the code.`);
        branches[entry.repository] = entry.branch;
      }
    }
    let story = (input.story ?? "").trim();
    if (!story && issueKey && this.deps.fetchStory) story = await this.deps.fetchStory(app, issueKey).catch(() => "");
    const now = new Date().toISOString();
    const id = crypto.randomBytes(6).toString("hex");
    const record = this.save({ id, applicationId: app.id, environment: environment.id, targets, base, branch: branches ? Object.values(branches)[0] : `${policy.branchPrefix}${issueKey ? `${issueKey}-` : ""}${id}`, workspace, delivery, ...(branches ? { branches } : {}), page, story: story.slice(0, 6000), ...(issueKey ? { issueKey } : {}), reportOnly, createdBy: by, createdAt: now, updatedAt: now, status: "running", stage: "Waiting for a free agent slot", progress: 0, steps: [{ id: "prepare", label: workspace === "checkout" ? "Use your checkout" : "Prepare a copy of the code", status: "pending" }, { id: "serve", label: "Start the apps", status: "pending" }, { id: "before", label: "Sign in and look at the page", status: "pending" }], log: [], ...{} });
    this.accounts.set(id, { email: input.email.trim(), password: input.password, ...(input.totpSecret?.trim() ? { totpSecret: input.totpSecret.trim() } : {}) });
    void this.work(id).catch((error) => this.fail(id, error)).finally(() => {
      this.accounts.delete(id);
      this.otpDir.delete(id);
      // The saved session is as good as the password while it lasts, so it does not outlive the run.
      fs.rmSync(path.join(this.dir(id), "session.json"), { force: true });
    });
    return record;
  }

  private root(app: Application, id: string) {
    return path.resolve(this.deps.workspaceRoot, app.isolation.root, `uiverify-${id}`);
  }

  /** Where a repository's code is for this run: its own copy, or the person's checkout. */
  private repoDir(app: Application, root: string, repository: string, workspace: Workspace = "worktree") {
    const repo = app.repositories.find((item) => item.name === repository);
    if (!repo) throw new Error(`${repository} is not a repository of ${app.name}.`);
    return path.join(workspace === "checkout" ? this.deps.workspaceRoot : root, repo.path);
  }

  /** The branch each of the targets' repositories is on in the person's checkout, and how many files are uncommitted. */
  async checkouts(applicationId: string, only?: UiVerifyPolicy["targets"]): Promise<Array<{ repository: string; branch: string; dirty: number }>> {
    const { app, policy } = this.application(applicationId);
    const out: Array<{ repository: string; branch: string; dirty: number }> = [];
    for (const repository of new Set((only ?? policy.targets).map((target) => target.repository))) {
      const dir = this.repoDir(app, "", repository, "checkout");
      const branch = fs.existsSync(dir) ? (await git(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).stdout : "";
      const status = fs.existsSync(dir) ? await git(dir, ["status", "--porcelain"]) : { stdout: "" };
      out.push({ repository, branch: branch === "HEAD" ? "" : branch, dirty: status.stdout.split("\n").filter(Boolean).length });
    }
    return out;
  }

  private async answers(port: number, readyPath: string) {
    try {
      return (await fetch(`http://localhost:${port}${readyPath}`, { signal: AbortSignal.timeout(3000) })).status < 500;
    } catch {
      return false;
    }
  }

  /** Starts a target's development server from the run's copy and waits until it answers. Returns how to stop it. */
  private async serve(id: string, dir: string, target: UiVerifyPolicy["targets"][number], ports: Record<string, number>, environment: UiVerifyPolicy["environments"][number]): Promise<() => void> {
    const spec = target.serve!;
    const env: NodeJS.ProcessEnv = { ...childEnvironment(), PORT: String(ports[target.id]), BROWSER: "none", CI: "", ...Object.fromEntries(Object.entries(spec.env).map(([key, value]) => [key, fillTemplate(value, { env: environment.url, stage: environment.id, urls: environment.urls, ports })])) };
    this.note(id, `Starting ${target.name} from the copy of the code on port ${ports[target.id]}.`, `Starting ${target.name}`);
    const child: ChildProcess = spawn(fillTemplate(spec.commandByEnvironment[environment.id] ?? spec.command, { env: environment.url, stage: environment.id, urls: environment.urls, ports }), { cwd: path.join(dir, spec.cwd), env, shell: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let tail = "";
    const keep = (chunk: Buffer) => (tail = (tail + chunk.toString("utf8")).slice(-3000));
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    let exited = false;
    child.on("exit", () => (exited = true));
    const stop = () => {
      try {
        if (child.pid) process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGTERM");
      } catch {
        // Already gone.
      }
    };
    const deadline = Date.now() + spec.timeoutSeconds * 1000;
    while (Date.now() < deadline && !exited) {
      try {
        const response = await fetch(`http://localhost:${ports[target.id]}${spec.readyPath}`, { signal: AbortSignal.timeout(4000) });
        if (response.status < 500) return stop;
      } catch {
        // Not up yet.
      }
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    stop();
    throw new Error(`${target.name} did not start on port ${ports[target.id]} within ${spec.timeoutSeconds} seconds. ${redact(tail.split("\n").slice(-6).join(" | "), this.secretsOf(id))}`);
  }

  /** The folder whose Playwright the browser check uses: an absolute path from the policy, or a repository's folder. */
  private playwrightFolder(app: Application, root: string, policy: UiVerifyPolicy, workspace: Workspace) {
    const { path: absolute, repository, dir } = policy.playwright;
    return absolute ?? path.join(this.repoDir(app, root, repository!, workspace), dir);
  }

  /** Playwright must be there before anything is started: finding out after the apps are up wastes minutes. */
  private checkPlaywright(app: Application, policy: UiVerifyPolicy) {
    const folder = this.playwrightFolder(app, "", policy, "checkout");
    const need = createRequire(path.join(folder, "package.json"));
    for (const name of ["playwright", "@playwright/test"]) {
      try {
        need.resolve(name);
        return;
      } catch {
        // Try the next one.
      }
    }
    throw new Error(`Playwright is not installed in ${folder}, and the browser check needs it. Install it there (npm install --save-dev playwright), or set ui_verify.playwright.path in policy.yaml to a folder that has it.`);
  }

  /** What the browser check and the live watcher are told: where to open, how to sign in, the sizes and themes, and what to answer from the run's own copy. */
  private checkerConfig(id: string, app: Application, policy: UiVerifyPolicy, record: UiVerifyRecord, root: string, ports: Record<string, number>, outDir: string) {
    const environment = policy.environments.find((item) => item.id === record.environment)!;
    const playwrightDir = this.playwrightFolder(app, root, policy, record.workspace);
    const served = policy.targets.find((target) => record.targets.includes(target.id) && target.host && target.serve && !record.reportOnly);
    const baseUrl = served && ports[served.id] ? `http://localhost:${ports[served.id]}` : environment.url;
    const fill = (value: string) => fillTemplate(value, { env: environment.url, stage: environment.id, urls: environment.urls, ports });
    const rewrites = policy.rewrites.filter((item) => [...item.to.matchAll(/\{port:([a-z][a-z0-9-]*)\}/g)].every((match) => ports[match[1]])).map((item) => ({ from: fill(item.from), to: fill(item.to) }));
    return { baseUrl, pagePath: record.page, login: { ...policy.login, timeoutSeconds: policy.login.timeoutSeconds }, viewports: policy.viewports, themes: policy.themes, rewrites, outDir, playwrightDir, sessionFile: path.join(this.dir(id), "session.json") };
  }

  /**
   * Keeps the page open while the agent works and saves a picture of it every couple of seconds (the first and the last size), for the live view.
   * It uses the session the first look saved. Returns how to stop it; without a session it does nothing.
   */
  private startWatcher(id: string, app: Application, policy: UiVerifyPolicy, record: UiVerifyRecord, root: string, ports: Record<string, number>): () => void {
    if (!fs.existsSync(path.join(this.dir(id), "session.json"))) return () => {};
    const out = path.join(this.dir(id), "live");
    fs.mkdirSync(out, { recursive: true });
    const config = { ...this.checkerConfig(id, app, policy, record, root, ports, out), viewports: [...new Set([policy.viewports[0], policy.viewports[policy.viewports.length - 1]])] };
    const file = path.join(out, "config.json");
    fs.writeFileSync(file, JSON.stringify(config));
    const current = this.get(id);
    if (current) this.save({ ...current, live: config.viewports.map((item) => item.name) });
    const child = spawn("node", [path.join(here, "watcher.mjs"), file], { cwd: config.playwrightDir, env: childEnvironment(), stdio: "ignore" });
    child.on("error", () => {});
    return () => {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    };
  }

  private async look(id: string, app: Application, policy: UiVerifyPolicy, record: UiVerifyRecord, root: string, ports: Record<string, number>, label: string): Promise<{ result: CheckerResult; findings: Finding[]; out: string }> {
    const account = this.accounts.get(id);
    if (!account) throw new Error("The sign-in details are gone (the server restarted). Start the run again.");
    const environment = policy.environments.find((item) => item.id === record.environment)!;
    const out = path.join(this.dir(id), label);
    fs.rmSync(out, { recursive: true, force: true });
    fs.mkdirSync(out, { recursive: true });
    this.otpDir.set(id, out);
    const config = this.checkerConfig(id, app, policy, record, root, ports, out);
    const playwrightDir = config.playwrightDir;
    const configFile = path.join(out, "config.json");
    fs.writeFileSync(configFile, JSON.stringify(config, null, 1));
    // The details travel in the environment of the checker alone, so they are not in a file or in a list of processes.
    const run = this.deps.run ?? runCommand;
    const outcome = await run(`node "${path.join(here, "checker.mjs")}" "${configFile}"`, { cwd: playwrightDir, env: { ...childEnvironment(), UI_VERIFY_EMAIL: account.email, UI_VERIFY_PASSWORD: account.password, ...(account.totpSecret ? { UI_VERIFY_TOTP_SECRET: account.totpSecret } : {}) }, timeoutMs: 15 * 60_000, onLine: (text) => text.split("\n").filter(Boolean).forEach((line) => (line === "NEED_OTP" ? this.askForOtp(id) : this.note(id, line))) });
    this.otpDir.delete(id);
    this.setAwaitingOtp(id, false);
    fs.rmSync(configFile, { force: true });
    let result: CheckerResult;
    try {
      result = JSON.parse(fs.readFileSync(path.join(out, "result.json"), "utf8")) as CheckerResult;
    } catch {
      throw new Error(`The browser check produced no result (${outcome.timedOut ? "it timed out" : `exit ${outcome.exitCode}`}). ${redact(outcome.tail.split("\n").slice(-5).join(" | "), this.secretsOf(id))}`);
    }
    return { result, findings: flatten(result), out };
  }

  private setAwaitingOtp(id: string, waiting: boolean) {
    const record = this.get(id);
    if (record && Boolean(record.awaitingOtp) !== waiting) this.save({ ...record, awaitingOtp: waiting, ...(waiting ? { stage: "Waiting for the one-time code" } : {}), updatedAt: new Date().toISOString() });
  }

  private askForOtp(id: string) {
    this.note(id, "The sign-in asks for a one-time code. Type it in the console.", "Waiting for the one-time code");
    this.setAwaitingOtp(id, true);
  }

  /** The one-time code for a run that is waiting for it. It is handed to the browser check through a file that is read once and removed, and is never logged or kept. */
  submitOtp(id: string, code: string) {
    const record = this.get(id);
    if (!record || record.status !== "running" || !record.awaitingOtp) throw new Error("This run is not waiting for a one-time code.");
    const clean = code.replace(/\s/g, "");
    if (!/^[0-9A-Za-z]{4,10}$/.test(clean)) throw new Error("The code is usually 6 digits.");
    const dir = this.otpDir.get(id);
    if (!dir) throw new Error("This run is not waiting for a one-time code.");
    fs.writeFileSync(path.join(dir, "otp.txt"), clean);
    this.setAwaitingOtp(id, false);
    this.note(id, "The one-time code was sent.");
    return this.get(id)!;
  }

  private async changed(dir: string): Promise<Array<{ path: string; status: string }>> {
    const status = await git(dir, ["status", "--porcelain", "--untracked-files=all"]);
    // git() trims its output, which can remove the leading space of the first line, so the status and the path are read by shape, not by column.
    return status.stdout
      .split("\n")
      .map((line) => /^\s*([MADRCU?!]{1,2})\s+(.+)$/.exec(line))
      .filter((match): match is RegExpExecArray => Boolean(match))
      .map((match) => ({ status: match[1], path: match[2].replace(/^"|"$/g, "") }));
  }

  /** Puts back whatever the agent changed that it may not: outside the target's folder, denied, a package or a test. */
  private async enforce(dirs: Map<string, { dir: string; roots: string[] }>, policy: UiVerifyPolicy, reverted: string[]) {
    const deny = policy.deny.map(globToRegExp);
    for (const [repository, { dir, roots }] of dirs) {
      for (const file of await this.changed(dir)) {
        const inside = roots.some((root) => root === "." || file.path === root || file.path.startsWith(`${root}/`));
        if (inside && !notAllowed(file.path, deny)) continue;
        reverted.push(`${repository}/${file.path}`);
        if (file.status === "??" || file.status === "A") fs.rmSync(path.join(dir, file.path), { recursive: true, force: true });
        else await git(dir, ["checkout", "HEAD", "--", file.path]);
      }
    }
  }

  private async work(id: string) {
    const record = this.get(id)!;
    const { app, policy } = this.application(record.applicationId);
    const root = this.root(app, id);
    const targets = policy.targets.filter((target) => record.targets.includes(target.id));
    const repositories = [...new Set([...targets.map((target) => target.repository), ...(policy.playwright.repository ? [policy.playwright.repository] : [])])];
    const environment = policy.environments.find((item) => item.id === record.environment)!;
    this.step(id, "prepare", "running");
    if (record.workspace === "checkout") this.note(id, `Working directly in your checkout (${Object.entries(record.branches ?? {}).map(([repository, branch]) => `${repository} on ${branch}`).join(", ") || "report only"}).`, "Starting");
    else {
      this.note(id, "Preparing a copy of the code.", "Preparing a copy of the code");
      await prepareWorkspace({ app: { repositories: app.repositories.map((repo) => ({ ...repo, baseBranch: record.base })) }, workspaceRoot: this.deps.workspaceRoot, root, repositories, branch: record.branch, base: record.base, ready: [], log: (line) => this.note(id, line) });
    }
    this.step(id, "prepare", "done", record.workspace === "checkout" ? "Working in your own checkout" : `Branch ${record.branch}`);
    const dirs = new Map<string, { dir: string; roots: string[] }>();
    for (const repository of repositories) dirs.set(repository, { dir: this.repoDir(app, root, repository, record.workspace), roots: targets.filter((target) => target.repository === repository).map((target) => target.uiRoot) });

    const stops: Array<() => void> = [];
    const ports: Record<string, number> = {};
    const reused = new Set<string>();
    const serving = !record.reportOnly && targets.some((target) => target.serve);
    this.step(id, "serve", serving ? "running" : "skipped", serving ? undefined : record.reportOnly ? "Looking at what is deployed" : "Nothing to start");
    if (!record.reportOnly) {
        for (const target of targets) {
          if (!target.serve) continue;
          // In the person's own checkout, a server they already run on that port serves this same code and reloads when it changes, so it is used as it is.
          if (record.workspace === "checkout" && (await this.answers(target.serve.port, target.serve.readyPath))) {
            ports[target.id] = target.serve.port;
            reused.add(target.id);
            this.note(id, `Using your running ${target.name} on port ${target.serve.port}. It must be the one that serves this checkout against ${environment.label}.`);
            continue;
          }
          ports[target.id] = await freePort(target.serve.port);
          if (environment.fixedPorts && ports[target.id] !== target.serve.port) throw new Error(`Port ${target.serve.port} is in use, probably by your own development server of ${target.name}. ${environment.label}'s backend only accepts requests from that address, so the run must use it: stop your server on ${target.serve.port} and start the run again.`);
        }
      }
    const facts: VerifyFacts = { id, applicationName: app.name, environment: environment.label, page: record.page, story: record.story, base: record.base, branch: record.branch, targets: targets.map((target) => target.name), rounds: [], before: [], after: [], files: [], reverted: [], checks: [], pictures: [], stoppedBecause: "clean" };
    const finish = (status: VerifyStatus) => {
      fs.writeFileSync(path.join(this.dir(id), "REPORT.md"), verifyReport(facts));
      const now = this.get(id)!;
      return this.save({ ...now, status, stage: undefined, facts, steps: now.steps.map((item) => (item.status === "pending" ? { ...item, status: "skipped" as const } : item)), progress: status === "running" ? now.progress : 100, updatedAt: new Date().toISOString() });
    };
    let stopWatching: () => void = () => {};
    try {
      // A target without a development server is tested where it is already deployed, so the agent's changes would not show. That is said once, up front.
      for (const target of targets) if (!target.serve) this.note(id, `${target.name} has no development server in the policy, so it is tested where it is deployed and a fix cannot be seen until it is deployed.`);
      if (!record.reportOnly) for (const target of targets) if (target.serve && !reused.has(target.id)) stops.push(await this.serve(id, dirs.get(target.repository)!.dir, target, ports, environment));

      if (serving) this.step(id, "serve", "done", targets.filter((target) => target.serve).map((target) => `${target.name} on ${ports[target.id]}${reused.has(target.id) ? " (yours)" : ""}`).join(", "));
      const baseline = await this.checks(id, policy, dirs);
      let session: { worker: AgentRunners; agentId: string } | undefined;
      const ask = async (prompt: string, title: string) => {
        const agent = this.deps.agentFor(app);
        if (!agent.inWorkspace) throw new Error("This agent cannot work in another folder, so a run cannot be made safely.");
        const worker = session?.worker ?? agent.inWorkspace(record.workspace === "checkout" ? this.deps.workspaceRoot : root, []);
        return agentQueue.run(
          { id: `uiverify:${id}`, kind: "audit", title, owner: record.createdBy },
          () =>
            withRunEvents(this.eventLog(id), () => withUsageContext({ runKey: `uiverify:${id}`, applicationId: app.id }, async () => {
              const launched = session ? await worker.followUp(session.agentId, prompt, "development") : await worker.launch(app, prompt, "development");
              session = { worker, agentId: launched.agentId };
              const snapshot = await worker.waitForRun(launched.agentId, launched.runId);
              if (snapshot.status !== "FINISHED") throw new Error(runFailure(snapshot, launched.agentId));
              return (snapshot.result ?? "").trim();
            })),
          (position) => this.note(id, `Waiting for a free agent slot (${position} ahead).`)
        );
      };

      this.note(id, "Signing in and looking at the page.", "Looking at the page (before)");
      this.step(id, "before", "running");
      let current = await this.look(id, app, policy, record, root, ports, "round-0");
      if (current.result.fatal && !current.result.signedIn) {
        this.step(id, "before", "failed", current.result.fatal);
        facts.fatal = current.result.fatal;
        facts.stoppedBecause = "sign-in";
        finish("failed");
        this.note(id, current.result.fatal);
        return;
      }
      this.step(id, "before", "done", `${counts(current.findings).errors} errors, ${counts(current.findings).warnings} warnings`);
      facts.before = current.findings;
      facts.after = current.findings;
      facts.pictures = current.result.sizes.map((size) => ({ name: `${size.viewport} ${size.theme}`, before: `round-0/${size.picture}` }));
      this.save({ ...this.get(id)!, facts });
      if (passes(current.findings)) {
        this.note(id, `Nothing is wrong: ${counts(current.findings).warnings} warnings, no errors.`);
        facts.stoppedBecause = "nothing";
        finish("nothing");
        return;
      }
      if (record.reportOnly) {
        facts.stoppedBecause = "report";
        finish("report");
        return;
      }

      // From here a picture of the page is saved every couple of seconds, so a person can watch it change while the agent works.
      stopWatching = this.startWatcher(id, app, policy, record, root, ports);
      let previous = current.findings;
      let stuck = 0;
      for (let round = 1; round <= policy.fixRounds; round += 1) {
        this.note(id, `${counts(previous).errors} errors on the page. Asking the agent to fix them (round ${round} of ${policy.fixRounds}).`, `The agent is fixing round ${round}`);
        this.step(id, `fix-${round}`, "running", `${counts(previous).errors} errors to fix`, round === 1 ? "The agent fixes the page" : `The agent fixes what is left (round ${round})`);
        const said = await ask(round === 1 ? this.firstPrompt(record, policy, targets, previous, current.out, dirs) : this.nextPrompt(round, previous, current.out), `UI verify: ${record.page} (round ${round})`);
        this.step(id, `fix-${round}`, "done", said ? said.slice(0, 160) : undefined);
        await this.enforce(dirs, policy, facts.reverted);
        let files = 0;
        for (const { dir } of dirs.values()) files += (await this.changed(dir)).length;
        if (files > policy.maxFiles) throw new Error(`The agent changed ${files} files, more than the ${policy.maxFiles} a run may. That is a sign it went wrong, so nothing was kept for review. Narrow the page or the story and run again.`);
        // A development server picks up the change itself; the page is looked at again once it has had a moment to rebuild.
        await new Promise((resolve) => setTimeout(resolve, 6000));
        this.step(id, `look-${round}`, "running", undefined, `Look at the page again (round ${round})`);
        current = await this.look(id, app, policy, record, root, ports, `round-${round}`);
        const delta = compare(previous, current.findings);
        this.step(id, `look-${round}`, "done", `${delta.fixed.length} fixed, ${delta.introduced.length} new, ${counts(current.findings).errors} errors left`);
        const after = counts(current.findings);
        const fact: RoundFact = { number: round, errors: after.errors, warnings: after.warnings, fixed: delta.fixed.length, introduced: delta.introduced.length, files, ...(said ? { said: said.slice(0, 400) } : {}) };
        facts.rounds.push(fact);
        facts.after = current.findings;
        facts.pictures = current.result.sizes.map((size, index) => ({ name: `${size.viewport} ${size.theme}`, before: facts.pictures[index]?.before, after: `round-${round}/${size.picture}` }));
        this.save({ ...this.get(id)!, facts });
        this.note(id, `Round ${round}: ${delta.fixed.length} fixed, ${delta.introduced.length} new, ${after.errors} errors left.`);
        previous = current.findings;
        if (passes(current.findings)) break;
        stuck = delta.fixed.length === 0 ? stuck + 1 : 0;
        if (stuck >= 2) {
          facts.stoppedBecause = "stuck";
          break;
        }
        if (round === policy.fixRounds) facts.stoppedBecause = "rounds";
      }
      if (passes(facts.after)) facts.stoppedBecause = "clean";

      stopWatching();
      for (const [repository, { dir }] of dirs) for (const file of await this.changed(dir)) facts.files.push({ repository, path: file.path, status: file.status });
      if (policy.checks.length) this.step(id, "checks", "running", undefined, "Run the checks");
      const after = await this.checks(id, policy, dirs);
      if (policy.checks.length) this.step(id, "checks", "done", after.map((check) => `${check.label} ${check.passed ? "passed" : "failed"}`).join(", "));
      facts.checks = after.map((check) => ({ label: check.label, before: baseline.find((item) => item.id === check.id)?.passed ? "passed" : "failed", after: check.passed ? "passed" : "failed" }));
      const good = passes(facts.after) && facts.checks.every((check) => check.after === "passed" || check.before === "failed");
      const status: VerifyStatus = facts.files.length === 0 ? "nothing" : record.delivery === "leave" ? "left" : "ready";
      // A change that will be delivered on its own stays "running" until it is, so it is not offered for approval in the meantime.
      const delivering = status === "ready" && record.delivery !== "ask" && good;
      const saved = finish(delivering ? "running" : status);
      if (delivering) this.step(id, "deliver", "running", undefined, { "pull-request": "Push and open the pull request", push: "Commit and push", commit: "Commit", ask: "Deliver", leave: "Leave the change" }[record.delivery]);
      if (status === "left") this.note(id, `The change is left uncommitted in ${record.workspace === "checkout" ? "your checkout" : root}.`);
      else if (delivering) {
        this.note(id, "The page is clean and the checks pass. Delivering the change.", "Delivering the change");
        try {
          await this.deliver(saved.id, record.createdBy);
          this.step(id, "deliver", "done");
          this.save({ ...this.get(id)!, progress: 100 });
        } catch (error) {
          this.step(id, "deliver", "failed", error instanceof Error ? error.message.slice(0, 200) : undefined);
          // Whatever went wrong, the change is still there: it goes back to waiting for a person.
          this.save({ ...this.get(id)!, status: "ready", stage: undefined, error: redact(error instanceof Error ? error.message : String(error), this.secretsOf(id)), updatedAt: new Date().toISOString() });
        }
      } else if (status === "ready") this.note(id, record.delivery === "ask" || record.delivery === "pull-request" ? "Ready for review. Approve to push and open the pull request." : "Ready for review: the page or a check is not clean. Approve to deliver it anyway.");
    } finally {
      stopWatching();
      for (const stop of stops) stop();
    }
  }

  private async checks(id: string, policy: UiVerifyPolicy, dirs: Map<string, { dir: string; roots: string[] }>) {
    const run = this.deps.run ?? runCommand;
    const results: Array<{ id: string; label: string; passed: boolean; tail: string }> = [];
    for (const check of policy.checks) {
      const entry = dirs.get(check.repository);
      if (!entry) continue;
      this.note(id, `Running ${check.label}.`, `Running ${check.label}`);
      const outcome = await run(check.command, { cwd: path.join(entry.dir, check.cwd), env: childEnvironment(), timeoutMs: check.timeoutMinutes * 60_000 });
      results.push({ id: check.id, label: check.label, passed: outcome.exitCode === 0 && !outcome.timedOut, tail: outcome.tail.slice(-2000) });
    }
    return results;
  }

  private firstPrompt(record: UiVerifyRecord, policy: UiVerifyPolicy, targets: UiVerifyPolicy["targets"], findings: Finding[], pictures: string, dirs: Map<string, { dir: string; roots: string[] }>) {
    return [
      `You are fixing the user interface of a live page so it is correct, easy to use, and works at every screen size and in every theme.`,
      "",
      `Page: ${record.page} on ${record.environment}.`,
      ...(record.story ? ["", "What this page or section is meant to do (the story):", record.story, ""] : []),
      `Where the code is. Change only files under these folders:`,
      ...targets.map((target) => `- ${target.name}: ${path.join(dirs.get(target.repository)!.dir, target.uiRoot)}`),
      ...(policy.deny.length ? ["", `Never change: ${policy.deny.join(", ")}.`] : []),
      "Never change package.json, lockfiles, tests, or build configuration. Do not change what the application does; fix how it looks and fits. Prefer the design system's tokens and the layout rules the code already uses over new fixed sizes.",
      "",
      `A browser signed in to the page and looked at it. The pictures are in ${pictures} (one PNG per size and theme, named like desktop-1440-light.png). Open them and look: judge the layout, spacing, alignment, readability and whether the page matches the story, not only the list below.`,
      "",
      "What the checks found (errors must be fixed; warnings only if easy and safe):",
      ...findings.filter((item) => item.severity === "error").slice(0, maxFindingsInPrompt).map((item) => `- [${item.rule}] ${item.viewport}/${item.theme} ${item.selector || "page"}: ${item.message}${item.text ? ` ("${item.text}")` : ""}`),
      ...findings.filter((item) => item.severity === "warning").slice(0, 15).map((item) => `- (warning) [${item.rule}] ${item.viewport}/${item.theme} ${item.selector || "page"}: ${item.message}`),
      "",
      "Fix the cause, not the symptom: for content that is cut off or overlaps, change the layout so it fits (wrap, grid, min-width: 0, container queries); do not hide it. A request that failed or a console error may come from the code you can see, or from the server; fix only what is in this code and say what is not.",
      "A dev server is running with your changes, and the page will be looked at again after you finish. Do not commit or push. Reply in a few plain words: what you changed and what you could not fix.",
    ].join("\n");
  }

  private nextPrompt(round: number, findings: Finding[], pictures: string) {
    return [
      `Round ${round}. The page was looked at again after your last change. New pictures are in ${pictures}; open them.`,
      "These errors remain, or are new (a fix may have broken something else):",
      ...findings.filter((item) => item.severity === "error").slice(0, maxFindingsInPrompt).map((item) => `- [${item.rule}] ${item.viewport}/${item.theme} ${item.selector || "page"}: ${item.message}${item.text ? ` ("${item.text}")` : ""}`),
      "",
      "Same rules as before. If a fix made something else worse, undo or adjust it. Do not commit or push. Reply in a few plain words: what you changed.",
    ].join("\n");
  }

  report(id: string): string | null {
    try {
      return fs.readFileSync(path.join(this.dir(id), "REPORT.md"), "utf8");
    } catch {
      return null;
    }
  }

  /** A picture of a round, for the console. Only a file the checker made in this run's own folder. */
  picture(id: string, round: string, file: string): string | null {
    if (!/^(round-\d+|live)$/.test(round) || !/^[a-z0-9-]+\.png$/.test(file)) return null;
    const full = path.join(this.dir(id), round, file);
    return fs.existsSync(full) ? full : null;
  }

  async diff(id: string): Promise<string> {
    const record = this.get(id);
    if (!record) throw new Error("That run is not known.");
    const { app, policy } = this.application(record.applicationId);
    const root = this.root(app, id);
    const parts: string[] = [];
    for (const repository of new Set(policy.targets.filter((target) => record.targets.includes(target.id)).map((target) => target.repository))) {
      const dir = this.repoDir(app, root, repository, record.workspace);
      if (!fs.existsSync(dir)) continue;
      await git(dir, ["add", "-N", "."]);
      const result = await git(dir, ["diff", "--stat", "--patch", "HEAD"]);
      if (result.stdout) parts.push(`# ${repository}\n${result.stdout}`);
    }
    return parts.join("\n\n");
  }

  /**
   * Delivers the change the way the run was asked to: commit it, push the branch, or open a pull request into the chosen branch, for each
   * repository that changed. A run with its own copy pushes its own new branch; a run in the person's checkout commits on the branch it is on.
   */
  async publish(id: string, by: string): Promise<UiVerifyRecord> {
    const record = this.get(id);
    if (!record) throw new Error("That run is not known.");
    if (record.status !== "ready") throw new Error(`This run is ${record.status}, so there is nothing to deliver.`);
    return this.deliver(id, by);
  }

  private async deliver(id: string, by: string): Promise<UiVerifyRecord> {
    const record = this.get(id)!;
    const { app, policy } = this.application(record.applicationId);
    const mode = record.delivery === "ask" || record.delivery === "leave" ? "pull-request" : record.delivery;
    if (!record.issueKey) throw new Error("This run has no task key, and every commit starts with one.");
    if (record.workspace === "worktree" && (record.branch === record.base || !record.branch.startsWith(policy.branchPrefix))) throw new Error("Only the run's own branch can be pushed, never the branch it started from.");
    const root = this.root(app, id);
    const dirs = new Map<string, { dir: string; roots: string[] }>();
    for (const target of policy.targets.filter((item) => record.targets.includes(item.id))) dirs.set(target.repository, { dir: this.repoDir(app, root, target.repository, record.workspace), roots: [...(dirs.get(target.repository)?.roots ?? []), target.uiRoot] });
    // The diff is held to the same rules once more, in case anything was edited between the run and the approval.
    const stray: string[] = [];
    await this.enforce(dirs, policy, stray);
    const facts = record.facts!;
    const subject = `Fix UI of ${record.page.split("#")[0].slice(0, 60)} on ${facts.environment}`;
    const pullRequests: NonNullable<UiVerifyRecord["pullRequests"]> = [];
    for (const [repository, { dir }] of dirs) {
      if ((await this.changed(dir)).length === 0) continue;
      const branch = record.workspace === "checkout" ? (await gitOrThrow(dir, ["rev-parse", "--abbrev-ref", "HEAD"], "Reading the branch")) : record.branch;
      if (record.workspace === "checkout" && record.branches?.[repository] && record.branches[repository] !== branch) throw new Error(`${repository} is on ${branch} now, not ${record.branches[repository]} where the run started. Nothing was committed.`);
      if (mode === "pull-request" && branch === record.base) throw new Error(`${repository} is on ${record.base}, the branch the pull request would go into. Choose to commit or push instead, or run from another branch.`);
      if (record.workspace === "worktree" && mode !== "commit") {
        const exists = await git(dir, ["ls-remote", "--exit-code", "--heads", "origin", `refs/heads/${branch}`]);
        if (exists.code === 0) throw new Error(`${branch} already exists on ${repository}'s remote. Nothing was pushed.`);
      }
      await gitOrThrow(dir, ["add", "-A"], "Staging");
      await gitOrThrow(dir, ["commit", "-m", `${commitSubject(app, record.issueKey, subject)}\n\nUI verify run ${id}, started by ${record.createdBy}${by !== record.createdBy ? `, approved by ${by}` : ""}.\nTested ${facts.page} on ${facts.environment} at ${policy.viewports.map((item) => item.name).join(", ")}. Errors ${counts(facts.before).errors} before, ${counts(facts.after).errors} after.`], "Committing");
      if (mode === "commit") continue;
      // A plain push: if the remote has moved on, it is refused rather than overwritten.
      await gitOrThrow(dir, ["push", "origin", `HEAD:refs/heads/${branch}`], `Pushing ${branch}`);
      if (mode !== "pull-request") continue;
      let pullRequest: { url: string; existing?: boolean; manual?: boolean } | undefined;
      try {
        if (this.deps.openPullRequest) pullRequest = await this.deps.openPullRequest(app, { repository, title: commitSubject(app, record.issueKey, subject), description: this.report(id) ?? "", source: branch, destination: record.base });
      } catch (error) {
        this.deps.log?.(`UI verify ${id}: could not open the pull request for ${repository}: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (!pullRequest && this.deps.newPullRequestUrl) pullRequest = { url: this.deps.newPullRequestUrl(app, repository, branch, record.base), manual: true };
      if (pullRequest) pullRequests.push({ repository, ...pullRequest });
    }
    return this.save({ ...this.get(id)!, status: mode === "commit" ? "committed" : "pushed", stage: undefined, error: undefined, pullRequests, updatedAt: new Date().toISOString() });
  }

  /** Throws the run's change away. A separate copy is removed with its branch; in the person's checkout, only the files the run changed are put back. */
  async discard(id: string): Promise<UiVerifyRecord> {
    const record = this.get(id);
    if (!record) throw new Error("That run is not known.");
    if (["pushed", "committed", "running"].includes(record.status)) throw new Error(`This run is ${record.status}, so it cannot be discarded.`);
    const { app, policy } = this.application(record.applicationId);
    const root = this.root(app, id);
    if (record.workspace === "checkout") {
      for (const file of record.facts?.files ?? []) {
        const dir = this.repoDir(app, root, file.repository, "checkout");
        if (file.status === "??" || file.status === "A") fs.rmSync(path.join(dir, file.path), { recursive: true, force: true });
        else await git(dir, ["checkout", "HEAD", "--", file.path]);
      }
      return this.save({ ...record, status: "discarded", updatedAt: new Date().toISOString() });
    }
    for (const repository of new Set([...policy.targets.map((target) => target.repository), ...(policy.playwright.repository ? [policy.playwright.repository] : [])])) {
      const repo = app.repositories.find((item) => item.name === repository);
      if (!repo) continue;
      const main = path.join(this.deps.workspaceRoot, repo.path);
      const dir = path.join(root, repo.path);
      if (fs.existsSync(dir)) await git(main, ["worktree", "remove", "--force", dir]);
      await git(main, ["branch", "-D", record.branch]);
    }
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // Already gone.
    }
    return this.save({ ...record, status: "discarded", updatedAt: new Date().toISOString() });
  }
}
