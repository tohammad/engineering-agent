import type { FieldPlan } from "../../platform/policy/fields.js";
import type { Story } from "../../types.js";

export interface PlannedFields {
  /** Field name to the value to write. Only fields that are empty on the story. */
  values: Record<string, string | number | string[]>;
  /** One line each for the comment: what was filled and why, and what was left alone. */
  notes: string[];
}

/** The names of the fields the plan may fill, so the story is read with them and what is already there is known. */
export function planFieldNames(plan: FieldPlan | undefined) {
  return plan ? Object.values(plan.names).filter(Boolean) : [];
}

const empty = (story: Story, name: string | undefined) => !name || !(story.fields?.[name.toLowerCase()] ?? "").trim();
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The code paths a story names in backticks (ui/src/..., node/...), which say which part of the product it changes. */
export function pathsIn(text: string) {
  return [...new Set([...text.matchAll(/`([\w./@-]+\/[\w./@-]*)`/g)].map((match) => match[1]))];
}

/**
 * What to put in the tracker fields of a story, from the team's conventions (the application's field plan) and from what the rewrite
 * said about the story. Only a field that is empty is ever filled, a value that is not one the tracker offers is left out, and every
 * choice is written down in a note, so a person sees what was filled and why and can change it.
 */
export function planFields(input: {
  plan: FieldPlan;
  story: Story;
  /** What the rewrite said: the size, the business value, the product area, and how well the story followed the format as it was written. */
  said: { size?: string; value?: string; vertical?: string; writtenScore?: { passed: number; total: number } };
  /** The branches the story builds on, for the release. */
  branches: string[];
  /** The text of the rewritten story, where its paths are named. */
  text: string;
  /** What the tracker offers, so a name that does not exist is not written. Absent means it was not asked for, and the choice is not checked. */
  offered?: { verticals?: string[]; fixVersions?: string[]; components?: string[] };
}): PlannedFields {
  const { plan, story, said } = input;
  const values: PlannedFields["values"] = {};
  const notes: string[] = [];
  const left: string[] = [];
  const names = plan.names;
  const put = (name: string | undefined, value: string | number | string[], note: string) => {
    if (!name) return;
    values[name] = value;
    notes.push(`${name}: ${Array.isArray(value) ? value.join(", ") : value} (${note})`);
  };
  const size = (said.size ?? "").toUpperCase();
  const rule = plan.sizes[size];

  if (size && rule) {
    if (names.points && rule.points !== undefined) {
      if (empty(story, names.points)) put(names.points, rule.points, `size ${size}`);
      else left.push(`${names.points} (already ${story.fields?.[names.points.toLowerCase()]})`);
    }
    if (names.estimate && rule.estimate) {
      if (!story.originalEstimate) put(names.estimate, rule.estimate, `size ${size}`);
      else left.push(`${names.estimate} (already ${story.originalEstimate})`);
    }
  }
  if (names.size && size && empty(story, names.size)) put(names.size, size, "the agent's reading of the effort to build and test it");
  if (names.value && said.value && empty(story, names.value)) put(names.value, capital(said.value), "the agent's reading, from what the story says");

  if (names.rating && said.writtenScore && said.writtenScore.total > 0 && plan.ratings.length > 0) {
    const percent = Math.round((said.writtenScore.passed / said.writtenScore.total) * 100);
    const rating = plan.ratings.find((item) => percent >= item.min);
    if (rating && empty(story, names.rating)) put(names.rating, rating.value, `the story as it was written followed ${said.writtenScore.passed} of ${said.writtenScore.total} format checks`);
    else if (rating) left.push(`${names.rating} (already ${story.fields?.[names.rating.toLowerCase()]})`);
  }

  if (names.vertical && said.vertical && empty(story, names.vertical)) {
    const offered = input.offered?.verticals;
    const match = offered ? offered.find((item) => item.toLowerCase() === said.vertical!.toLowerCase()) : said.vertical;
    if (match) put(names.vertical, match, "the product area the story belongs to");
    else notes.push(`${names.vertical}: left empty (the agent suggested "${said.vertical}", which is not one of the tracker's options)`);
  }

  if (names.fixVersions && (story.fixVersions ?? []).length === 0) {
    for (const branch of input.branches) {
      const hit = plan.fixVersions.map((item) => ({ item, match: new RegExp(item.branch, "i").exec(branch) })).find((entry) => entry.match);
      if (!hit?.match) continue;
      const version = hit.item.version.replace(/\$(\d)/g, (_, index) => hit.match![Number(index)] ?? "");
      const offered = input.offered?.fixVersions;
      if (!offered || offered.some((item) => item.toLowerCase() === version.toLowerCase())) put(names.fixVersions, [offered?.find((item) => item.toLowerCase() === version.toLowerCase()) ?? version], `from the branch ${branch}`);
      else notes.push(`${names.fixVersions}: left empty (the branch ${branch} means ${version}, which does not exist in the tracker; versions are never created here)`);
      break;
    }
  } else if (names.fixVersions && (story.fixVersions ?? []).length > 0) left.push(`${names.fixVersions} (already ${(story.fixVersions ?? []).join(", ")})`);

  if (names.components && (story.components ?? []).length === 0 && plan.components.length > 0) {
    const found = new Map<string, string>();
    for (const path of pathsIn(input.text)) for (const rule of plan.components) if (new RegExp(rule.path, "i").test(path) && !found.has(rule.name)) found.set(rule.name, path);
    const offered = input.offered?.components;
    const usable = [...found.keys()].filter((name) => !offered || offered.some((item) => item.toLowerCase() === name.toLowerCase()));
    if (usable.length > 0) put(names.components, usable, `from the code it names, such as ${found.get(usable[0])}`);
  } else if (names.components && (story.components ?? []).length > 0) left.push(`${names.components} (already ${(story.components ?? []).join(", ")})`);

  if (left.length > 0) notes.push(`Left as they were: ${left.join("; ")}`);
  return { values, notes };
}

/**
 * The planned values that are still for empty fields, read again from the story as it is now. A person may have filled one between the
 * rewrite and the moment it was applied, and that value wins.
 */
export function stillEmpty(plan: FieldPlan, story: Story, values: PlannedFields["values"]): PlannedFields["values"] {
  const names = plan.names;
  const filled = (name: string) => {
    if (name === names.fixVersions) return (story.fixVersions ?? []).length > 0;
    if (name === names.components) return (story.components ?? []).length > 0;
    if (name === names.estimate) return Boolean(story.originalEstimate);
    return !empty(story, name);
  };
  return Object.fromEntries(Object.entries(values).filter(([name]) => !filled(name)));
}

/**
 * The rating a story gets from its readiness score when it is groomed, without a rewrite: the score is how much of the format the story, as written, followed.
 * Only for a story whose rating field is empty. Returns the field name and the value, or nothing.
 */
export function ratingFromScore(plan: FieldPlan | undefined, story: Story, score: number): { name: string; value: string; note: string } | undefined {
  const name = plan?.names.rating;
  if (!plan || !name || plan.ratings.length === 0 || !empty(story, name)) return undefined;
  const rating = plan.ratings.find((item) => score >= item.min);
  return rating ? { name, value: rating.value, note: `${name}: ${rating.value} (the story as written scored ${score} of 100 on the format checks)` } : undefined;
}
