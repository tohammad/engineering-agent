import { matchesAny } from "../../pipeline/integration/titles.js";

import type { Dimension } from "./report.js";

/**
 * How much a dimension matters for this change. A one-off script does not need to scale, so judging its scalability would
 * only lower a score that means nothing; a payment path needs more care than usual.
 */
export type Level = "skip" | "relaxed" | "normal" | "strict";

export const levels: Level[] = ["skip", "relaxed", "normal", "strict"];
export const levelLabel: Record<Level, string> = { skip: "Not assessed", relaxed: "Relaxed", normal: "Normal", strict: "Strict" };

/** How a level changes a dimension's weight. Skipped is out of the score altogether. */
export const levelMultiplier: Record<Level, number> = { skip: 0, relaxed: 0.5, normal: 1, strict: 1.75 };

/** The dimensions, in one place so the profile code does not import the report's own list. */
export const dimensionIds: Dimension[] = ["correctness", "tests", "security", "performance", "scalability", "maintainability", "clarity", "risk"];

export interface ReviewProfile {
  id: string;
  label: string;
  /** What kind of change this is. It is given to the reviewing agent, so it scores for this kind of change. */
  context: string;
  levels: Record<Dimension, Level>;
  /** The score a change of this kind should reach. Below it, the review says so and cannot approve without comment. */
  bar: number;
}

const all = (level: Level, overrides: Partial<Record<Dimension, Level>> = {}): Record<Dimension, Level> => ({
  correctness: level,
  tests: level,
  security: level,
  performance: level,
  scalability: level,
  maintainability: level,
  clarity: level,
  risk: level,
  ...overrides,
});

/** Profiles that need nothing from an application. An application can add its own or replace these by id. */
export const builtinProfiles: ReviewProfile[] = [
  { id: "standard", label: "Standard change", context: "An ordinary change to a service that stays in production and will be maintained by others.", levels: all("normal"), bar: 70 },
  {
    id: "one-time-script",
    label: "One-time script",
    context: "A script that is run once (or a handful of times) and then discarded, such as a data fix or a migration. Nobody will maintain it, and it does not need to be fast or to scale. It must do exactly the right thing the first time, because it may change real data and cannot easily be undone.",
    levels: all("normal", { performance: "skip", scalability: "skip", maintainability: "relaxed", clarity: "relaxed", tests: "relaxed", correctness: "strict", risk: "strict" }),
    bar: 60,
  },
  {
    id: "prototype",
    label: "Prototype or demo",
    context: "A prototype, spike or demo that proves an idea and will be rewritten before it ships. Speed of learning matters more than polish.",
    levels: all("relaxed", { performance: "skip", scalability: "skip", security: "normal", correctness: "normal" }),
    bar: 55,
  },
  {
    id: "hot-path",
    label: "Performance-critical path",
    context: "Code on a hot path or in a service that must handle heavy load: it runs very often, or on large amounts of data.",
    levels: all("normal", { performance: "strict", scalability: "strict", correctness: "strict" }),
    bar: 75,
  },
  {
    id: "security-sensitive",
    label: "Security-sensitive change",
    context: "A change to authentication, authorization, payments, personal data, secrets or anything else where a mistake exposes data or money.",
    levels: all("normal", { security: "strict", correctness: "strict", tests: "strict", risk: "strict" }),
    bar: 80,
  },
];

export interface ReviewRule {
  /** Every changed file must match one of these (globs, from the repository root) for the rule to apply. */
  paths: string[];
  profile: string;
}

export interface ReviewsPolicy {
  /** The profile used when none is asked for and no rule matches. */
  default: string;
  /** Added to the built-in profiles, or replacing one with the same id. */
  profiles: ReviewProfile[];
  rules: ReviewRule[];
  /** Who also reads a pull request for a second opinion: off, auto (an account on a different engine), or an account id. */
  secondOpinion: string;
}

export const defaultReviews: ReviewsPolicy = { default: "standard", profiles: [], rules: [], secondOpinion: "off" };

