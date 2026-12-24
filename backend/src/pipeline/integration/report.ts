import path from "node:path";
import { IntegrationAttempt, IntegrationSettings, SuiteResult } from "../../types.js";

/** A suite that does not hold the story back: it passed, or it fails on the base branch too. */
export function suiteAccepted(suite: Pick<SuiteResult, "status">) {
  return suite.status === "passed" || suite.status === "pre-existing";
}

/** The follow-up that sends failing suites back to the agent. */
export function integrationFixPrompt(attempt: IntegrationAttempt, fixNumber: number, maxFixes: number, branch: string) {
  const failing = attempt.suites.filter((suite) => !suiteAccepted(suite));
  const sections = failing.map((suite) => {
    const failures = suite.failures
      .slice(0, 15)
      .map((failure) => `- ${failure.title}\n${indent(failure.message || "(no message)")}`)
      .join("\n");
    return `### ${suite.name} (${suite.status})
Command: ${suite.command}
Folder: ${suite.cwd}
${suite.failures.length > 15 ? `${suite.failures.length} failures. The first 15:\n` : ""}${failures}`;
  });
  return `The integration suites failed after your changes. This is fix attempt ${fixNumber} of ${maxFixes}.

${sections.join("\n\n")}

Find the cause of each failure and fix it on branch ${branch}.
Fix product code when the behavior is wrong. Fix a test only when the test itself is wrong, and say why in the completion report.
Do not skip, delete, or weaken tests, raise timeouts to hide a failure, or mark tests as expected to fail.
A suite that did not run usually means a service did not start or a dependency is missing. Fix that the same way.
You may run the failing suites yourself. The orchestrator runs every suite again after your reply.
Commit the fixes, then end with the completion report.`;
}

export function integrationReport(input: {
  storyKeys: string[];
  branch: string;
  attempts: IntegrationAttempt[];
  settings: IntegrationSettings;
  verifiedBy: "orchestrator" | "agent";
  agentSummary?: string;
  reportFile: string;
}) {
  const last = input.attempts.at(-1);
  const status = input.verifiedBy === "agent" ? "Reported by the agent" : last?.passed ? "Passed" : "Failed";
  const lines = [
    `# Integration Testing - ${input.storyKeys.join(", ")}`,
    "",
    `**Branch:** ${input.branch}`,
    `**Result:** ${status}`,
    input.verifiedBy === "orchestrator" ? `**Runs:** ${input.attempts.length} (${Math.max(0, input.attempts.length - 1)} after fixes)` : "",
    "",
  ];
  if (input.settings.services.length) {
    lines.push("## Services", "", "| Service | Command | Ready when |", "|---------|---------|------------|");
    for (const service of input.settings.services) {
      lines.push(`| ${service.name} | \`${service.command}\` | ${service.readyUrl ?? (service.readyPattern ? `output matches /${service.readyPattern}/` : "started")} |`);
    }
    lines.push("");
  }
  if (last) {
    lines.push("## Suites", "", "| Suite | Status | Passed | Failed | Flaky | Skipped | Duration | Report |", "|-------|--------|--------|--------|-------|---------|----------|--------|");
    for (const suite of last.suites) lines.push(suiteRow(suite, input.reportFile));
    lines.push("");
    const failing = last.suites.filter((suite) => !suiteAccepted(suite));
    const known = last.suites.filter((suite) => suite.status === "pre-existing");
    if (known.length) {
      lines.push(
        "## Failing on the base branch too",
        "",
        "The agent ran these suites on the base branch without this change and they failed the same way, so they do not block this story:",
        "",
        ...known.map((suite) => `- ${suite.name}: \`${suite.command}\` (${suite.passed} passed, ${suite.failed} failed)`),
        ""
      );
    }
    if (failing.length) {
      lines.push("## Failures", "");
      for (const suite of failing) {
        lines.push(`### ${suite.name}`, "", `\`${suite.command}\` in \`${suite.cwd}\``, "");
        for (const failure of suite.failures.slice(0, 30)) {
          lines.push(`- **${failure.title}**`, "", "```text", failure.message.slice(0, 1500) || "(no message)", "```", "");
        }
      }
    }
    if (input.attempts.length > 1) {
      lines.push("## History", "");
      for (const attempt of input.attempts) {
        const counts = attempt.suites.map((suite) => `${suite.name} ${suite.status}`).join(", ");
        lines.push(`${attempt.attempt}. ${attempt.passed ? "Passed" : "Failed"}: ${counts}`);
      }
      lines.push("");
    }
  }
  if (input.agentSummary?.trim()) lines.push("## Agent summary", "", input.agentSummary.trim(), "");
  return lines.filter((line, index, all) => !(line === "" && all[index - 1] === "")).join("\n");
}

export function integrationSummaryLine(attempt: IntegrationAttempt | undefined) {
  if (!attempt) return "";
  return attempt.suites
    .map((suite) => `${suite.name}: ${suite.status} (${suite.passed} passed, ${suite.failed} failed${suite.flaky ? `, ${suite.flaky} flaky` : ""})`)
    .join("; ");
}

function suiteRow(suite: SuiteResult, reportFile: string) {
  const report = suite.reportDir ? `[HTML](${path.relative(path.dirname(reportFile), path.join(suite.reportDir, "index.html"))})` : "";
  return `| ${suite.name} | ${suite.status} | ${suite.passed} | ${suite.failed} | ${suite.flaky} | ${suite.skipped} | ${Math.round(suite.durationMs / 1000)}s | ${report} |`;
}

function indent(text: string) {
  return text
    .split("\n")
    .slice(0, 25)
    .map((line) => `    ${line}`)
    .join("\n");
}
