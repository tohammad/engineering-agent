/** One collection of the application's database that the data guide may ask questions of. */
export interface DataCollection {
  name: string;
  /** What is in it, in a sentence the agent uses to pick the right collection. */
  about: string;
  /** The fields a question may use, or "*" for every field except the masked ones. */
  fields: string[] | "*";
  /** Personal or secret fields (emails, phone numbers, names of people, keys). They are never used in a question and never come back in an answer. */
  masked: string[];
  /** Fields whose distinct values may be listed, such as a status or a country code. Other fields can be counted and grouped but not listed. */
  categorical: string[];
}

/** What the data guide may read from the database, and how much. */
export interface DataGuidePolicy {
  database: string;
  /** The environment variable that holds the connection string. It should belong to a read-only user, ideally on a secondary. */
  urlEnv: string;
  collections: DataCollection[];
  /** true: a question may return documents (up to maxRows). false: only counts, distinct values of categorical fields and grouped totals. */
  allowRows: boolean;
  maxRows: number;
  maxTimeMs: number;
  /** How many queries one question may run. */
  maxQueries: number;
  /** A file in the application's folder with what the fields mean, kept by the team. */
  glossary?: string;
}

const text = (value: unknown) => String(value ?? "").trim();
const names = (value: unknown): string[] => (Array.isArray(value) ? value.map(text).filter(Boolean) : []);
const whole = (value: unknown, fallback: number, where: string, min: number, max: number) => {
  if (value === undefined || value === null || text(value) === "") return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${where} must be a whole number from ${min} to ${max}, not "${text(value)}".`);
  return number;
};

/** Reads the `data:` part of an application's policy.yaml. Mistakes are errors, so a typo cannot quietly open a collection. */
export function normalizeData(raw: Record<string, any> | undefined, source = "policy.yaml"): DataGuidePolicy | undefined {
  if (!raw) return undefined;
  const where = `${source} data`;
  const list = Array.isArray(raw.collections) ? (raw.collections as Array<Record<string, any>>) : [];
  if (list.length === 0) throw new Error(`${where} needs collections: at least one collection the guide may ask about.`);
  const seen = new Set<string>();
  const collections = list.map((item, index) => {
    const name = text(item?.name);
    if (!/^[A-Za-z][A-Za-z0-9_.-]*$/.test(name)) throw new Error(`${where}.collections[${index}] has an invalid name "${name}".`);
    if (seen.has(name)) throw new Error(`${where}.collections lists "${name}" more than once.`);
    seen.add(name);
    const fields = item.fields === undefined || item.fields === "*" ? ("*" as const) : names(item.fields);
    const masked = names(item.masked);
    const categorical = names(item.categorical);
    if (fields !== "*") for (const field of masked) if (fields.includes(field)) throw new Error(`${where}.collections[${index}] (${name}) lists "${field}" as both allowed and masked.`);
    for (const field of categorical) if (masked.includes(field)) throw new Error(`${where}.collections[${index}] (${name}) lists "${field}" as both categorical and masked.`);
    return { name, about: text(item.about), fields, masked, categorical };
  });
  return {
    database: text(raw.database) || "shop",
    urlEnv: text(raw.url_env) || "DATA_GUIDE_MONGODB_URL",
    collections,
    allowRows: raw.allow_rows === true,
    maxRows: whole(raw.max_rows, 50, `${where}.max_rows`, 1, 500),
    maxTimeMs: whole(raw.max_time_ms, 10_000, `${where}.max_time_ms`, 1000, 60_000),
    maxQueries: whole(raw.max_queries, 4, `${where}.max_queries`, 1, 10),
    ...(text(raw.glossary) ? { glossary: text(raw.glossary) } : {}),
  };
}
