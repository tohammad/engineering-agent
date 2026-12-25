import { SubtaskTitles } from "../../types.js";
import { defaultSubtaskTitles } from "../../platform/run/phases.js";
import { splitWorkspaceDocuments, subtasksMarker } from "./report.js";

export const defaultAnalysisSections = ["SUMMARY", "IMPACTED AREA", "APPROACH", "RISKS", "ACCEPTANCE CRITERIA"];

/** The numbered "## 1. TITLE" headings of an impact analysis template. A template with none falls back to the defaults. */
export function analysisSections(template: string) {
  const headings = [...template.matchAll(/^##\s+\d+\.\s+(.+?)\s*$/gm)].map((match) => match[1].replace(/[*_`]/g, "").trim().toUpperCase());
  return headings.length > 0 ? headings : defaultAnalysisSections;
}

export function impactDocumentsAreDetailed(reply: string, sections: string[] = defaultAnalysisSections) {
  const documents = splitWorkspaceDocuments(reply);
  const analysis = documents.analysis.toUpperCase();
  // Only catches a placeholder; a short analysis in plain words is what we want.
  if (documents.analysis.trim().length < 500) return false;
  if (sections.some((section) => !analysis.includes(section.toUpperCase()))) return false;
  if (!/^## Subtask \d+:/m.test(documents.subtasks)) return false;
  if (!/### Description/.test(documents.subtasks)) return false;
  if (!/### Files/.test(documents.subtasks)) return false;
  if (!/### Acceptance Criteria/.test(documents.subtasks)) return false;
  return true;
}

export function subtaskShape(titles: SubtaskTitles) {
  return `Each subtask must use this shape:
## Subtask N: <repository> – <specific change>
**Type:** Subtask
**Priority:** High
**Component:** <repository>
**Parent:** <story key>
### Description
Name the function, the payload fields, and what must stay unchanged.
### Files
- path (symbol)
### Acceptance Criteria
- [ ] observable result
The last subtask is ${titles.testing} and must include numbered steps, flags, and the expected UI text.
Do not use the titles ${titles.impact}, ${titles.development}, ${titles.testing}, or ${titles.integration} by themselves.`;
}

export function detailRewritePrompt(storyKeys: string[], sections: string[] = defaultAnalysisSections, titles: SubtaskTitles = defaultSubtaskTitles) {
  const keys = storyKeys.join(", ");
  return `The impact analysis reply for ${keys} is missing sections.
Rewrite the full analysis in this reply, short and in plain words, with every section: ${sections.map(titleCase).join(", ")}.
Name the files, functions and routes you read in the code.
Then output a line containing only ${subtasksMarker}.
Then write one subtask document per story, starting with "# <story key> – Story & Sub Tasks".
${subtaskShape(titles)}`;
}

export function documentWriteTarget(existing: string | null, incoming: string, canonical: string, sibling: string) {
  const current = (existing ?? "").trim();
  const next = incoming.trim();
  if (!current) return canonical;
  if (current.length < 800 && next.length > current.length) return canonical;
  return sibling;
}

function titleCase(value: string) {
  return value.toLowerCase().replace(/\b(\w)/g, (letter) => letter.toUpperCase()).replace(/\bVs\b/g, "vs").replace(/\bAnd\b/g, "and");
}
