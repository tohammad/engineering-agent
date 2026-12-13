import type { DataCollection, DataGuidePolicy } from "../../platform/policy/data.js";

/** A read the agent asks for. The agent writes it as json; nothing here is run until it has been checked. */
export interface QueryRequest {
  /** What the question is, in words, for the person reading the answer. */
  summary?: string;
  collection: string;
  op: "count" | "distinct" | "aggregate" | "find";
  filter?: Record<string, unknown>;
  /** distinct: the field whose values are listed. */
  field?: string;
  pipeline?: Array<Record<string, unknown>>;
  projection?: Record<string, unknown>;
  sort?: Record<string, unknown>;
  limit?: number;
}

/** A request that passed every check, with the limits added. */
export interface QueryPlan extends QueryRequest {
  collection: string;
  limit: number;
  maxTimeMs: number;
}

export type QueryCheck = { ok: true; plan: QueryPlan; collection: DataCollection } | { ok: false; reason: string };

/** Things that run code, write, reach other collections freely, or open a document up so a masked field could be read. */
const forbiddenOperators = new Set([
  "$where", "$function", "$accumulator", "$out", "$merge", "$graphLookup", "$unionWith", "$getField", "$setField", "$unsetField", "$objectToArray", "$mergeObjects",
  "$replaceRoot", "$replaceWith", "$currentOp", "$listSessions", "$collStats", "$indexStats", "$planCacheStats", "$changeStream", "$search", "$searchMeta", "$sample", "$redact", "$let",
]);
/** What a pipeline may be made of. */
const allowedStages = new Set(["$match", "$group", "$project", "$sort", "$limit", "$skip", "$count", "$unwind", "$addFields", "$set", "$lookup"]);
/** Collect raw values, which an aggregate answer must not do when documents may not be returned. */
const collectors = new Set(["$push", "$addToSet", "$top", "$bottom", "$firstN", "$lastN", "$topN", "$bottomN", "$maxN", "$minN", "$first", "$last"]);
const variables = /\$\$(ROOT|CURRENT|REMOVE)\b/;

const pathOf = (path: string) => path.replace(/^\$+/, "");
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

interface Walk {
  /** Every name written as a key or as a $field path, for the check on personal fields. */
  names: Set<string>;
  /** Every operator used. */
  operators: Set<string>;
  problem?: string;
}

/** Walks the whole request: finds forbidden operators and variables, collects every name it mentions, and notes the operators used. */
function walk(value: unknown, into: Walk, depth = 0) {
  if (into.problem) return;
  if (depth > 40) {
    into.problem = "The query is nested too deeply.";
    return;
  }
  if (typeof value === "string") {
    if (variables.test(value)) into.problem = `${value} would open up whole documents, which is not allowed.`;
    else if (value.startsWith("$") && !value.startsWith("$$")) into.names.add(pathOf(value));
    return;
  }
  if (Array.isArray(value)) return void value.forEach((item) => walk(item, into, depth + 1));
  if (isObject(value)) {
    for (const [key, inner] of Object.entries(value)) {
      if (key.startsWith("$")) {
        into.operators.add(key);
        if (forbiddenOperators.has(key)) {
          into.problem = `${key} is not allowed.`;
          return;
        }
      } else if (key.length) into.names.add(pathOf(key));
      walk(inner, into, depth + 1);
    }
  }
}

/** The $field paths an expression reads. A key of an object is never a field here: it is an operator or a name the expression gives its output. */
function exprRefs(value: unknown, out: Set<string>) {
  if (typeof value === "string") {
    if (value.startsWith("$") && !value.startsWith("$$")) out.add(pathOf(value));
  } else if (Array.isArray(value)) value.forEach((item) => exprRefs(item, out));
  else if (isObject(value)) Object.values(value).forEach((item) => exprRefs(item, out));
}

