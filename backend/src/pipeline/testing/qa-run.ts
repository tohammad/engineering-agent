import crypto from "node:crypto";
import { triageFailure, triageSummary, type FailureKind, type Triage } from "./triage.js";
import fs from "node:fs";
import path from "node:path";

import { childEnvironment } from "../../platform/config/env.js";
import type { QaEnvironment } from "../../platform/policy/qa.js";
import type { Application, IntegrationAttempt, IntegrationSuite, TestPlan } from "../../types.js";
import { IntegrationRunner, runIntegrationSuites } from "../integration/runner.js";
import { withLock } from "../integration/stack-lock.js";
import { caseResults } from "./results.js";
import { buildTestRun, saveTestRun, type TestRunRecord } from "./store.js";

const issueKey = /^[A-Z][A-Z0-9_]*-\d+$/;
const ansi = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Where the sign-in block markers of one person's runs in one environment are kept, so people never block each other. */
export function blockDir(stateDir: string, userId: string, environmentId: string) {
  return path.join(stateDir, "qa-blocks", crypto.createHash("sha256").update(userId.toLowerCase()).digest("hex").slice(0, 16), environmentId);
}

export interface Block {
  role: string;
  reason: string;
  at: string;
}

/** The roles whose sign-in failed and are stopped until the account is fixed. The test project writes one marker file per role. */
export function readBlocks(dir: string): Block[] {
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const role = /^\.login-failed-(.+)\.json$/.exec(name)?.[1];
    if (!role) return [];
    try {
      const marker = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8")) as { reason?: string; at?: string };
      return [{ role, reason: String(marker.reason ?? "the sign-in failed"), at: String(marker.at ?? "") }];
    } catch {
      return [{ role, reason: "the sign-in failed", at: "" }];
    }
  });
}

/** Lifts the stop on a role (or on all), after the account has been fixed. */
export function clearBlocks(dir: string, role?: string) {
  for (const block of readBlocks(dir)) if (!role || block.role === role) fs.rmSync(path.join(dir, `.login-failed-${block.role}.json`), { force: true });
}

/** The suite's command, run for these roles only (the Playwright projects), and for one story when asked: tests carry the story key in their title. */
export function qaCommand(base: string, roles: string[], storyKey?: string): string {
  for (const role of roles) if (!/^[a-z][a-z0-9]{0,20}$/.test(role)) throw new Error(`"${role}" is not a role.`);
  if (storyKey && !issueKey.test(storyKey)) throw new Error(`"${storyKey}" is not a story key.`);
  const withoutProjects = base.replace(/\s--project[= ]\S+/g, "");
  return `${withoutProjects}${roles.map((role) => ` --project=${role}`).join("")}${storyKey ? ` --grep=${storyKey}` : ""}`;
}

export interface QaSuiteInput {
  base: IntegrationSuite;
  environment: QaEnvironment;
  roles: string[];
  credentials: Record<string, { email: string; password: string; totpSecret?: string }>;
  storyKey?: string;
  blocks: string;
}

/**
 * The suite for one run: the application's own suite (folder, setup, time limit), with this environment's addresses, this person's
 * accounts, and the one API host a login may go to. Nothing from the suite's own logins is kept, and nothing is shared with the agent.
 */
export function qaSuite(input: QaSuiteInput): IntegrationSuite {
  const { base, environment, roles, credentials } = input;
  const mine: Record<string, string> = { E2E_ALLOWED_API_HOSTS: environment.apiHosts.join(","), E2E_STATE_DIR: input.blocks };
  for (const role of environment.roles.filter((item) => roles.includes(item.id))) {
    const prefix = role.id.toUpperCase();
    const account = credentials[role.id];
    if (!account) throw new Error(`There is no account for ${role.label}.`);
    mine[`${prefix}_URL`] = role.url;
    mine[`${prefix}_EMAIL`] = account.email;
    mine[`${prefix}_PASSWORD`] = account.password;
    // For an account that asks for a one-time code: the suite makes the codes itself from this.
    if (account.totpSecret) mine[`${prefix}_TOTP_SECRET`] = account.totpSecret;
  }
  // The suite's other variables stay; its own addresses, logins and guard settings do not.
  const roleUrls = new Set(environment.roles.map((role) => `${role.id.toUpperCase()}_URL`));
  const kept = Object.fromEntries(Object.entries(base.env).filter(([name]) => !roleUrls.has(name) && !/_(EMAIL|PASSWORD|TOTP_SECRET)$/.test(name) && !name.startsWith("E2E_")));
  const { when, related, services, guard, tier, optional, teardown, ...rest } = base;
  void [when, related, services, guard, tier, optional, teardown];
  return { ...rest, name: `qa-${environment.id}`, command: qaCommand(base.command, roles, input.storyKey), env: { ...kept, ...mine }, teardown: [] };
}

