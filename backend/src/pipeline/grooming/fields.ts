import type { IssueTracker } from "../../connectors/trackers/types.js";
import type { EvidenceSnapshot } from "../../types.js";

import type { GroomingReport } from "./groom.js";

type Names = Partial<Record<"readiness" | "score" | "missing" | "size" | "value" | "evidence" | "tests", string>>;

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The grooming result as Jira field values, for the fields the installation named. A key with no field name is left out. */
export function groomFieldValues(report: GroomingReport, names: Names): Record<string, string | number> {
  const values: Record<string, string | number> = {};
  const set = (key: keyof Names, value: string | number | undefined) => {
    if (names[key] && value !== undefined && value !== "") values[names[key]!] = value;
  };
  set("readiness", report.ready ? "Ready" : "Not ready");
  set("score", report.score);
  set("missing", report.questions.length ? report.questions.map((question, index) => `${index + 1}. ${question}`).join("\n") : "Nothing missing.");
  set("size", report.analysis?.estimate?.size);
  set("value", report.analysis?.businessValue ? capital(report.analysis.businessValue.level) : undefined);
  return values;
}

export function evidenceFieldValues(evidence: EvidenceSnapshot, names: Names): Record<string, string | number> {
  if (!names.evidence) return {};
  const { summary, risk } = evidence;
  return { [names.evidence]: summary.total === 0 ? `No acceptance criteria to link, risk ${risk.level}` : `${summary.verified} of ${summary.total} criteria verified, risk ${risk.level}` };
}

/** Writes the values. A field the issue does not have is named in the log once; a tracker error never reaches the run. */
export async function writeFields(tracker: Pick<IssueTracker, "setFields">, key: string, values: Record<string, string | number | string[]>, log: (message: string) => void) {
  if (!tracker.setFields || Object.keys(values).length === 0) return;
  try {
    const { skipped } = await tracker.setFields(key, values);
    if (skipped.length > 0) log(`Jira fields on ${key}: no field named ${skipped.map((name) => `"${name}"`).join(", ")}. Create it, add it to the screens, or remove it from intake.fields.`);
  } catch (error) {
    log(`Jira fields on ${key}: ${error instanceof Error ? error.message : String(error)}`);
  }
}
