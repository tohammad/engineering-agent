import { CaseResult, IntegrationAttempt, TestPlan } from "../../types.js";

/**
 * What happened to each designed test case, from the titles of the tests the orchestrator ran. A case is found by its
 * id in a test's title. A case that failed anywhere has failed, whatever else passed. A manual case is not looked for.
 * Only suites that ran count: an agent's report of its own run has no titles, so it proves nothing here.
 */
export function caseResults(plan: Pick<TestPlan, "cases">, attempt: Pick<IntegrationAttempt, "suites">): Record<string, CaseResult> {
  const results: Record<string, CaseResult> = {};
  const has = (titles: string[] | undefined, id: string) => (titles ?? []).some((title) => title.toLowerCase().includes(id.toLowerCase()) && !new RegExp(`${escape(id)}\\d`, "i").test(title));
  for (const item of plan.cases) {
    if (item.automation === "manual") {
      results[item.id] = "manual";
      continue;
    }
    const failed = attempt.suites.some((suite) => has(suite.failedTitles, item.id));
    const passed = attempt.suites.some((suite) => suite.status === "passed" && has(suite.passedTitles, item.id));
    results[item.id] = failed ? "failed" : passed ? "passed" : "not_run";
  }
  return results;
}

function escape(text: string) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface CaseSummary {
  total: number;
  passed: number;
  failed: number;
  notRun: number;
  manual: number;
}

export function summarizeCases(results: Record<string, CaseResult>): CaseSummary {
  const values = Object.values(results);
  return { total: values.length, passed: values.filter((v) => v === "passed").length, failed: values.filter((v) => v === "failed").length, notRun: values.filter((v) => v === "not_run").length, manual: values.filter((v) => v === "manual").length };
}
