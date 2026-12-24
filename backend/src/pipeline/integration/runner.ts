import { isKnownFailure } from "./settings.js";
import { withLock } from "./stack-lock.js";
import { spawn, spawnSync, ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { childEnvironment } from "../../platform/config/env.js";
import { Application, IntegrationAttempt, IntegrationService, IntegrationSettings, IntegrationSuite, SuiteResult } from "../../types.js";
import { parsePlaywrightJson, playwrightInvocation, stripAnsi } from "./playwright.js";
import { selectRelated } from "../testing/related.js";
import { matchesAny, titleCollector } from "./titles.js";

const tailLimit = 20_000;

export interface IntegrationContext {
  app: Application;
  workspaceRoot: string;
  /** Folder for this run's reports, such as <outputs.integration_tests>/<branch>. */
  reportDir: string;
  branch: string;
  attempt: number;
  log: (message: string) => void;
  /** Receives command output as it streams. */
  output?: (text: string) => void;
  env?: NodeJS.ProcessEnv;
  /**
   * Files the change touched, by repository name, relative to the repository. A suite with `when` runs only if one
   * matches. Undefined runs every suite, because nothing is known about the change.
   */
  changedFiles?: Record<string, string[]>;
}

export type IntegrationRunner = (settings: IntegrationSettings, context: IntegrationContext) => Promise<IntegrationAttempt>;

/** Starts the services, runs every suite in order, and stops the services. Suites run even when an earlier one fails, so one attempt reports everything. */
export const runIntegrationSuites: IntegrationRunner = async (settings, context) =>
  // A run that starts services takes the test stack alone, so two runs do not fight over the ports and the test database.
  servicesToStart(settings, context).length > 0 ? withLock("test-stack", context.log, () => runSuitesAndServices(settings, context)) : runSuitesAndServices(settings, context);

const runSuitesAndServices: IntegrationRunner = async (settings, context) => {
  const startedAt = new Date().toISOString();
  const services: RunningService[] = [];
  const suites: SuiteResult[] = [];
  const skipped: string[] = [];
  const data = settings.testData;
  // Every service and suite is told the prefix, so the application keeps to the test collections.
  const dataEnv: NodeJS.ProcessEnv = data ? { [data.prefixEnv]: data.prefix } : {};
  context = data ? { ...context, env: { ...(context.env ?? childEnvironment()), ...dataEnv } } : context;
  try {
    let serviceError = "";
    if (data) serviceError = await prepareTestData(data, context);
    for (const service of servicesToStart(settings, context)) {
      // Something already answering there would receive the tests instead of the copy started here, and it may use
      // the wrong database. Refuse rather than test it by accident.
      if (!serviceError && service.readyUrl && (await answers(service.readyUrl))) {
        serviceError = `${service.readyUrl} already answers, so ${service.name} was not started. A copy that is already running may use a different database than the tests expect. Stop it, or change this service's port.`;
        context.log(serviceError);
        break;
      }
      if (serviceError) break;
      context.log(`Starting ${service.name}: ${service.command}`);
      const running = startService(service, context);
      services.push(running);
      const ready = await running.ready;
      if (!ready.ok) {
        serviceError = `Service ${service.name} did not become ready. ${ready.reason}\n${running.tail()}`;
        context.log(`Service ${service.name} did not become ready. ${ready.reason}`);
        break;
      }
      context.log(`${service.name} is ready.`);
    }

    for (const suite of settings.suites) {
      const cwd = workingDirectory(context, suite.repository, suite.dir);
      if (!shouldRun(suite, context)) {
        skipped.push(suite.name);
        context.log(`Skipping ${suite.name}: no changed file matches ${suite.when!.join(", ")}.`);
        continue;
      }
      if (serviceError) {
        suites.push(errorResult(suite, cwd, serviceError));
        continue;
      }
      warnOnBranch(cwd, context);
      // Only the tests that relate to the change, when the suite says how to pick them.
      let command: string | undefined;
      if (suite.related && suite.repository && context.changedFiles) {
        const prefix = suite.dir ? `${suite.dir.replace(/\/+$/, "")}/` : "";
        const changed = (context.changedFiles[suite.repository] ?? []).filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length));
        const choice = selectRelated(suite.related, cwd, changed, suite.command);
        if (choice.kind === "none") {
          skipped.push(suite.name);
          context.log(`Skipping ${suite.name}: ${choice.reason}.`);
          continue;
        }
        if (choice.kind === "some") {
          command = choice.command;
          context.log(`${suite.name}: running ${choice.detail}.`);
        } else {
          context.log(`${suite.name}: running the whole suite, because ${choice.reason}.`);
        }
      }
      suites.push(await runSuite(suite, cwd, context, command));
    }
  } finally {
    await Promise.all(services.map((service) => service.stop()));
    if (data) await runSteps("reset", data.reset, context, 5 * 60_000);
  }
  return { attempt: context.attempt, passed: suites.every((suite) => suite.status === "passed"), suites, startedAt, ...(skipped.length ? { skipped } : {}) };
};