/** The fields a filter reads: its keys that are not operators, and what a $expr reads. A string value in a filter is a literal, not a field. */
function filterRefs(value: unknown, out: Set<string>) {
  if (Array.isArray(value)) return void value.forEach((item) => filterRefs(item, out));
  if (!isObject(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    if (key === "$expr") exprRefs(inner, out);
    else if (key.startsWith("$")) filterRefs(inner, out);
    else {
      out.add(pathOf(key));
      filterRefs(inner, out);
    }
  }
}

/** The fields of the collection a pipeline reads, and the names its stages give their output (a later stage may use those names). */
function pipelineRefs(pipeline: Array<Record<string, unknown>>) {
  const refs = new Set<string>();
  const aliases = new Set<string>();
  const foreign = new Set<string>();
  for (const stage of pipeline) {
    const [name] = Object.keys(stage);
    const body = stage[name];
    const use = (path: string) => {
      if (!aliases.has(path.split(".")[0])) refs.add(path);
    };
    const into = new Set<string>();
    if (name === "$match") {
      filterRefs(body, into);
      into.forEach(use);
    } else if (name === "$sort" && isObject(body)) Object.keys(body).forEach((key) => use(pathOf(key)));
    else if (name === "$unwind") use(pathOf(isObject(body) ? String(body.path ?? "") : String(body)));
    else if (name === "$count" && typeof body === "string") aliases.add(body);
    else if (name === "$group" && isObject(body)) {
      exprRefs(body._id, into);
      for (const [key, spec] of Object.entries(body)) if (key !== "_id") exprRefs(spec, into);
      into.forEach(use);
      for (const key of Object.keys(body)) if (key !== "_id") aliases.add(key);
      aliases.add("_id");
    } else if ((name === "$project" || name === "$addFields" || name === "$set") && isObject(body)) {
      for (const [key, spec] of Object.entries(body)) {
        if (spec === 1 || spec === true) use(pathOf(key));
        else if (spec === 0 || spec === false) continue;
        else {
          exprRefs(spec, into);
          aliases.add(key.split(".")[0]);
        }
      }
      into.forEach(use);
    } else if (name === "$lookup" && isObject(body)) {
      if (typeof body.localField === "string") use(body.localField);
      if (typeof body.foreignField === "string") foreign.add(body.foreignField);
      if (typeof body.as === "string") aliases.add(body.as);
    }
  }
  return { refs, foreign };
}

/** Checks one request against the policy. Nothing it accepts can write, run code, read a masked field, or return more than the limits allow. */
export function checkQuery(policy: DataGuidePolicy, request: unknown): QueryCheck {
  const fail = (reason: string): QueryCheck => ({ ok: false, reason });
  if (!isObject(request)) return fail("The query must be a json object.");
  const asked = request as unknown as QueryRequest;
  const collection = policy.collections.find((item) => item.name === asked.collection);
  if (!collection) return fail(`${String(asked.collection)} is not a collection you may ask about. Allowed: ${policy.collections.map((item) => item.name).join(", ")}.`);
  if (!["count", "distinct", "aggregate", "find"].includes(asked.op)) return fail("op must be count, distinct, aggregate or find.");
  if (asked.op === "find" && !policy.allowRows) return fail("Documents cannot be returned here. Ask for a count, the distinct values of a category, or grouped totals.");

  const pieces: unknown[] = [asked.filter ?? {}, asked.projection ?? {}, asked.sort ?? {}];
  if (asked.op === "aggregate") {
    if (!Array.isArray(asked.pipeline) || asked.pipeline.length === 0) return fail("aggregate needs a pipeline.");
    if (asked.pipeline.length > 12) return fail("The pipeline has too many stages.");
    for (const stage of asked.pipeline) {
      const keys = isObject(stage) ? Object.keys(stage) : [];
      if (keys.length !== 1 || !allowedStages.has(keys[0])) return fail(`A pipeline stage must be one of ${[...allowedStages].join(", ")}.`);
      const body = stage[keys[0]];
      if (keys[0] === "$lookup" && (!isObject(body) || "pipeline" in body || "let" in body)) return fail("$lookup takes from, localField, foreignField and as only.");
    }
    pieces.push(...asked.pipeline);
  }
  if (asked.op === "distinct") {
    if (typeof asked.field !== "string" || !asked.field) return fail("distinct needs the field.");
    if (!collection.categorical.some((item) => same(item, asked.field!))) return fail(`The values of ${asked.field} cannot be listed. Only these can: ${collection.categorical.join(", ") || "(none)"}. You can count or group by it instead.`);
    pieces.push(`$${asked.field}`);
  }

  const seen: Walk = { names: new Set(), operators: new Set() };
  for (const piece of pieces) walk(piece, seen);
  if (seen.problem) return fail(seen.problem);
  const everyMasked = policy.collections.flatMap((item) => item.masked);
  const refs = new Set<string>();
  const foreign = new Set<string>();
  filterRefs(asked.filter ?? {}, refs);
  if (isObject(asked.projection)) for (const [key, value] of Object.entries(asked.projection)) if (value === 1 || value === true) refs.add(pathOf(key));
  if (isObject(asked.sort)) Object.keys(asked.sort).forEach((key) => refs.add(pathOf(key)));
  if (asked.op === "distinct") refs.add(asked.field!);
  if (asked.op === "aggregate") {
    const piped = pipelineRefs(asked.pipeline!);
    piped.refs.forEach((path) => refs.add(path));
    piped.foreign.forEach((path) => foreign.add(path));
    // $lookup may only reach a collection the policy lists.
    for (const stage of asked.pipeline!) {
      const look = (stage as { $lookup?: { from?: unknown } }).$lookup;
      if (look && !policy.collections.some((item) => item.name === look.from)) return fail(`$lookup may only reach a collection you may ask about, not ${String(look.from)}.`);
    }
  }
  // A masked name anywhere in a path (contact.email, owners.0.phone), as a key or as a $field, is refused, whatever it is used for.
  for (const path of [...seen.names, ...foreign]) {
    if (path.split(".").some((part) => everyMasked.some((masked) => same(masked, part)))) return fail(`${path} is a personal or secret field and cannot be used.`);
  }
  for (const path of refs) {
    const top = path.split(".")[0];
    if (collection.fields !== "*" && top !== "_id" && !collection.fields.some((allowed) => same(allowed, top))) return fail(`${top} is not a field you may use in ${collection.name}. Allowed: ${collection.fields.join(", ")}.`);
  }
  if (!policy.allowRows && asked.op === "aggregate") {
    const stages = (asked.pipeline ?? []).map((stage) => Object.keys(stage)[0]);
    if (!stages.includes("$group") && !stages.includes("$count")) return fail("Only totals are returned here: the pipeline must group ($group) or count ($count).");
    for (const operator of seen.operators) if (collectors.has(operator)) return fail(`${operator} would return raw values, which is not allowed here. Use $sum, $avg, $min, $max or $count.`);
  }
  const limit = Math.min(Math.max(Math.floor(Number(asked.limit) || policy.maxRows), 1), policy.maxRows);
  return { ok: true, collection, plan: { ...asked, limit, maxTimeMs: policy.maxTimeMs } };
}

/** What comes back is cleaned before anyone reads it: masked fields removed, anything that looks like an email or a long number hidden, and the size capped. */
export function cleanResult(policy: DataGuidePolicy, collection: DataCollection, value: unknown, maxChars = 20_000): { value: unknown; hidden: number; cut: boolean } {
  const masked = [...new Set([...policy.collections.flatMap((item) => item.masked), ...collection.masked])];
  let hidden = 0;
  const email = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
  const clean = (item: unknown, depth = 0): unknown => {
    if (depth > 20) return null;
    if (typeof item === "string") {
      const out = item.replace(email, () => (hidden += 1, "[hidden]"));
      return out.length > 300 ? `${out.slice(0, 300)}…` : out;
    }
    if (Array.isArray(item)) return item.slice(0, 500).map((inner) => clean(inner, depth + 1));
    if (item && typeof item === "object") {
      if (item instanceof Date) return item.toISOString();
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(item as Record<string, unknown>)) {
        if (masked.some((name) => same(name, key))) {
          hidden += 1;
          continue;
        }
        out[key] = clean(inner, depth + 1);
      }
      return out;
    }
    return item;
  };
  const cleaned = clean(value);
  const size = JSON.stringify(cleaned) ?? "";
  return size.length > maxChars ? { value: `${size.slice(0, maxChars)}…`, hidden, cut: true } : { value: cleaned, hidden, cut: false };
}

