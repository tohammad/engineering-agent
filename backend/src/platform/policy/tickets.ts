import type { IssueKind } from "../../pipeline/grooming/kinds.js";

/** One part a ticket must (or should) have, found by words in its text. */
export interface SectionRule {
  id: string;
  /** What it is called to the person writing the ticket. */
  label: string;
  /** Regular expressions, any of which finds the section in the text. Case does not matter. */
  match: string[];
  /** The section also counts as present when the text has at least this many numbered lines (such as steps). */
  minNumberedLines?: number;
  /** A missing required section stops the ticket. A missing advisory one only lowers the score a little and is said. */
  required: boolean;
  /** What to tell the author when it is missing. */
  hint: string;
}

/** How a title of this kind of ticket must read, so every one says who it is for in the same way. */
export interface TitleRule {
  /** A regular expression the title must match (case does not matter), such as one that starts with a role. */
  pattern: string;
  /** A missing match stops the ticket (true) or only lowers the score and is said (false). */
  required: boolean;
  /** What to tell the author, and what the agent follows when it writes a title. */
  hint: string;
  /** Titles that read right, shown to the author and given to the agent. */
  examples: string[];
}

export interface KindRules {
  /** How the title must read. */
  title?: TitleRule;
  /** Replaces the sections the engine checks for this kind. */
  sections?: SectionRule[];
  /** Advice to the author, one line each, in place of the engine's. The template's headings are listed before it. */
  guide?: string[];
}

/** What the application says a good ticket is. Anything it leaves out is the engine's default. */
export interface TicketRules {
  minDescriptionChars?: number;
  minCriteria?: number;
  titleMinWords?: number;
  /** Words or phrases that make an acceptance criterion untestable, besides the engine's. */
  extraVagueWords?: string[];
  /** Regular expressions for text that shows a ticket is unfinished, besides the engine's (TBD, <placeholder>). */
  extraPlaceholders?: string[];
  kinds: Partial<Record<IssueKind, KindRules>>;
}

const stepsMatch = ["steps?\\s+to\\s+reproduce", "how\\s+to\\s+reproduce", "reproduction\\s+steps?", "repro\\s+steps?"];

/** What the engine checks when an application says nothing: a bug has steps, what should happen, what happens, and where. */
export const defaultTicketRules: TicketRules = {
  kinds: {
    bug: {
      sections: [
        { id: "steps", label: "Steps to reproduce", match: stepsMatch, minNumberedLines: 2, required: true, hint: 'No steps to reproduce. Add a "Steps to reproduce" list where each step is one action, starting from a known place (the login page, an API call).' },
        { id: "expected", label: "What should happen", match: ["\\bexpected\\b"], required: true, hint: 'No "Expected behavior". Say what should happen, with the exact text or value.' },
        { id: "actual", label: "What happens instead", match: ["\\b(actual|instead|currently|observed)\\b"], required: true, hint: 'No "Actual behavior". Say what happens now, with the exact error text or wrong value.' },
        { id: "environment", label: "Where it happens", match: ["\\b(environment|env\\b|version|build|browser|tenant|entity|role|local|dev|sandbox|uat|prod(?:uction)?)\\b"], required: false, hint: "No environment. Say where it happens (local, dev, sandbox, uat, prod), the version or build, the role, and the browser for a screen." },
      ],
    },
  },
};

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown) => (Array.isArray(value) ? value.map(text).filter(Boolean) : typeof value === "string" && value.trim() ? [value.trim()] : []);

function regex(source: string, where: string) {
  try {
    return new RegExp(source, "i");
  } catch {
    throw new Error(`${where} has "${source}", which is not a valid regular expression.`);
  }
}

function section(raw: Record<string, unknown>, where: string): SectionRule {
  const id = text(raw.id).toLowerCase();
  if (!/^[a-z][a-z0-9_-]*$/.test(id)) throw new Error(`${where} has an invalid id "${text(raw.id)}". Use lower-case words, such as steps.`);
  const label = text(raw.label) || id;
  const match = list(raw.match);
  const minNumberedLines = Number(raw.numbered_lines ?? raw.minNumberedLines);
  if (match.length === 0 && !(minNumberedLines > 0)) throw new Error(`${where} (${id}) needs match: a word or pattern that finds the section.`);
  for (const source of match) regex(source, `${where} (${id})`);
  return {
    id,
    label,
    match,
    ...(minNumberedLines > 0 ? { minNumberedLines } : {}),
    required: raw.required !== false,
    hint: text(raw.hint) || `No "${label}". Add it.`,
  };
}

