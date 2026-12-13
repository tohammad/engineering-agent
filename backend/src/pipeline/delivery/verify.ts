import { sleep } from "../../connectors/jenkins/client.js";
import { DeployEnvironment, VerificationResult, VerifyCheck, VerifyCheckResult } from "../../types.js";

import { DeployContext, fill } from "./deploy.js";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface VerifyRun {
  environment: Pick<DeployEnvironment, "id" | "label" | "verify" | "verifyWaitSeconds">;
  context: DeployContext;
  log: (message: string) => void;
  fetchImpl?: FetchLike;
  sleepMs?: (ms: number) => Promise<unknown>;
}

/**
 * Runs the environment's health checks after a build succeeded. A check is tried several times, because a service
 * that was just deployed often needs a moment, and passes on the first good answer. No credentials are sent.
 * Returns undefined when the environment has no checks.
 */
export async function verifyDeployment(run: VerifyRun): Promise<VerificationResult | undefined> {
  const checks = run.environment.verify ?? [];
  if (checks.length === 0) return undefined;
  const wait = run.sleepMs ?? sleep;
  const waitSeconds = run.environment.verifyWaitSeconds ?? 0;
  if (waitSeconds > 0) {
    run.log(`Waiting ${waitSeconds}s for ${run.environment.label} to start before checking it.`);
    await wait(waitSeconds * 1000);
  }
  const results: VerifyCheckResult[] = [];
  for (const check of checks) results.push(await runCheck(check, run, wait));
  const passed = results.every((result) => result.ok);
  run.log(`${run.environment.label} health checks ${passed ? "passed" : "failed"}: ${results.map((result) => `${result.name} ${result.ok ? "ok" : "failed"}`).join(", ")}.`);
  return { passed, checks: results, at: new Date().toISOString() };
}

async function runCheck(check: VerifyCheck, run: VerifyRun, wait: (ms: number) => Promise<unknown>): Promise<VerifyCheckResult> {
  const url = fill(check.url, run.context);
  const send = run.fetchImpl ?? fetch;
  let detail = "";
  let status: number | undefined;
  for (let attempt = 1; attempt <= check.attempts; attempt += 1) {
    try {
      const response = await send(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(check.timeoutSeconds * 1000) });
      status = response.status;
      const body = check.contains ? await response.text() : "";
      if (response.status !== check.expectStatus) detail = `answered ${response.status}, expected ${check.expectStatus}`;
      else if (check.contains && !body.includes(check.contains)) detail = `answered ${response.status} but the body does not contain "${check.contains}"`;
      else return { name: check.name, url, ok: true, status, attempts: attempt, detail: `answered ${response.status}` };
    } catch (error) {
      status = undefined;
      detail = error instanceof Error ? error.message : String(error);
    }
    if (attempt < check.attempts) await wait(check.intervalSeconds * 1000);
  }
  return { name: check.name, url, ok: false, status, attempts: check.attempts, detail };
}