/**
 * Verifies the application uses the prefix, then resets and seeds the test collections. Returns a message when it
 * cannot, so every suite reports it instead of running against data that may be real.
 */
async function prepareTestData(data: NonNullable<IntegrationSettings["testData"]>, context: IntegrationContext) {
  context.log(`Test data: collections are prefixed ${data.prefix} (${data.prefixEnv}).`);
  const verified = await runSteps("verify", data.verify, context, 5 * 60_000);
  if (verified) return `Test data was not set up: ${verified} Nothing was seeded, because without a verified prefix the data could land in real collections.`;
  const reset = await runSteps("reset", data.reset, context, 5 * 60_000);
  if (reset) return `Test data was not set up: ${reset}`;
  const seeded = await runSteps("seed", data.seed, context, 15 * 60_000);
  return seeded ? `Test data was not set up: ${seeded}` : "";
}

/** Runs the steps in order and stops at the first failure, returning why. */
async function runSteps(name: string, steps: Array<{ command: string; repository?: string; dir?: string }>, context: IntegrationContext, timeoutMs: number) {
  for (const step of steps) {
    const cwd = workingDirectory(context, step.repository, step.dir);
    if (!fs.existsSync(cwd)) return `Folder ${cwd} does not exist for the ${name} step "${step.command}".`;
    context.log(`Test data ${name}: ${step.command}`);
    const result = await runCommand(step.command, { cwd, env: { ...(context.env ?? childEnvironment()), CI: "1" }, timeoutMs, onOutput: context.output });
    if (result.exitCode !== 0) return `The ${name} step "${step.command}" exited ${result.exitCode ?? "on timeout"}.\n${lastLines(result.tail, 20)}`;
  }
  return "";
}

/** The services a run needs: all of them, unless suites say which they need, and then only those of the suites that will run. */
export function servicesToStart(settings: Pick<IntegrationSettings, "services" | "suites">, context: Pick<IntegrationContext, "changedFiles">) {
  if (!settings.suites.some((suite) => (suite.services ?? []).length > 0)) return settings.services;
  const wanted = new Set(settings.suites.filter((suite) => shouldRun(suite, context)).flatMap((suite) => suite.services ?? []));
  return settings.services.filter((service) => wanted.has(service.name));
}

/** A suite with `when` runs only when a changed file in its repository matches. Nothing known about the change runs it. */
export function shouldRun(suite: Pick<IntegrationSuite, "when" | "repository">, context: Pick<IntegrationContext, "changedFiles">) {
  const globs = suite.when ?? [];
  if (globs.length === 0 || !context.changedFiles) return true;
  const files = suite.repository ? context.changedFiles[suite.repository] ?? [] : Object.values(context.changedFiles).flat();
  return files.some((file) => matchesAny(globs, file));
}

