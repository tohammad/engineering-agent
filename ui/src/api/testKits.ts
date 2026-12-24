import { request, withApplication } from "./client";

export interface TestKitVariable {
  name: string;
  label: string;
  default?: string;
}

export interface TestKitLogCheck {
  /** Text the log line must contain. {name} is replaced with the variable's value. */
  contains: string;
  /** The local service whose log has the line. */
  service?: string;
  /** The service to search in an environment's logs. */
  logService?: string;
}

export interface TestKitStep {
  id: string;
  title: string;
  before?: string;
  send?: { kafka: { cluster?: string; topic: string; key?: string; value: unknown } };
  expect: TestKitLogCheck[];
  waitSeconds: number;
  note?: string;
}

export interface TestKit {
  key: string;
  title: string;
  summary?: string;
  links: Array<{ label: string; url: string }>;
  variables: TestKitVariable[];
  setup: string[];
  steps: TestKitStep[];
}

export type TestKitStepStatus = "passed" | "failed" | "manual-pass" | "manual-fail";

export interface TestKitStepResult {
  status: TestKitStepStatus;
  at: string;
  detail: string;
  evidence: string[];
  by: string;
}

export interface TestKitEnvironment {
  id: string;
  label: string;
  kind: "local" | "logs";
  ready: boolean;
  detail?: string;
}

export interface TestKitSummary {
  key: string;
  title: string;
  steps: number;
  error?: string;
  results: Record<string, { passed: number; failed: number }>;
}

export interface TestKitResults {
  key: string;
  environments: Record<string, { startedAt: string; steps: Record<string, TestKitStepResult> }>;
}

export const loadTestKits = (token: string) => request<{ kits: TestKitSummary[]; environments: TestKitEnvironment[] }>(withApplication("/api/test-kits"), token);

export const loadTestKit = (token: string, key: string) =>
  request<{ kit: TestKit; results: TestKitResults; environments: TestKitEnvironment[] }>(withApplication(`/api/test-kits/kit?key=${encodeURIComponent(key)}`), token);

export const runTestKitStep = (token: string, body: { key: string; step: string; environment: string; values: Record<string, string> }) =>
  request<{ result: TestKitStepResult }>(withApplication("/api/test-kits/run"), token, { method: "POST", body: JSON.stringify(body) });

export const markTestKitStep = (token: string, body: { key: string; step: string; environment: string; passed: boolean; detail?: string }) =>
  request<{ result: TestKitStepResult }>(withApplication("/api/test-kits/mark"), token, { method: "POST", body: JSON.stringify(body) });

export const clearTestKitResults = (token: string, body: { key: string; environment: string }) =>
  request<{ ok: boolean }>(withApplication("/api/test-kits/clear"), token, { method: "POST", body: JSON.stringify(body) });

export const loadTestKitReport = (token: string, key: string, environment: string) =>
  request<{ markdown: string }>(withApplication(`/api/test-kits/report?key=${encodeURIComponent(key)}&environment=${encodeURIComponent(environment)}`), token);