/** Reads the `tickets:` part of an application's policy.yaml. Mistakes are errors, so a typo cannot silently weaken a rule. */
export function normalizeTicketRules(raw: Record<string, any> | undefined, source = "policy.yaml"): TicketRules {
  const rules: TicketRules = { kinds: {} };
  if (!raw) return rules;
  const number = (value: unknown, name: string) => {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) throw new Error(`${source} tickets.${name} must be a number, 0 or more.`);
    return n;
  };
  const minDescriptionChars = number(raw.min_description_chars, "min_description_chars");
  const minCriteria = number(raw.min_criteria, "min_criteria");
  const titleMinWords = number(raw.title_min_words, "title_min_words");
  if (minDescriptionChars !== undefined) rules.minDescriptionChars = minDescriptionChars;
  if (minCriteria !== undefined) rules.minCriteria = minCriteria;
  if (titleMinWords !== undefined) rules.titleMinWords = titleMinWords;
  const vague = list(raw.extra_vague_words);
  if (vague.length) rules.extraVagueWords = vague;
  const placeholders = list(raw.extra_placeholders);
  for (const item of placeholders) regex(item, `${source} tickets.extra_placeholders`);
  if (placeholders.length) rules.extraPlaceholders = placeholders;
  for (const kind of ["story", "bug", "task"] as const) {
    const own = raw[kind];
    if (!own) continue;
    const where = `${source} tickets.${kind}`;
    const sections = Array.isArray(own.sections) ? (own.sections as Array<Record<string, unknown>>).map((item, index) => section(item ?? {}, `${where}.sections[${index}]`)) : undefined;
    if (sections) {
      const seen = new Set<string>();
      for (const item of sections) {
        if (seen.has(item.id)) throw new Error(`${where}.sections lists "${item.id}" more than once.`);
        seen.add(item.id);
      }
    }
    const guide = list(own.guide);
    let title: TitleRule | undefined;
    if (own.title) {
      const pattern = text(own.title.pattern);
      if (!pattern) throw new Error(`${where}.title needs pattern: a regular expression the title must match.`);
      regex(pattern, `${where}.title`);
      title = { pattern, required: own.title.required !== false, hint: text(own.title.hint) || "The title does not follow the team's form.", examples: list(own.title.examples) };
    }
    rules.kinds[kind] = { ...(sections ? { sections } : {}), ...(guide.length ? { guide } : {}), ...(title ? { title } : {}) };
  }
  return rules;
}

/** The sections for a kind: the application's, or the engine's when it names none. */
export function sectionsFor(rules: TicketRules | undefined, kind: IssueKind): SectionRule[] {
  return rules?.kinds[kind]?.sections ?? defaultTicketRules.kinds[kind]?.sections ?? [];
}

/** Whether the text has the section. */
export function hasSection(description: string, rule: SectionRule) {
  if (rule.match.some((source) => new RegExp(source, "i").test(description))) return true;
  return Boolean(rule.minNumberedLines) && (description.match(/^\s*\d+[.)]\s+\S/gm) ?? []).length >= rule.minNumberedLines!;
}

/** The title rule for a kind, when the application has one. */
export function titleRuleFor(rules: TicketRules | undefined, kind: IssueKind): TitleRule | undefined {
  return rules?.kinds[kind]?.title;
}

/** Whether a title follows the rule. A title is judged on its own, without any ticket number in front. */
export function titleFollows(title: string, rule: TitleRule) {
  return new RegExp(rule.pattern, "i").test(title.replace(/^\s*[A-Z][A-Z0-9_]*-\d+[\s:.-]+/, "").trim());
}

/** The application's advice to the author, with its title rule first, so the guide and the rewrite say the same thing. */
export function guideOf(rules: TicketRules | undefined, kind: IssueKind): string[] | undefined {
  const own = rules?.kinds[kind]?.guide;
  const title = titleRuleFor(rules, kind);
  const line = title ? `Title: ${title.hint}${title.examples.length ? ` For example: ${title.examples.map((item) => `"${item}"`).join("; ")}.` : ""}` : undefined;
  if (!own?.length && !line) return undefined;
  return [...(line ? [line] : []), ...(own ?? [])];
}
