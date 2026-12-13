import { SuiteFailure } from "../../types.js";

/** Reporter flags and variables that make Playwright write JSON results and an HTML report where the orchestrator can find them. */
export function playwrightInvocation(command: string, jsonFile: string, htmlDir: string) {
  const withReporters = /--reporter(=|\s)/.test(command) ? command : `${command} --reporter=line,json,html`;
  return {
    command: withReporters,
    env: {
      // Current names, then the names before Playwright 1.45.
      PLAYWRIGHT_JSON_OUTPUT_FILE: jsonFile,
      PLAYWRIGHT_JSON_OUTPUT_NAME: jsonFile,
      PLAYWRIGHT_HTML_OUTPUT_DIR: htmlDir,
      PLAYWRIGHT_HTML_REPORT: htmlDir,
      PLAYWRIGHT_HTML_OPEN: "never",
    },
  };
}

export interface PlaywrightSummary {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  failures: SuiteFailure[];
  passedTitles: string[];
  failedTitles: string[];
}

/** Counts and failed tests from Playwright's JSON reporter. */
export function parsePlaywrightJson(text: string): PlaywrightSummary | null {
  let report: any;
  try {
    report = JSON.parse(text);
  } catch {
    return null;
  }
  if (!report || typeof report !== "object") return null;
  const failures: SuiteFailure[] = [];
  const passedTitles: string[] = [];
  const failedTitles: string[] = [];

  const visit = (suite: any, path: string[]) => {
    const here = suite?.title ? [...path, suite.title] : path;
    for (const spec of suite?.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const full = [...here, spec.title].filter(Boolean).join(" › ");
        if (test.status === "expected" || test.status === "flaky") passedTitles.push(full);
        if (test.status !== "unexpected") continue;
        failedTitles.push(full);
        const project = test.projectName ? `[${test.projectName}] ` : "";
        const last = (test.results ?? []).at(-1);
        const message = [last?.error?.message, ...(last?.errors ?? []).map((error: any) => error?.message)].find(Boolean) ?? "";
        failures.push({ title: `${project}${[...here, spec.title].filter(Boolean).join(" › ")}`, message: stripAnsi(String(message)).slice(0, 2000) });
      }
    }
    for (const child of suite?.suites ?? []) visit(child, here);
  };
  for (const suite of report.suites ?? []) visit(suite, []);
  for (const error of report.errors ?? []) {
    failures.push({ title: "Playwright error", message: stripAnsi(String(error?.message ?? error)).slice(0, 2000) });
  }

  const stats = report.stats ?? {};
  return {
    passed: Number(stats.expected ?? 0),
    failed: Number(stats.unexpected ?? 0),
    flaky: Number(stats.flaky ?? 0),
    skipped: Number(stats.skipped ?? 0),
    failures,
    passedTitles,
    failedTitles,
  };
}

export function stripAnsi(text: string) {
  return text.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
}