/** What a person asks for when starting a review. Anything left out comes from the profile. */
export interface ReviewRequest {
  profile?: string;
  levels?: Partial<Record<Dimension, Level>>;
  /** Extra words about this change, added to the profile's own. */
  context?: string;
}

/** The profile a review was done with, saved with it so the score can be read in its light. */
export interface AppliedProfile {
  id: string;
  label: string;
  context: string;
  levels: Record<Dimension, Level>;
  bar: number;
  /** requested: the person chose it. rule: the changed files matched an application rule. default: nothing else applied. */
  source: "requested" | "rule" | "default";
  /** For a rule, the paths it matched. */
  rule?: string[];
  /** Dimensions whose level the person changed from the profile's. */
  customised: Dimension[];
}

export function profilesFor(policy?: ReviewsPolicy): ReviewProfile[] {
  const own = new Map((policy?.profiles ?? []).map((profile) => [profile.id, profile]));
  return [...builtinProfiles.map((profile) => own.get(profile.id) ?? profile), ...(policy?.profiles ?? []).filter((profile) => !builtinProfiles.some((item) => item.id === profile.id))];
}

const isDimension = (value: string): value is Dimension => (dimensionIds as string[]).includes(value);
const isLevel = (value: string): value is Level => (levels as string[]).includes(value);

/** "performance:skip, tests:strict" (or with =) into levels. A name it does not know is an error, so a typo cannot quietly change nothing. */
export function parseLevels(text: string): Partial<Record<Dimension, Level>> {
  const out: Partial<Record<Dimension, Level>> = {};
  for (const part of text.split(",").map((item) => item.trim()).filter(Boolean)) {
    const [name, level, extra] = part.split(/[:=]/).map((item) => item.trim().toLowerCase());
    if (!name || !level || extra !== undefined) throw new Error(`"${part}" is not dimension:level. Example: performance:skip,tests:strict.`);
    const dimension = name === "scope" || name === "clarity-and-scope" ? "clarity" : name === "maintainable" ? "maintainability" : name;
    if (!isDimension(dimension)) throw new Error(`"${name}" is not a dimension. Use ${dimensionIds.join(", ")}.`);
    const wanted = level === "off" || level === "ignore" || level === "none" ? "skip" : level === "low" ? "relaxed" : level === "high" ? "strict" : level;
    if (!isLevel(wanted)) throw new Error(`"${level}" is not a level. Use ${levels.join(", ")}.`);
    out[dimension] = wanted;
  }
  return out;
}

/** Levels in a request body: an object of dimension to level. */
export function levelsFromObject(value: unknown): Partial<Record<Dimension, Level>> {
  if (value === undefined || value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) throw new Error("levels must be an object such as { performance: \"skip\" }.");
  return parseLevels(Object.entries(value as Record<string, unknown>).map(([key, level]) => `${key}:${String(level)}`).join(","));
}

/**
 * The profile for a review: the one asked for, else the first rule whose paths cover every changed file, else the
 * application's default. A person's own levels and words are applied on top, and what they changed is remembered.
 */
export function applyProfile(policy: ReviewsPolicy | undefined, request: ReviewRequest, changedFiles: string[]): AppliedProfile {
  const all = profilesFor(policy);
  const find = (id: string) => {
    const found = all.find((profile) => profile.id === id);
    if (!found) throw new Error(`There is no review profile "${id}". Use one of: ${all.map((profile) => profile.id).join(", ")}.`);
    return found;
  };
  let base: ReviewProfile;
  let source: AppliedProfile["source"];
  let rule: string[] | undefined;
  if (request.profile) {
    base = find(request.profile);
    source = "requested";
  } else {
    const matched = changedFiles.length > 0 ? (policy?.rules ?? []).find((item) => changedFiles.every((file) => matchesAny(item.paths, file))) : undefined;
    base = find(matched?.profile ?? policy?.default ?? defaultReviews.default);
    source = matched ? "rule" : "default";
    rule = matched?.paths;
  }
  const merged = { ...base.levels };
  const customised: Dimension[] = [];
  for (const [dimension, level] of Object.entries(request.levels ?? {}) as Array<[Dimension, Level]>) {
    if (merged[dimension] !== level) customised.push(dimension);
    merged[dimension] = level;
  }
  if (Object.values(merged).every((level) => level === "skip")) throw new Error("Every dimension is set to Not assessed, so there would be nothing to review. Leave at least one on.");
  const extra = request.context?.trim().slice(0, 600);
  return { id: base.id, label: base.label, context: extra ? `${base.context} ${extra}` : base.context, levels: merged, bar: base.bar, source, ...(rule ? { rule } : {}), customised };
}