async function runSuite(suite: IntegrationSuite, cwd: string, context: IntegrationContext, commandOverride?: string): Promise<SuiteResult> {
  const started = Date.now();
  const env: NodeJS.ProcessEnv = { ...(context.env ?? childEnvironment()), CI: "1", ...suite.env };
  if (suite.baseUrl) {
    env.BASE_URL = suite.baseUrl;
    env.PLAYWRIGHT_BASE_URL = suite.baseUrl;
  }
  if (!fs.existsSync(cwd)) return errorResult(suite, cwd, `Folder ${cwd} does not exist.`);
  if (suite.guard) {
    const value = env[suite.guard.env] ?? "";
    if (!new RegExp(suite.guard.pattern).test(value)) {
      return errorResult(suite, cwd, `${suite.name} was not run: ${suite.guard.env} is "${value ? value.replace(/\/\/[^@/]*@/, "//***@") : "(not set)"}", which does not match ${suite.guard.pattern}. The guard stops a suite that writes data from running against the wrong database.`);
    }
  }

  if (context.attempt === 1) {
    for (const setup of suite.setup) {
      context.log(`${suite.name} setup: ${setup}`);
      const result = await runCommand(setup, { cwd, env, timeoutMs: suite.timeoutMinutes * 60_000, onOutput: context.output });
      if (result.exitCode !== 0) return errorResult(suite, cwd, `Setup "${setup}" exited ${result.exitCode ?? "on timeout"}.\n${result.tail}`);
    }
  }

  const suiteDir = path.join(context.reportDir, safeName(suite.name));
  fs.mkdirSync(suiteDir, { recursive: true });
  let command = commandOverride ?? suite.command;
  let jsonFile = "";
  let reportDir: string | undefined;
  if (suite.type === "playwright") {
    jsonFile = path.join(suiteDir, `results-attempt-${context.attempt}.json`);
    reportDir = path.join(suiteDir, "playwright-report");
    fs.rmSync(jsonFile, { force: true });
    const invocation = playwrightInvocation(command, jsonFile, reportDir);
    command = invocation.command;
    Object.assign(env, invocation.env);
  }

  context.log(`Running ${suite.name} in ${cwd}: ${command}`);
  const titles = titleCollector();
  const result = await runCommand(command, { cwd, env, timeoutMs: suite.timeoutMinutes * 60_000, onOutput: context.output, onLine: titles.line });
  titles.end();
  fs.writeFileSync(path.join(suiteDir, `output-attempt-${context.attempt}.log`), result.tail);
  for (const teardown of suite.teardown ?? []) {
    context.log(`${suite.name} teardown: ${teardown}`);
    const done = await runCommand(teardown, { cwd, env, timeoutMs: 5 * 60_000, onOutput: context.output });
    if (done.exitCode !== 0) context.log(`${suite.name} teardown "${teardown}" exited ${done.exitCode ?? "on timeout"}. Check for data it left behind.`);
  }

  const parsed = jsonFile && fs.existsSync(jsonFile) ? parsePlaywrightJson(fs.readFileSync(jsonFile, "utf8")) : null;
  let passed = result.exitCode === 0 && (!parsed || parsed.failed === 0);
  const failures = parsed?.failures ?? [];
  // Tests the application says already fail on the base branch are reported and do not fail the suite. A new failure still does.
  const knownFailed = parsed && !passed ? failures.filter((item) => isKnownFailure(suite, item.title)).map((item) => item.title) : [];
  if (knownFailed.length > 0 && knownFailed.length === failures.length && parsed && parsed.failed === knownFailed.length) {
    passed = true;
    context.log(`${suite.name}: ${knownFailed.length} known failure${knownFailed.length === 1 ? "" : "s"} (listed in known_failures), nothing new failed.`);
  }
  if (!passed && failures.length === 0) {
    failures.push({
      title: result.timedOut ? `${suite.name} timed out after ${suite.timeoutMinutes} minutes` : `${suite.name} exited ${result.exitCode}`,
      message: lastLines(result.tail, 60),
    });
  }
  context.log(`${suite.name}: ${passed ? "passed" : "failed"}${parsed ? ` (${parsed.passed} passed, ${parsed.failed} failed, ${parsed.flaky} flaky, ${parsed.skipped} skipped)` : ""}.`);
  return {
    name: suite.name,
    type: suite.type,
    command,
    cwd,
    status: passed ? "passed" : "failed",
    exitCode: result.exitCode,
    durationMs: Date.now() - started,
    passed: parsed?.passed ?? (passed ? 1 : 0),
    failed: parsed?.failed ?? (passed ? 0 : 1),
    flaky: parsed?.flaky ?? 0,
    skipped: parsed?.skipped ?? 0,
    failures,
    outputTail: result.tail,
    reportDir: reportDir && fs.existsSync(reportDir) ? reportDir : undefined,
    passedTitles: parsed ? parsed.passedTitles : titles.passed,
    failedTitles: parsed ? parsed.failedTitles : titles.failed,
    ...(knownFailed.length ? { knownFailed } : {}),
  };
}

function errorResult(suite: IntegrationSuite, cwd: string, message: string): SuiteResult {
  return {
    name: suite.name,
    type: suite.type,
    command: suite.command,
    cwd,
    status: "error",
    exitCode: null,
    durationMs: 0,
    passed: 0,
    failed: 0,
    flaky: 0,
    skipped: 0,
    failures: [{ title: `${suite.name} did not run`, message: message.slice(-4000) }],
    outputTail: message.slice(-tailLimit),
  };
}

