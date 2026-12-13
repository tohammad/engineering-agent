import { ruleLabel, type Finding, type FindingRule } from "./detectors.js";
import type { GateResult, Guardrails } from "./gates.js";

export interface CheckRun {
  id: string;
  label: string;
  ok: boolean;
  exitCode: number | null;
  seconds: number;
  timedOut?: boolean;
  /** The last lines of its output. */
  tail: string;
}

export interface ChangedSummary {
  path: string;
  status: "M" | "A" | "D" | "R";
  added: number;
  removed: number;
}

export interface Revert {
  path: string;
  reasons: string[];
}

/** One go round the loop of checking and, when something broke, asking the agent to fix it. */
export interface FixRound {
  number: number;
  /** The checks and tests that passed before the change and failed after it. Empty: the round was clean. */
  failing: string[];
  files: number;
}

export interface Picture {
  id: string;
  name: string;
  before?: string;
  after?: string;
}

/** The facts of one audit, as the report and the console show them. */
export interface AuditFacts {
  id: string;
  applicationName: string;
  repository: string;
  base: string;
  branch: string;
  scope: string[];
  mode: "report" | "fix";
  guardrails: Guardrails;
  filesScanned: number;
  findingsBefore: Record<string, number>;
  findingsAfter: Record<string, number>;
  scripted: number;
  /** The findings the audit left, most serious first, for the reader to see what is open. */
  open: Finding[];
  files: ChangedSummary[];
  reverted: Revert[];
  gates: GateResult[];
  baseline: CheckRun[];
  after: CheckRun[];
  pictures: Picture[];
  /** The rounds of fix and test. Empty in an older audit. */
  rounds?: FixRound[];
  designName: string;
  agentSaid?: string;
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0);
const rules = (facts: AuditFacts) => [...new Set([...Object.keys(facts.findingsBefore), ...Object.keys(facts.findingsAfter)])] as FindingRule[];

/** Whether a check got worse: it passed before and fails now. A check that failed before and still fails is the base branch's own problem. */
export function checkVerdict(before: CheckRun | undefined, after: CheckRun | undefined): "better" | "same" | "worse" | "not run" {
  if (!after) return "not run";
  if (!before) return after.ok ? "same" : "worse";
  if (before.ok && !after.ok) return "worse";
  if (!before.ok && after.ok) return "better";
  return "same";
}

/** The verdict of an audit in a line: did it stay inside the guardrails, and did anything get worse. */
export function verdict(facts: AuditFacts): { ok: boolean; line: string } {
  const failed = facts.gates.filter((gate) => gate.enabled && !gate.passed);
  const worse = facts.after.filter((check) => checkVerdict(facts.baseline.find((item) => item.id === check.id), check) === "worse");
  if (facts.mode === "report") return { ok: true, line: "Report only: nothing was changed." };
  if (facts.files.length === 0) return { ok: true, line: facts.reverted.length ? `Nothing was kept: ${facts.reverted.length} ${facts.reverted.length === 1 ? "file" : "files"} broke a guardrail and ${facts.reverted.length === 1 ? "was" : "were"} put back.` : "Nothing to change in this scope." };
  if (failed.length || worse.length) return { ok: false, line: `${failed.length ? `${failed.length} guardrail${failed.length === 1 ? "" : "s"} failed` : ""}${failed.length && worse.length ? " and " : ""}${worse.length ? `${worse.length} check${worse.length === 1 ? "" : "s"} got worse` : ""}. Read the report before approving.` };
  return { ok: true, line: `Within every guardrail: ${facts.files.length} ${facts.files.length === 1 ? "file" : "files"} changed, ${total(facts.findingsBefore) - total(facts.findingsAfter)} findings fixed.` };
}

