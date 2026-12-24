import { extractCriteria } from "../evidence/criteria.js";
import { Story } from "../../types.js";

import { hasSection, sectionsFor, TicketRules, titleFollows, titleRuleFor } from "../../platform/policy/tickets.js";

import { IssueKind } from "./kinds.js";

export interface ReadinessCheck {
  id: string;
  label: string;
  passed: boolean;
  /** A failed required check stops the story. A failed advisory one is only reported. */
  required: boolean;
  /** What is wrong, and what to do about it. Empty when the check passed. */
  detail: string;
}

export interface ChecklistPolicy {
  minCriteria: number;
  minDescriptionChars: number;
  /** What the application says a good ticket is. The engine's defaults apply to anything it leaves out. */
  rules?: TicketRules;
}

export const defaultChecklistPolicy: ChecklistPolicy = { minCriteria: 1, minDescriptionChars: 40 };

// Words that make a criterion impossible to test. The list is about wording, not about any product.
const vague = /\b(etc\.?|and so on|and more|as needed|if needed|if necessary|as appropriate|appropriate(?:ly)?|user[- ]friendly|easy to use|intuitive|fast(?:er)?|quick(?:ly)?|seamless(?:ly)?|robust|better|improved?|optimi[sz]ed?|should be good|nice|properly|reasonable|tbd|tba|to be (?:decided|confirmed|defined))\b/i;
const placeholder = /\b(?:(?:tbd|tba|todo|to be (?:decided|confirmed|defined|discussed))\b|to confirm:)|\?\?\?|<[^>\n]{2,40}>|\[(?:insert|add|fill)[^\]]*\]/i;

export function vagueCriteria(criteria: string[], extraWords: string[] = []) {
  const own = extraWords.length ? new RegExp(`\\b(?:${extraWords.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i") : undefined;
  return criteria.filter((text) => (vague.test(text) || own?.test(text)) && !/\b\d+(?:\.\d+)?\s*(?:ms|s|sec|seconds?|%|px|rows?|items?|users?|mb|kb)\b/i.test(text));
}

/** The parts the application says a ticket of this kind must have, found by their words. */
function sectionChecks(description: string, kind: IssueKind, rules: TicketRules | undefined): ReadinessCheck[] {
  return sectionsFor(rules, kind).map((rule) => ({ id: rule.id, label: rule.label, passed: hasSection(description, rule), required: rule.required, detail: rule.hint }));
}

/** Checks a ticket can be judged without an agent: the parts of "ready" that are a fact about the text. */
export function checkStory(story: Pick<Story, "summary" | "description">, policy: ChecklistPolicy = defaultChecklistPolicy, kind: IssueKind = "story"): ReadinessCheck[] {
  const rules = policy.rules;
  const minCriteria = rules?.minCriteria ?? policy.minCriteria;
  const minDescriptionChars = rules?.minDescriptionChars ?? policy.minDescriptionChars;
  const description = story.description.trim();
  const criteria = extractCriteria(description);
  const unclear = vagueCriteria(criteria, rules?.extraVagueWords);
  const holes = description.match(placeholder) ?? rules?.extraPlaceholders?.map((source) => description.match(new RegExp(source, "i"))).find(Boolean) ?? null;
  const words = story.summary.trim().split(/\s+/).filter(Boolean).length;
  const titleMinWords = rules?.titleMinWords ?? 3;
  return [
    ...sectionChecks(description, kind, rules),
    {
      id: "description",
      label: "The description says what is needed and why",
      passed: description.length >= minDescriptionChars,
      required: true,
      detail: `The description is ${description.length} characters. Say who needs this, what they should be able to do, and why.`,
    },
    {
      id: "criteria",
      label: kind === "task" ? `At least ${minCriteria} thing that says it is done` : kind === "bug" ? `At least ${minCriteria} acceptance criterion that says when the bug is fixed` : `At least ${minCriteria} acceptance criteri${minCriteria === 1 ? "on" : "a"}`,
      passed: criteria.length >= minCriteria,
      required: true,
      detail:
        kind === "task"
          ? `Found ${criteria.length}. Add a "Done when" list where each item is something that can be checked.`
          : kind === "bug"
            ? `Found ${criteria.length}. Add an "Acceptance criteria" list that says when the bug is fixed: the wrong behavior no longer happens, and a test covers it.`
            : `Found ${criteria.length}. Add an "Acceptance criteria" list where each item is something a tester can see pass or fail.`,
    },
    {
      id: "testable",
      label: "Every criterion can be tested",
      passed: unclear.length === 0,
      required: true,
      detail: `These are too vague to test: ${unclear.map((text) => `"${text.slice(0, 80)}"`).join("; ")}. Say what is observed and, where it matters, how much.`,
    },
    {
      id: "placeholders",
      label: "No open placeholders",
      passed: !holes,
      required: true,
      detail: holes ? `The description still has "${holes[0]}". Replace it with the decision, or remove it.` : "",
    },
    {
      id: "title",
      label: "The title says what changes",
      passed: words >= titleMinWords,
      required: false,
      detail: `"${story.summary.trim()}" is ${words} word${words === 1 ? "" : "s"}. A reader should know what changes from the title alone.`,
    },
  ]
    .concat(
      titleRuleFor(rules, kind)
        ? (() => {
            const rule = titleRuleFor(rules, kind)!;
            return [{ id: "title-form", label: "The title follows the team's form", passed: titleFollows(story.summary, rule), required: rule.required, detail: `"${story.summary.trim()}": ${rule.hint}${rule.examples.length ? ` For example: ${rule.examples.map((item) => `"${item}"`).join("; ")}.` : ""}` }];
          })()
        : []
    )
    .map((check) => ({ ...check, detail: check.passed ? "" : check.detail }));
}