export interface QaTest {
  title: string;
  status: "passed" | "failed";
  message?: string;
  /** A first guess at why a failed test failed. A hint to start from, not a verdict. */
  triage?: Triage;
}

export interface QaRunView {
  id: string;
  userId: string;
  applicationId: string;
  environmentId: string;
  environmentName: string;
  storyKey?: string;
  scope: "story" | "all";
  roles: string[];
  status: "running" | "passed" | "failed" | "error" | "blocked" | "no_tests";
  startedAt: string;
  finishedAt?: string;
  durationMs?: number;
  totals?: { passed: number; failed: number; skipped: number };
  tests: QaTest[];
  /** The failed tests grouped by likely cause. */
  causes?: Array<{ kind: FailureKind; count: number }>;
  /** Why it did not pass, in a sentence, when there is one. */
  message?: string;
  blocked?: Block[];
  /** The last lines of what the tests printed, live. Never contains the accounts: they are not printed. */
  output: string[];
  /** The saved test result, when the run was for a story. */
  recordId?: string;
  /** Whether the result was posted on the Jira story, when the person asked for that. */
  jira?: { posted: boolean; message?: string };
}

export interface QaStart {
  userId: string;
  application: Application;
  environment: QaEnvironment;
  roles: string[];
  credentials: Record<string, { email: string; password: string }>;
  storyKey?: string;
  storySummary?: string;
  /** The story's designed test cases, so the result is recorded per case, the way the pipeline records it. */
  plan?: TestPlan;
  /** Tell the Jira story how it went. Only when the person asked. */
  postToJira?: boolean;
}

export interface QaDeps {
  stateDir: string;
  workspaceRoot: string;
  productName: string;
  run?: IntegrationRunner;
  log?: (line: string) => void;
  /** Posts a saved result on the story in the tracker. */
  announce?: (record: TestRunRecord, request: QaStart) => Promise<void>;
}

/** Runs browser tests for people from the console, one run at a time per environment, and keeps what they did. */
export class QaRuns {
  private readonly runs = new Map<string, QaRunView>();
  private readonly file: string;

  constructor(private readonly deps: QaDeps) {
    this.file = path.join(deps.stateDir, "qa-runs.json");
    try {
      for (const run of JSON.parse(fs.readFileSync(this.file, "utf8")) as QaRunView[]) this.runs.set(run.id, run.status === "running" ? { ...run, status: "error", message: "The server restarted while this was running." } : run);
    } catch {
      // No history yet.
    }
  }

