/** One difference between two JSON values, at a path such as `contact_information.website` or `unspsc_codes[]`. */
export interface JsonChange {
  path: string;
  kind: "removed" | "added" | "changed";
  before?: unknown;
  after?: unknown;
}

const isObject = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isPlain = (value: unknown) => value === null || typeof value !== "object";

/** An empty value: nothing, an empty text, an empty list. A field that went from a value to one of these was emptied. */
export const isEmptyValue = (value: unknown) => value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0);

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The most differences listed, so a very different pair of values stays readable. */
const limit = 300;

/**
 * What changed from `before` to `after`: fields removed, added or changed, by their path, depth first. A list of plain values is compared by value
 * (which codes were added or removed), any other list by position. Fields that are the same are not listed.
 */
export function diffJson(before: unknown, after: unknown, path = "", changes: JsonChange[] = []): JsonChange[] {
  if (changes.length >= limit || same(before, after)) return changes;

  if (isObject(before) && isObject(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (changes.length >= limit) break;
      const next = path ? `${path}.${key}` : key;
      if (!(key in after)) changes.push({ path: next, kind: "removed", before: before[key] });
      else if (!(key in before)) changes.push({ path: next, kind: "added", after: after[key] });
      else diffJson(before[key], after[key], next, changes);
    }
    return changes;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    if (before.every(isPlain) && after.every(isPlain)) {
      const kept = new Set(after.map((item) => JSON.stringify(item)));
      const had = new Set(before.map((item) => JSON.stringify(item)));
      for (const item of before) if (changes.length < limit && !kept.has(JSON.stringify(item))) changes.push({ path: `${path}[]`, kind: "removed", before: item });
      for (const item of after) if (changes.length < limit && !had.has(JSON.stringify(item))) changes.push({ path: `${path}[]`, kind: "added", after: item });
      return changes;
    }
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) {
      if (changes.length >= limit) break;
      const next = `${path}[${index}]`;
      if (index >= after.length) changes.push({ path: next, kind: "removed", before: before[index] });
      else if (index >= before.length) changes.push({ path: next, kind: "added", after: after[index] });
      else diffJson(before[index], after[index], next, changes);
    }
    return changes;
  }

  changes.push({ path: path || "(value)", kind: "changed", before, after });
  return changes;
}
