import fs from "node:fs";

import { loadState } from "../core/state.js";
import { listTestRuns, type TestRunRecord } from "./store.js";
import type { CaseResult, TestCase, TestPlan } from "../../types.js";

/** One place a case was run and how it went there: before the pull request on this machine, or on a named environment. */
export interface CasePlace {
  where: string;
  result: CaseResult;
  at: string;
  recordId: string;
}

export interface StoryCase extends Pick<TestCase, "id" | "criterion" | "title" | "kind" | "priority" | "automation" | "manualReason" | "scenario" | "testKey"> {
  steps: TestCase["steps"];
  /** The latest result in each place it was run. Empty if it never was. */
  results: CasePlace[];
}

export interface StoryCases {
  key: string;
  summary: string;
  designedAt: string;
  gaps: string[];
  cases: StoryCase[];
  /** How many saved test runs this story has, in all. */
  runs: number;
}

const placeOf = (record: TestRunRecord) => (record.stage === "deploy" ? record.environment ?? "a deployed environment" : "Before the pull request");

/** The test plan stored for a story: in its run state, or in the plan file the designer wrote. Undefined when none has been designed. */
export function storyPlan(stateDir: string, key: string, planFile?: string): TestPlan | undefined {
  let plan: TestPlan | undefined = loadState(stateDir, key)?.testPlan;
  if (!plan && planFile && fs.existsSync(planFile)) {
    try {
      plan = JSON.parse(fs.readFileSync(planFile, "utf8")) as TestPlan;
    } catch {
      plan = undefined;
    }
  }
  return plan && plan.cases.length > 0 ? plan : undefined;
}

/**
 * The story's designed test cases with the latest result of each in every place it ran. The plan is the one stored for the story, so it
 * is the same whether a person started the story in Jira or in the console, and the results are the saved test runs, so they are the same
 * ones Jira was told about. Undefined when no test cases have been designed.
 */
export function storyCases(stateDir: string, key: string, planFile?: string): StoryCases | undefined {
  const plan = storyPlan(stateDir, key, planFile);
  if (!plan) return undefined;
  const runs = listTestRuns(stateDir, key);
  return {
    key,
    summary: plan.summary,
    designedAt: plan.generatedAt,
    gaps: plan.gaps,
    runs: runs.length,
    cases: plan.cases.map((item) => {
      const seen = new Set<string>();
      const results: CasePlace[] = [];
      // Newest first: the first record that carries the case for a place is that place's latest result.
      for (const record of runs) {
        const found = record.cases.find((entry) => entry.id === item.id);
        const where = placeOf(record);
        if (!found || seen.has(where)) continue;
        seen.add(where);
        results.push({ where, result: found.result, at: record.finishedAt, recordId: record.id });
      }
      return { id: item.id, criterion: item.criterion, title: item.title, kind: item.kind, priority: item.priority, automation: item.automation, ...(item.manualReason ? { manualReason: item.manualReason } : {}), ...(item.scenario ? { scenario: item.scenario } : {}), ...(item.testKey ? { testKey: item.testKey } : {}), steps: item.steps, results };
    }),
  };
}
