/** A CloudWatch Logs Insights query pasted into the search box, ready to send. */
export interface InsightsQuery {
  /** Log group names from SOURCE "...". */
  groups: string[];
  /** Log group ARNs from SOURCE. Sent as log group identifiers. */
  identifiers: string[];
  /** SOURCE logGroups(...) kept in the query string. Empty when names were quoted. */
  sourceClause: string;
  /** namePrefix values that must match this application's log groups. */
  prefixes: string[];
  /** Milliseconds relative to now. Absent when the query has no START or END. */
  startOffsetMs?: number;
  endOffsetMs?: number;
  /** Commands after SOURCE, without START or END. */
  query: string;
  limit: number;
}

const commands = "fields|filter|sort|limit|stats|parse|display|dedup|pattern|diff|unnest";
const commandPattern = new RegExp(`^(?:${commands})\\b`, "i");
const pipePattern = new RegExp(`\\|\\s*(?:${commands})\\b`, "i");
const durationPattern = /^(-?\d+)(s|m|h|d|w)$/i;
const unitMs: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const maxWindowMs = 7 * 24 * 60 * 60 * 1000;
const maxQuery = 8000;
const defaultLimit = 100;
const maxLimit = 1000;

/** True when the box holds an Insights query rather than a phrase that must appear in the line. */
export function isInsightsQuery(text: string) {
  const raw = text.trim();
  if (!raw) return false;
  return /^\s*SOURCE\b/i.test(raw) || commandPattern.test(raw) || pipePattern.test(raw);
}

/**
 * The pasted query, or undefined when the text is an ordinary phrase.
 * SOURCE, START, and END are console shorthand. StartQuery wants the log group and the
 * time as its own arguments, and the commands (fields, filter, sort, limit) as the query.
 */
export function parseInsightsQuery(text: string): InsightsQuery | undefined {
  const raw = text.trim();
  if (!isInsightsQuery(raw)) return undefined;
  if (raw.length > maxQuery) throw new Error("That query is too long. Keep it under 8000 characters.");
  if (!/^\s*SOURCE\b/i.test(raw)) {
    const body = capQuery(raw);
    return { groups: [], identifiers: [], sourceClause: "", prefixes: [], query: body.query, limit: body.limit };
  }
  const split = splitHeader(raw);
  const header = split.header;
  const sourced = /^\s*SOURCE\b/i.test(header);
  const times = sourced ? readTimes(header) : {};
  const source = sourced ? readSource(header.replace(/\b(?:START|END)\s*=\s*-?\d+[smhdw]\b/gi, " ")) : { groups: [], identifiers: [], sourceClause: "", prefixes: [] };
  const query = capQuery(split.query);
  return { ...source, ...times, query: query.query, limit: query.limit };
}

/** @timestamp as CloudWatch returns it, such as 2026-11-30 00:00:00.000, as an ISO time. A missing zone is UTC. */
export function insightTimestamp(value: string | undefined, now: number) {
  const raw = value?.trim() ?? "";
  if (/^\d{13}$/.test(raw)) return new Date(Number(raw)).toISOString();
  if (/^\d{10}$/.test(raw)) return new Date(Number(raw) * 1000).toISOString();
  if (!raw) return new Date(now).toISOString();
  const zoned = /(?:z|[+-]\d{2}:?\d{2})$/i.test(raw);
  const iso = `${raw.includes("T") ? raw : raw.replace(" ", "T")}${zoned ? "" : "Z"}`;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? new Date(now).toISOString() : new Date(parsed).toISOString();
}

/** The log group name inside an ARN. The ARN itself is returned when it is not a log group ARN. */
export function logGroupName(identifier: string) {
  const match = identifier.match(/:log-group:([^:*]+)/);
  return match?.[1] ?? identifier;
}

function splitHeader(text: string) {
  let quote = "";
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) {
      if (char === quote) quote = "";
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char !== "|") continue;
    const next = text.slice(index + 1).trimStart();
    if (commandPattern.test(next)) return { header: text.slice(0, index).trim(), query: next.trim() };
  }
  const header = text.trim();
  if (commandPattern.test(header)) return { header: "", query: header };
  return { header, query: "" };
}

function readTimes(header: string): { startOffsetMs?: number; endOffsetMs?: number } {
  const start = header.match(/\bSTART\s*=\s*(-?\d+[smhdw])\b/i);
  const end = header.match(/\bEND\s*=\s*(-?\d+[smhdw])\b/i);
  if (!start && !end) return {};
  const startOffsetMs = start ? durationMs(start[1]) : undefined;
  const endOffsetMs = end ? durationMs(end[1]) : 0;
  const from = startOffsetMs ?? endOffsetMs;
  const to = endOffsetMs;
  if (from === undefined || to < from) throw new Error("The query's time range is empty. START has to be before END, as in START=-5m END=0s.");
  if (to - from > maxWindowMs) throw new Error("Look back at most 7 days.");
  return { startOffsetMs: from, endOffsetMs: to };
}

function durationMs(token: string) {
  const match = durationPattern.exec(token.trim());
  if (!match) throw new Error(`"${token}" is not a time. Use a number and s, m, h, d, or w, as in -5m.`);
  return Number(match[1]) * unitMs[match[2].toLowerCase()];
}

function readSource(header: string): Pick<InsightsQuery, "groups" | "identifiers" | "sourceClause" | "prefixes"> {
  const clause = header.replace(/^\s*SOURCE\b/i, "").trim();
  if (/logGroups\s*\(|dataSource\s*\(/i.test(clause)) {
    const prefixes = quoted(clause.match(/namePrefix\s*:\s*\[([^\]]*)\]/i)?.[1] ?? "");
    if (prefixes.length === 0) throw new Error('Quote the log group, as SOURCE "/aws/your-log-group" START=-5m END=0s.');
    return { groups: [], identifiers: [], sourceClause: clause, prefixes };
  }
  const names = quoted(clause);
  const bare = names.length > 0 ? [] : [...clause.matchAll(/(^|\s)(\/[A-Za-z0-9._/-]+)/g)].map((match) => match[2]);
  const all = names.length > 0 ? names : bare;
  if (all.length === 0) throw new Error('Name the log group in quotes, as SOURCE "/aws/your-log-group" START=-5m END=0s.');
  const groups: string[] = [];
  const identifiers: string[] = [];
  for (const name of all) {
    if (name.startsWith("arn:")) identifiers.push(name);
    else groups.push(name);
  }
  if (groups.length > 0 && identifiers.length > 0) throw new Error("Use log group names or ARNs in SOURCE, not both.");
  return { groups, identifiers, sourceClause: "", prefixes: [] };
}

function quoted(text: string) {
  return [...text.matchAll(/"([^"]+)"|'([^']+)'/g)].map((match) => (match[1] ?? match[2]).trim()).filter(Boolean);
}

function capQuery(body: string) {
  const written = body.trim();
  const asked = written.match(/\|\s*limit\s+(\d+)\s*$/i);
  const limit = Math.min(maxLimit, Math.max(1, asked ? Number(asked[1]) : defaultLimit));
  if (!written) return { query: `fields @timestamp, @message, kubernetes.pod_name | sort @timestamp desc | limit ${limit}`, limit };
  if (!asked) return { query: `${written} | limit ${limit}`, limit };
  if (Number(asked[1]) > maxLimit) return { query: written.replace(/\|\s*limit\s+\d+\s*$/i, `| limit ${limit}`), limit };
  return { query: written, limit };
}