/** The report, in Markdown: for the console, the pull request description and the files of the audit. Counts, files and results; no code beyond a line of each finding. */
export function auditReport(facts: AuditFacts): string {
  const v = verdict(facts);
  const lines: string[] = [`# UI design audit ${facts.id}`, "", `**${v.ok ? "✅" : "⚠️"} ${v.line}**`, ""];
  lines.push(`- Application: ${facts.applicationName}, repository ${facts.repository}`);
  lines.push(`- Started from \`${facts.base}\`, worked on \`${facts.branch}\``);
  lines.push(`- Scope: ${facts.scope.join(", ") || "(none)"}, ${facts.filesScanned} stylesheets read`);
  lines.push(`- Design system: ${facts.designName}`);
  lines.push(`- Mode: ${facts.mode === "report" ? "report only" : "fix"}${facts.guardrails.markup ? ", component files may change in presentation" : ", stylesheets only"}`, "");

  if (facts.mode === "fix") {
    lines.push("## Guardrails", "", "| Guardrail | Result | What it proves |", "|---|---|---|");
    for (const gate of facts.gates) lines.push(`| ${gate.title} | ${!gate.enabled ? "turned off for this audit" : gate.passed ? `✅ ${gate.checked} checked` : `❌ ${gate.violations.length} found`} | ${gate.proves} |`);
    lines.push("");
    if (facts.reverted.length) {
      lines.push("### Put back automatically", "", "These files broke a guardrail, so their changes were removed. Nothing in them is in the branch.", "");
      for (const item of facts.reverted) lines.push(`- \`${item.path}\`: ${item.reasons.join(" ")}`);
      lines.push("");
    }
  }

  lines.push("## Findings against the design system", "", "| Rule | Before | After | Fixed by script |", "|---|---|---|---|");
  for (const rule of rules(facts)) lines.push(`| ${ruleLabel[rule] ?? rule} | ${facts.findingsBefore[rule] ?? 0} | ${facts.findingsAfter[rule] ?? 0} | ${rule === "raw-color" ? facts.scripted : 0} |`);
  lines.push(`| **Total** | **${total(facts.findingsBefore)}** | **${total(facts.findingsAfter)}** | **${facts.scripted}** |`, "");

  if (facts.files.length) {
    lines.push("## What changed", "", "| File | Added | Removed |", "|---|---|---|");
    for (const file of facts.files) lines.push(`| \`${file.path}\` | +${file.added} | -${file.removed} |`);
    lines.push("");
  }

  if (facts.baseline.length || facts.after.length) {
    lines.push("## Checks against the starting point", "", "| Check | Before | After | Result |", "|---|---|---|---|");
    const ids = [...new Set([...facts.baseline, ...facts.after].map((check) => check.id))];
    for (const id of ids) {
      const before = facts.baseline.find((check) => check.id === id);
      const after = facts.after.find((check) => check.id === id);
      const word = (check?: CheckRun) => (!check ? "not run" : check.ok ? "passed" : "failed");
      lines.push(`| ${(after ?? before)!.label} | ${word(before)} | ${word(after)} | ${checkVerdict(before, after)} |`);
    }
    lines.push("");
  }

  if (facts.rounds?.length) {
    lines.push("## Fix and test rounds", "", "After each round the checks and tests run on the change. What passed on the starting branch and fails now goes back to the agent.", "", "| Round | Files changed | Result |", "|---|---|---|");
    for (const round of facts.rounds) lines.push(`| ${round.number} | ${round.files} | ${round.failing.length ? `❌ ${round.failing.join(", ")}` : "✅ all pass"} |`);
    lines.push("");
  }

  if (facts.pictures.length) {
    lines.push("## Pictures", "", ...facts.pictures.map((picture) => `- ${picture.name}: ${picture.before ? "before" : "no picture before"}, ${picture.after ? "after" : "no picture after"}`), "");
  }

  if (facts.open.length) {
    lines.push("## Left open for a decision", "", "These depart from the design system but were not changed, because changing them would alter how something looks or needs a design choice.", "");
    for (const finding of facts.open.slice(0, 25)) lines.push(`- \`${finding.file}:${finding.line}\` ${finding.message}${finding.suggestion ? ` Suggested: ${finding.suggestion}.` : ""}`);
    if (facts.open.length > 25) lines.push(`- … and ${facts.open.length - 25} more in the console.`);
    lines.push("");
  }

  if (facts.agentSaid) lines.push("## What the agent said", "", facts.agentSaid.slice(0, 3000), "");
  lines.push("## Review and undo", "", `Review the branch \`${facts.branch}\` as one pull request into \`${facts.base}\`. To undo, close the pull request and delete the branch; \`${facts.base}\` was never touched.`);
  return lines.join("\n");
}

/** The comment for the Jira task: a coloured verdict, the figures, the guardrails, and what to do next. */
export function auditJiraComment(facts: AuditFacts, productName: string, consoleUrl = ""): string {
  const v = verdict(facts);
  const lines: string[] = [`:::panel ${v.ok ? "success" : "warning"}`, `**${productName}: UI design audit** 🎨  ${v.ok ? "{status:green|WITHIN GUARDRAILS}" : "{status:yellow|READ BEFORE APPROVING}"}`, `**${v.line}**`, ":::", ""];
  lines.push("### 🧭 Where", `Branch \`${facts.branch}\` from \`${facts.base}\`. Scope: ${facts.scope.join(", ")}.`, "");
  if (facts.mode === "fix") {
    lines.push("### 🛡️ Guardrails", ":::table", "| Guardrail | Result |", "|---|---|");
    for (const gate of facts.gates) lines.push(`| ${gate.title} | ${!gate.enabled ? "off for this audit" : gate.passed ? `✅ ${gate.checked} checked` : `❌ ${gate.violations.length} found`} |`);
    lines.push(":::", "");
  }
  lines.push("### 📊 Findings", ":::table", "| Rule | Before | After |", "|---|---|---|");
  for (const rule of rules(facts)) lines.push(`| ${ruleLabel[rule] ?? rule} | ${facts.findingsBefore[rule] ?? 0} | ${facts.findingsAfter[rule] ?? 0} |`);
  lines.push(`| **Total** | **${total(facts.findingsBefore)}** | **${total(facts.findingsAfter)}** |`, ":::", "");
  if (facts.rounds?.length) lines.push("### 🔁 Fix and test", ...facts.rounds.map((round) => `- Round ${round.number}: ${round.failing.length ? `❌ ${round.failing.join(", ")}` : "✅ all pass"}`), "");
  if (facts.files.length) lines.push(`### 📝 ${facts.files.length} ${facts.files.length === 1 ? "file" : "files"} changed`, ...facts.files.slice(0, 12).map((file) => `- ${file.path} (+${file.added} -${file.removed})`), "");
  if (facts.reverted.length) lines.push(`### ↩️ ${facts.reverted.length} ${facts.reverted.length === 1 ? "file" : "files"} put back`, ...facts.reverted.slice(0, 8).map((item) => `- ${item.path}: ${item.reasons[0]}`), "");
  if (facts.mode === "fix" && facts.files.length) lines.push(`Comment **approve** to push \`${facts.branch}\` and open one pull request into \`${facts.base}\`, or **discard** to throw it away.`);
  if (consoleUrl) lines.push("", `🔗 Full report, pictures and the design system: ${consoleUrl}/#uiaudit`);
  return lines.join("\n");
}