export function workingDirectory(context: Pick<IntegrationContext, "app" | "workspaceRoot">, repository?: string, dir?: string) {
  const repo = repository ? context.app.repositories.find((item) => item.name === repository) : undefined;
  return path.resolve(context.workspaceRoot, repo?.path ?? "", dir ?? "");
}

// The suites test whatever is checked out. Switching branches here could disturb someone's work, so only warn.
function warnOnBranch(cwd: string, context: IntegrationContext) {
  const result = spawnSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" });
  const current = result.status === 0 ? result.stdout.trim() : "";
  if (current && current !== context.branch) {
    context.log(`${cwd} is on ${current}, not ${context.branch}. The suites test what is checked out.`);
  }
}

export interface CommandResult {
  exitCode: number | null;
  timedOut: boolean;
  tail: string;
}

export function runCommand(
  command: string,
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number; onOutput?: (text: string) => void; onLine?: (text: string) => void }
): Promise<CommandResult> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd: options.cwd, env: options.env, shell: true, detached: process.platform !== "win32" });
    let tail = "";
    let timedOut = false;
    const append = (chunk: Buffer) => {
      const text = chunk.toString("utf8");
      options.onOutput?.(text);
      options.onLine?.(text);
      tail = (tail + stripAnsi(text)).slice(-tailLimit);
    };
    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    const timer = setTimeout(() => {
      timedOut = true;
      void killTree(child);
    }, options.timeoutMs);
    child.on("error", (error) => {
      tail += `\n${error.message}`;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: timedOut ? null : code, timedOut, tail });
    });
  });
}

interface RunningService {
  ready: Promise<{ ok: true } | { ok: false; reason: string }>;
  tail: () => string;
  stop: () => Promise<void>;
}

function startService(service: IntegrationService, context: IntegrationContext): RunningService {
  const cwd = workingDirectory(context, service.repository, service.dir);
  const child = spawn(service.command, {
    cwd,
    env: { ...(context.env ?? childEnvironment()), ...service.env },
    shell: true,
    detached: process.platform !== "win32",
  });
  let output = "";
  let exited: number | null | undefined;
  const append = (chunk: Buffer) => {
    output = (output + stripAnsi(chunk.toString("utf8"))).slice(-tailLimit);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  child.on("exit", (code) => {
    exited = code;
  });

  const ready = (async () => {
    const deadline = Date.now() + service.timeoutSeconds * 1000;
    const pattern = service.readyPattern ? new RegExp(service.readyPattern) : undefined;
    // Without a URL or pattern there is nothing to wait for beyond the process staying up briefly.
    if (!service.readyUrl && !pattern) await sleep(2000);
    while (Date.now() < deadline) {
      if (exited !== undefined) return { ok: false as const, reason: `It exited with code ${exited}.` };
      if (!service.readyUrl && !pattern) return { ok: true as const };
      if (pattern?.test(output)) return { ok: true as const };
      if (service.readyUrl && (await answers(service.readyUrl))) return { ok: true as const };
      await sleep(500);
    }
    return { ok: false as const, reason: `Nothing answered within ${service.timeoutSeconds} seconds.` };
  })();

  return {
    ready,
    tail: () => lastLines(output, 40),
    stop: async () => {
      if (exited === undefined) await killTree(child);
    },
  };
}

async function answers(url: string) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(2000), redirect: "manual" });
    return response.status < 500;
  } catch {
    return false;
  }
}

/** Stops a shell command and everything it started, such as a dev server behind npm run. */
async function killTree(child: ChildProcess) {
  if (child.exitCode !== null || child.pid === undefined) return;
  const signal = (name: NodeJS.Signals) => {
    try {
      if (process.platform === "win32") child.kill(name);
      else process.kill(-child.pid!, name);
    } catch {
      // Already gone.
    }
  };
  const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
  signal("SIGTERM");
  const forced = sleep(5000).then(() => signal("SIGKILL"));
  await Promise.race([closed, forced.then(() => sleep(500))]);
}

function lastLines(text: string, count: number) {
  return text.trimEnd().split("\n").slice(-count).join("\n");
}

function safeName(value: string) {
  return value.replace(/[^A-Za-z0-9._-]+/g, "-");
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
