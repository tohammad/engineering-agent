/**
 * What an application says about the tracker fields the agent may fill: the field names its tracker uses, how a size becomes points and
 * an estimate, what a story's quality rating is called, which component a path belongs to, and which release a branch means. These are
 * the team's own conventions, so they are written here and not in the engine. Every value the agent writes comes from this and is only
 * written to a field that is empty.
 */
export type FieldKey = "points" | "estimate" | "rating" | "vertical" | "fixVersions" | "components" | "devStart" | "endDate" | "size" | "value";

export interface SizeRule {
  /** Story points for this size. */
  points?: number;
  /** The original estimate in the tracker's own words ("4h", "1d"). */
  estimate?: string;
  /** What the size means, in a sentence the agent uses to choose one. */
  about?: string;
}

export interface FieldPlan {
  /** The tracker's name for each field. A key with no name is never filled. */
  names: Partial<Record<FieldKey, string>>;
  /** XS to XL, as the team uses them. */
  sizes: Record<string, SizeRule>;
  /** A story's quality rating by how much of the format it followed when it was written, best first. */
  ratings: Array<{ min: number; value: string }>;
  /** A path in the story's technical notes (a regular expression) and the component it means. */
  components: Array<{ path: string; name: string }>;
  /** A branch (a regular expression) and the release version it means, with $1 for what the expression captured. */
  fixVersions: Array<{ branch: string; version: string }>;
  /** What each product area is for, so the agent can choose one from the tracker's list. Empty leaves the choice out. */
  verticals: Record<string, string>;
}

const text = (value: unknown) => String(value ?? "").trim();
const KEYS: FieldKey[] = ["points", "estimate", "rating", "vertical", "fixVersions", "components", "devStart", "endDate", "size", "value"];

function expression(source: string, where: string) {
  try {
    return new RegExp(source, "i");
  } catch {
    throw new Error(`${where} has "${source}", which is not a valid regular expression.`);
  }
}

/** Reads the `fields:` part of an application's policy.yaml. Mistakes are errors, so a typo cannot silently write the wrong value. */
export function normalizeFieldPlan(raw: Record<string, any> | undefined, source = "policy.yaml"): FieldPlan | undefined {
  if (!raw) return undefined;
  const where = `${source} fields`;
  const names: FieldPlan["names"] = {};
  for (const [key, value] of Object.entries((raw.names ?? {}) as Record<string, unknown>)) {
    if (!KEYS.includes(key as FieldKey)) throw new Error(`${where}.names has "${key}". Use ${KEYS.join(", ")}.`);
    if (text(value)) names[key as FieldKey] = text(value);
  }
  const sizes: FieldPlan["sizes"] = {};
  for (const [size, rule] of Object.entries((raw.sizes ?? {}) as Record<string, Record<string, unknown>>)) {
    const points = rule?.points === undefined ? undefined : Number(rule.points);
    if (points !== undefined && !(points >= 0)) throw new Error(`${where}.sizes.${size}.points must be a number, 0 or more.`);
    sizes[size.toUpperCase()] = { ...(points !== undefined ? { points } : {}), ...(text(rule?.estimate) ? { estimate: text(rule.estimate) } : {}), ...(text(rule?.about) ? { about: text(rule.about) } : {}) };
  }
  const ratings = (Array.isArray(raw.ratings) ? raw.ratings : []).map((item: Record<string, unknown>, index: number) => {
    const min = Number(item?.min);
    if (!(min >= 0 && min <= 100) || !text(item?.value)) throw new Error(`${where}.ratings[${index}] needs min (0 to 100) and value.`);
    return { min, value: text(item.value) };
  }).sort((a: { min: number }, b: { min: number }) => b.min - a.min);
  const components = (Array.isArray(raw.components) ? raw.components : []).map((item: Record<string, unknown>, index: number) => {
    if (!text(item?.path) || !text(item?.name)) throw new Error(`${where}.components[${index}] needs path and name.`);
    expression(text(item.path), `${where}.components[${index}].path`);
    return { path: text(item.path), name: text(item.name) };
  });
  const fixVersions = (Array.isArray(raw.fix_versions) ? raw.fix_versions : []).map((item: Record<string, unknown>, index: number) => {
    if (!text(item?.branch) || !text(item?.version)) throw new Error(`${where}.fix_versions[${index}] needs branch and version.`);
    expression(text(item.branch), `${where}.fix_versions[${index}].branch`);
    return { branch: text(item.branch), version: text(item.version) };
  });
  const verticals: Record<string, string> = {};
  for (const [name, about] of Object.entries((raw.verticals ?? {}) as Record<string, unknown>)) verticals[name] = text(about);
  return { names, sizes, ratings, components, fixVersions, verticals };
}