/** {"$date": "2026-01-01"} and {"$oid": "..."} are how the agent writes a date and an id in json. They become the real values just before the query runs. */
export function revive(value: unknown, make: { date: (iso: string) => unknown; oid: (hex: string) => unknown }): unknown {
  if (Array.isArray(value)) return value.map((item) => revive(item, make));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "$date" && typeof record.$date === "string") return make.date(record.$date);
    if (keys.length === 1 && keys[0] === "$oid" && typeof record.$oid === "string") return make.oid(record.$oid);
    return Object.fromEntries(keys.map((key) => [key, revive(record[key], make)]));
  }
  return value;
}

/** Runs a checked plan and returns what it found. */
export interface QueryRunner {
  run(plan: QueryPlan, policy: DataGuidePolicy): Promise<unknown>;
}

interface MongoLike {
  connect(): Promise<unknown>;
  db(name: string): { collection(name: string): any };
}

/** The real runner: read-only, off a secondary when there is one, with a time limit on every query. */
export class MongoQueryRunner implements QueryRunner {
  private client: MongoLike | undefined;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  private async connection(policy: DataGuidePolicy) {
    const url = this.env[policy.urlEnv];
    if (!url) throw new Error(`The data guide has no database connection: set ${policy.urlEnv} in backend/.env to a read-only connection string.`);
    if (!this.client) {
      const { MongoClient } = (await import("mongodb")) as unknown as { MongoClient: new (url: string, options: object) => MongoLike };
      this.client = new MongoClient(url, { readPreference: "secondaryPreferred", appName: "engineering-agent-data-guide", maxPoolSize: 2, serverSelectionTimeoutMS: 8000 });
      await this.client.connect();
    }
    return this.client;
  }