  list(userId?: string, limit = 30): QaRunView[] {
    return [...this.runs.values()].filter((run) => !userId || run.userId === userId).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, limit);
  }

  get(id: string): QaRunView | undefined {
    return this.runs.get(id);
  }

  private save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.list(undefined, 60)), { mode: 0o600 });
    } catch {
      // The list stays in memory.
    }
  }

  /** Starts a run and returns at once with its id; the work goes on, and `get` shows how far it is. */
  start(request: QaStart): QaRunView {
    const { application, environment, roles } = request;
    const base = application.integration.suites.find((suite) => suite.name === environment.suite);
    if (!base) throw new Error(`The suite "${environment.suite}" that ${environment.name} runs is not in ${application.name}'s integration_testing.suites.`);
    if (roles.length === 0) throw new Error("Pick who to sign in as.");
    const blocks = blockDir(this.deps.stateDir, request.userId, environment.id);
    const stopped = readBlocks(blocks).filter((block) => roles.includes(block.role));
    if (stopped.length > 0) throw new Error(`Signing in as ${stopped.map((block) => block.role).join(" and ")} failed last time (${stopped[0].reason}). It is not tried again, so the account does not lock. Fix the account here, then run again.`);
    const suite = qaSuite({ base, environment, roles, credentials: request.credentials, storyKey: request.storyKey, blocks });
    const id = `qa-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
    const view: QaRunView = { id, userId: request.userId, applicationId: application.id, environmentId: environment.id, environmentName: environment.name, ...(request.storyKey ? { storyKey: request.storyKey } : {}), scope: request.storyKey ? "story" : "all", roles, status: "running", startedAt: new Date().toISOString(), tests: [], output: [] };
    this.runs.set(id, view);
    void this.execute(view, request, suite, blocks);
    return view;
  }

  private async execute(view: QaRunView, request: QaStart, suite: IntegrationSuite, blocks: string) {
    const { application, environment } = request;
    const log = (line: string) => this.deps.log?.(`QA ${view.id}: ${line}`);
    const output = (text: string) => {
      view.output = [...view.output, ...text.replace(ansi, "").split("\n").filter((line) => line.trim())].slice(-120);
    };
    const started = Date.now();
    try {
      const attempt = await withLock(`qa-${environment.id}`, (line) => { view.output.push(line); log(line); }, async () => {
        view.startedAt = new Date().toISOString();
        const runner = this.deps.run ?? runIntegrationSuites;
        return runner({ ...application.integration, services: [], suites: [suite], testData: undefined }, { app: application, workspaceRoot: this.deps.workspaceRoot, reportDir: path.join(this.deps.stateDir, "qa-reports", view.id), branch: `qa:${environment.id}`, attempt: 1, log, output, env: childEnvironment() });
      }, `${environment.name} (another run is using its accounts)`);
      this.finish(view, request, attempt, blocks, Date.now() - started);
    } catch (error) {
      view.status = "error";
      view.message = error instanceof Error ? error.message : String(error);
      view.finishedAt = new Date().toISOString();
      view.durationMs = Date.now() - started;
    }
    this.save();
  }

  private finish(view: QaRunView, request: QaStart, attempt: IntegrationAttempt, blocks: string, durationMs: number) {
    const result = attempt.suites[0];
    view.finishedAt = new Date().toISOString();
    view.durationMs = durationMs;
    if (!result) {
      view.status = "error";
      view.message = "The tests did not run.";
      return;
    }
    const failedTitles = new Set(result.failedTitles ?? []);
    view.tests = [...(result.passedTitles ?? []).map((title): QaTest => ({ title, status: "passed" })), ...result.failures.filter((item) => result.status !== "error" || failedTitles.has(item.title)).map((item): QaTest => ({ title: item.title, status: "failed", message: item.message.split("\n").slice(0, 6).join("\n").slice(0, 600), triage: triageFailure(item.message) }))];
    view.totals = { passed: result.passed, failed: result.failed, skipped: result.skipped };
    view.causes = triageSummary(view.tests.filter((test) => test.status === "failed"));
    const blocked = readBlocks(blocks).filter((block) => view.roles.includes(block.role));
    if (blocked.length > 0) {
      view.status = "blocked";
      view.blocked = blocked;
      view.message = `Signing in as ${blocked.map((block) => block.role).join(" and ")} failed (${blocked[0].reason}). No further attempts are made, so the account does not lock. Fix the account, then run again.`;
    } else if (result.status === "passed" || result.status === "pre-existing") {
      view.status = "passed";
    } else if (view.scope === "story" && result.passed === 0 && result.failed === 0 && /No tests found/i.test(result.outputTail)) {
      view.status = "no_tests";
      view.message = `No test mentions ${view.storyKey}. Tests are found by the story key in their title (like "${view.storyKey}-TC1 ..."). Run all tests instead, or ask the agent to write tests for this story.`;
    } else {
      view.status = result.status === "error" ? "error" : "failed";
      if (result.status === "error") view.message = result.failures[0]?.message?.split("\n")[0] ?? "The tests could not run.";
    }
    // A run for a story is saved with the story's other test results.
    if (view.storyKey && view.status !== "blocked") {
      try {
        const record = buildTestRun({ storyKeys: [view.storyKey], summary: request.storySummary ?? view.storyKey, applicationId: request.application.id, ...(request.plan ? { plan: request.plan.cases, caseResults: caseResults(request.plan, attempt) } : {}), branch: `qa:${view.environmentId}`, base: request.application.default_branch, commits: {}, stage: "deploy", environment: view.environmentName, target: request.environment.roles.find((role) => view.roles.includes(role.id))?.url, attempt: 1, startedAt: view.startedAt, suites: [result], source: "qa-console", runKey: view.id, account: request.userId, product: this.deps.productName });
        saveTestRun(this.deps.stateDir, record);
        view.recordId = record.id;
        if (request.postToJira && this.deps.announce) {
          this.deps.announce(record, request).then(
            () => { view.jira = { posted: true }; this.save(); },
            (error) => { view.jira = { posted: false, message: error instanceof Error ? error.message : String(error) }; this.save(); }
          );
        }
      } catch (error) {
        this.deps.log?.(`QA ${view.id}: could not save the result: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
