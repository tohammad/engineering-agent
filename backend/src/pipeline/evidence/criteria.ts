import { CompletionReport, CriterionClaim, Story } from "../../types.js";

export interface Criterion {
  /** KEY#n, where n counts the story's acceptance criteria from 1. */
  id: string;
  story: string;
  text: string;
}

// A task lists what makes it done; a bug lists when it is fixed. Both are the criteria the run is checked against.
const heading = /acceptance\s+criteri(?:a|on)|done\s+when|definition\s+of\s+done|completion\s+criteria/i;
const listItem = /^\s*(?:[-*•]|\d+[.)]|AC\s*\d+\s*[:.)-])\s+(?:\[[ xX]\]\s+)?(.+)/i;
// A line that starts another section of the description ends the list.
const otherSection = /^\s*(?:#{1,6}\s|\*{2}[^*]+\*{2}\s*:?\s*$|(?:out of scope|why it matters|technical notes?|notes?|dependencies|context|background)\s*:?\s*$)/i;

/** The acceptance criteria written in a story's description, in order. A story with none gives an empty list. */
export function extractCriteria(description: string): string[] {
  const lines = description.split(/\r?\n/);
  const start = lines.findIndex((line) => heading.test(line));
  if (start < 0) return [];
  const items: string[] = [];
  // Text on the heading's own line, after a colon, is the first criterion.
  const inline = lines[start].replace(/[*_#`]/g, "").match(/(?:acceptance\s+criteri(?:a|on)|done\s+when|definition\s+of\s+done|completion\s+criteria)\s*:\s*(\S.*)$/i);
  if (inline) items.push(inline[1].trim());
  for (const line of lines.slice(start + 1)) {
    if (otherSection.test(line) && !heading.test(line)) break;
    const match = line.match(listItem);
    if (match?.[1].trim()) items.push(match[1].replace(/\*{2}/g, "").trim());
    else if (items.length > 0 && /^\s{2,}\S/.test(line) && !listItem.test(line)) items[items.length - 1] += ` ${line.trim()}`;
  }
  return items;
}

/** Every criterion of the run's stories, with stable ids the agent and the reviewers refer to. */
export function criteriaOf(stories: Array<Pick<Story, "key" | "description">>): Criterion[] {
  return stories.flatMap((story) => extractCriteria(story.description).map((text, index) => ({ id: `${story.key}#${index + 1}`, story: story.key, text })));
}

/** The numbered list given to the agent and the reviewers. Empty when the stories have no criteria. */
export function criteriaPrompt(criteria: Criterion[]) {
  return criteria.map((item) => `- ${item.id}: ${item.text}`).join("\n");
}

/** A criterion id as an agent wrote it, such as "2", "AC2", or "PROJ-1#2", as the id of one of the criteria. */
export function resolveCriterionId(raw: unknown, criteria: Criterion[]): string | undefined {
  const text = String(raw ?? "").trim();
  if (!text) return undefined;
  const exact = criteria.find((item) => item.id.toLowerCase() === text.toLowerCase());
  if (exact) return exact.id;
  const number = text.match(/(\d+)\s*$/)?.[1];
  if (!number) return undefined;
  const matches = criteria.filter((item) => item.id.endsWith(`#${Number(number)}`));
  // A bare number is only unambiguous when one story is being run.
  return matches.length === 1 ? matches[0].id : undefined;
}

const list = (value: unknown) => (Array.isArray(value) ? value.map((item) => String(item).trim()).filter(Boolean) : []);

/** The agent's claims from its completion report. Claims about a criterion that does not exist are dropped. */
export function claimsFromReport(report: CompletionReport | null, criteria: Criterion[]): CriterionClaim[] {
  const claims = new Map<string, CriterionClaim>();
  for (const item of Array.isArray(report?.criteriaCoverage) ? report!.criteriaCoverage! : []) {
    const id = resolveCriterionId(item?.id, criteria);
    if (!id) continue;
    const claim = claims.get(id) ?? { id, files: [], tests: [] };
    claim.files = [...new Set([...claim.files, ...list(item.files)])];
    claim.tests = [...new Set([...claim.tests, ...list(item.tests)])];
    if (item.note) claim.note = String(item.note).trim();
    claims.set(id, claim);
  }
  return [...claims.values()];
}

/** Later claims add to earlier ones, so a fix after a review does not erase what the first pass mapped. */
export function mergeClaims(existing: CriterionClaim[] | undefined, added: CriterionClaim[]): CriterionClaim[] {
  const merged = new Map((existing ?? []).map((claim) => [claim.id, claim]));
  for (const claim of added) {
    const before = merged.get(claim.id);
    merged.set(claim.id, before ? { id: claim.id, files: [...new Set([...before.files, ...claim.files])], tests: [...new Set([...before.tests, ...claim.tests])], note: claim.note ?? before.note } : claim);
  }
  return [...merged.values()];
}