const text = (value: unknown) => String(value ?? "").trim();

/** A request body's profile, levels and context, checked now so a mistake is an error before the review starts. */
export function reviewRequestFrom(body: Record<string, unknown>, policy?: ReviewsPolicy): ReviewRequest {
  const profile = text(body.profile).toLowerCase();
  if (profile && !profilesFor(policy).some((item) => item.id === profile)) throw new Error(`There is no review profile "${profile}". Use one of: ${profilesFor(policy).map((item) => item.id).join(", ")}.`);
  return { ...(profile ? { profile } : {}), levels: levelsFromObject(body.levels), ...(text(body.context) ? { context: text(body.context).slice(0, 600) } : {}) };
}

/** Reads the `reviews:` part of policy.yaml. Mistakes are errors, so a typo cannot silently change how a pull request is judged. */
export function normalizeReviews(raw: Record<string, any> | undefined, source = "policy.yaml"): ReviewsPolicy {
  if (!raw) return defaultReviews;
  const profiles: ReviewProfile[] = [];
  const known = new Map(builtinProfiles.map((profile) => [profile.id, profile]));
  (Array.isArray(raw.profiles) ? raw.profiles : []).forEach((item: Record<string, any>, index: number) => {
    const where = `${source} reviews.profiles[${index}]`;
    const id = text(item?.id).toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,40}$/.test(id)) throw new Error(`${where} has an invalid id "${text(item?.id)}". Use lower-case words and hyphens.`);
    const parent = item.extends === undefined ? known.get("standard")! : known.get(text(item.extends).toLowerCase());
    if (!parent) throw new Error(`${where} (${id}) extends "${text(item.extends)}", which is not a built-in profile or one defined above it.`);
    const merged = { ...parent.levels };
    for (const [name, level] of Object.entries(item.levels ?? {})) {
      const parsed = parseLevels(`${name}:${String(level)}`);
      Object.assign(merged, parsed);
    }
    const bar = item.bar === undefined ? parent.bar : Number(item.bar);
    if (!Number.isFinite(bar) || bar < 0 || bar > 100) throw new Error(`${where} (${id}) has bar "${item.bar}". Use 0 to 100.`);
    const profile: ReviewProfile = { id, label: text(item.label) || id, context: text(item.context) || parent.context, levels: merged, bar };
    profiles.push(profile);
    known.set(id, profile);
  });
  const rules: ReviewRule[] = (Array.isArray(raw.rules) ? raw.rules : []).map((item: Record<string, any>, index: number) => {
    const where = `${source} reviews.rules[${index}]`;
    const paths = (Array.isArray(item?.paths) ? item.paths : []).map(text).filter(Boolean);
    if (paths.length === 0) throw new Error(`${where} needs paths: a list of globs such as scripts/**.`);
    const profile = text(item.profile).toLowerCase();
    if (!known.has(profile)) throw new Error(`${where} names the profile "${item.profile}", which does not exist. Use one of: ${[...known.keys()].join(", ")}.`);
    return { paths, profile };
  });
  const fallback = raw.default === undefined ? defaultReviews.default : text(raw.default).toLowerCase();
  if (!known.has(fallback)) throw new Error(`${source} reviews.default is "${raw.default}", which is not a profile. Use one of: ${[...known.keys()].join(", ")}.`);
  const second = raw.second_opinion === undefined ? defaultReviews.secondOpinion : text(raw.second_opinion).toLowerCase();
  if (!second || /\s/.test(second)) throw new Error(`${source} reviews.second_opinion is "${raw.second_opinion}". Use off, auto, or an account id from accounts.yaml.`);
  return { default: fallback, profiles, rules, secondOpinion: second };
}