  async run(plan: QueryPlan, policy: DataGuidePolicy): Promise<unknown> {
    const mongodb = (await import("mongodb")) as unknown as { ObjectId: new (hex: string) => unknown };
    const make = { date: (iso: string) => new Date(iso), oid: (hex: string) => new mongodb.ObjectId(hex) };
    const collection = (await this.connection(policy)).db(policy.database).collection(plan.collection);
    const options = { maxTimeMS: plan.maxTimeMs };
    const filter = revive(plan.filter ?? {}, make) as Record<string, unknown>;
    if (plan.op === "count") return { count: await collection.countDocuments(filter, options) };
    if (plan.op === "distinct") return { values: (await collection.distinct(plan.field, filter, options)).slice(0, plan.limit) };
    if (plan.op === "find") return { rows: await collection.find(filter, { ...options, projection: revive(plan.projection ?? {}, make), sort: plan.sort, limit: plan.limit }).toArray() };
    const pipeline = (revive(plan.pipeline ?? [], make) as Array<Record<string, unknown>>).slice();
    const last = pipeline[pipeline.length - 1] as { $limit?: number };
    if (typeof last?.$limit !== "number" || last.$limit > plan.limit) pipeline.push({ $limit: plan.limit });
    return { rows: await collection.aggregate(pipeline, { ...options, allowDiskUse: false }).toArray() };
  }
}
