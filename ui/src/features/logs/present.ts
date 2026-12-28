import { LogHit } from "../../api";

export type LogLevel = LogHit["level"];

export interface ErrorGroup {
  signature: string;
  title: string;
  sample: string;
  count: number;
  level: LogLevel;
  codes: string[];
  services: Array<{ id: string; label: string }>;
  signals: LogHit["signals"];
  firstSeen: string;
  lastSeen: string;
  events: LogHit[];
}

export interface TimeBucket {
  start: number;
  end: number;
  error: number;
  warn: number;
  info: number;
}

const rank: Record<LogLevel, number> = { error: 3, warn: 2, info: 1 };
const codePattern = /^[A-Za-z0-9_.:-]{2,40}$/;

export function windowLabel(minutes: number) {
  if (minutes === 60) return "1 hour";
  if (minutes === 360) return "6 hours";
  if (minutes === 1440) return "24 hours";
  return `${minutes} min`;
}

function stringField(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

/** Same unwrapping as the server: a container JSON line is reduced to its message and error. */
function meaningfulText(message: string, depth = 0): string {
  const trimmed = message.trim();
  if (depth > 2 || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) return message;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return message;
    const record = parsed as Record<string, unknown>;
    const nested = stringField(record, "log") || stringField(record, "message");
    if (nested && nested !== trimmed && nested.trim().startsWith("{")) {
      const inner = meaningfulText(nested, depth + 1);
      if (inner !== nested) return inner;
    }
    const said = stringField(record, "message") || stringField(record, "msg");
    const reason = stringField(record, "error") || stringField(record, "err") || stringField(record, "exception") || stringField(record, "reason");
    if (said && reason && !said.includes(reason)) return `${reason}: ${said}`;
    if (said) return said;
    if (reason) return reason;
    if (nested) return nested;
  } catch {
    return message;
  }
  return message;
}

export function focusLine(message: string) {
  const text = meaningfulText(message);
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /\b(?:[A-Za-z0-9.]+(?:Exception|Error)|FATAL|PANIC)\b/.test(line) && !/^at\s+/.test(line)) ?? lines[0] ?? "";
}

export function headLine(message: string) {
  const head = focusLine(message);
  return head.length > 200 ? `${head.slice(0, 199)}…` : head;
}

/** Same key the server stores, computed here so a line still groups when the search result has no signature. */
export function signatureOf(message: string) {
  return focusLine(message)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "#")
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?\b/g, "#")
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, "#")
    .replace(/\b[0-9a-f]{12,}\b/gi, "#")
    .replace(/\b(?=[a-z0-9-]*\d)(?=[a-z0-9-]*[a-z])[a-z0-9-]{4,}\b/gi, "#")
    .replace(/\b\d{1,2}\b|\b\d{4,}\b/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .slice(0, 180);
}

export function formatAgo(iso: string, now: number) {
  const delta = now - Date.parse(iso);
  if (Number.isNaN(delta)) return iso;
  const minutes = Math.round(Math.abs(delta) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 36) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

export function formatWhen(ms: number, minutes: number) {
  const date = new Date(ms);
  const clock = date.toISOString().slice(11, 16);
  if (minutes >= 1440) return `${date.getUTCMonth() + 1}/${date.getUTCDate()} ${clock}`;
  return clock;
}

/** Adds typed codes. An invalid piece is returned so the field can say why it was refused. */
export function commitCodes(current: string[], draft: string) {
  const pieces = draft.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  const invalid = pieces.find((item) => !codePattern.test(item)) ?? "";
  if (invalid) return { codes: current, invalid, overflow: false };
  const next = [...current];
  for (const piece of pieces) {
    if (!next.some((item) => item.toLowerCase() === piece.toLowerCase())) next.push(piece);
  }
  return { codes: next.slice(0, 8), invalid: "", overflow: next.length > 8 };
}

export function clusterEvents(events: LogHit[]): ErrorGroup[] {
  const groups = new Map<string, ErrorGroup>();
  for (const event of events) {
    const signature = signatureOf(event.message);
    let group = groups.get(signature);
    if (!group) {
      group = {
        signature,
        title: headLine(event.message),
        sample: event.message,
        count: 0,
        level: event.level,
        codes: [],
        services: [],
        signals: [],
        firstSeen: event.timestamp,
        lastSeen: event.timestamp,
        events: [],
      };
      groups.set(signature, group);
    }
    group.events.push(event);
    group.count += 1;
    if (event.timestamp >= group.lastSeen) {
      group.lastSeen = event.timestamp;
      group.title = headLine(event.message);
      group.sample = event.message;
    }
    if (event.timestamp < group.firstSeen) group.firstSeen = event.timestamp;
    if (rank[event.level] > rank[group.level]) group.level = event.level;
    for (const code of event.codes ?? []) {
      if (!group.codes.some((item) => item.toLowerCase() === code.toLowerCase())) group.codes.push(code);
    }
    if (event.service && !group.services.some((item) => item.label === event.service)) group.services.push({ id: event.serviceId ?? "", label: event.service });
    for (const signal of event.signals) {
      if (!group.signals.includes(signal)) group.signals.push(signal);
    }
  }
  for (const group of groups.values()) {
    group.events.sort((left, right) => right.timestamp.localeCompare(left.timestamp));
  }
  return [...groups.values()];
}

export function sortGroups(groups: ErrorGroup[], sort: "count" | "recent") {
  return [...groups].sort((left, right) => {
    if (sort === "count" && right.count !== left.count) return right.count - left.count;
    return right.lastSeen.localeCompare(left.lastSeen);
  });
}

export function bucketEvents(events: LogHit[], minutes: number, end: number): TimeBucket[] {
  const count = minutes <= 15 ? 15 : minutes <= 60 ? 12 : minutes <= 360 ? 12 : 24;
  const size = (minutes * 60_000) / count;
  const start = end - minutes * 60_000;
  const buckets: TimeBucket[] = Array.from({ length: count }, (_, index) => ({
    start: start + index * size,
    end: start + (index + 1) * size,
    error: 0,
    warn: 0,
    info: 0,
  }));
  for (const event of events) {
    const index = bucketIndex(Date.parse(event.timestamp), buckets);
    if (index >= 0) buckets[index][event.level] += 1;
  }
  return buckets;
}

export function bucketIndex(time: number, buckets: TimeBucket[]) {
  if (buckets.length === 0 || Number.isNaN(time)) return -1;
  if (time <= buckets[0].start) return 0;
  const last = buckets.length - 1;
  if (time >= buckets[last].end) return last;
  const size = buckets[0].end - buckets[0].start;
  return Math.min(last, Math.max(0, Math.floor((time - buckets[0].start) / size)));
}

export function matchesLocal(event: LogHit, text: string, codes: string[]) {
  if (codes.length > 0) {
    const have = new Set((event.codes ?? []).map((code) => code.toLowerCase()));
    const haystack = `${event.message}\n${event.service ?? ""}\n${event.pod ?? ""}\n${event.stream}`.toLowerCase();
    const hit = codes.some((code) => have.has(code.toLowerCase()) || haystack.includes(code.toLowerCase()));
    if (!hit) return false;
  }
  const needle = text.trim().toLowerCase();
  if (!needle) return true;
  const extra = (event.fields ?? []).map((field) => `${field.name} ${field.value}`).join(" ");
  return `${event.message}\n${event.service ?? ""}\n${event.pod ?? ""}\n${event.stream}\n${event.group}\n${(event.codes ?? []).join(" ")}\n${extra}`.toLowerCase().includes(needle);
}

export function bugBrief(group: ErrorGroup, environment: string, minutes: number, provider: string) {
  return [
    group.title,
    `Count: ${group.count} in the last ${windowLabel(minutes)} (${environment}, ${provider})`,
    `Services: ${group.services.map((item) => item.label).join(", ") || "not labeled"}`,
    `Codes: ${group.codes.join(", ") || "none"}`,
    `First: ${group.firstSeen}`,
    `Last: ${group.lastSeen}`,
    "",
    group.sample,
  ].join("\n");
}

export function levelClass(level: string) {
  if (level === "error") return "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300";
  if (level === "warn") return "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200";
  return "";
}

export function signalLabel(signal: LogHit["signals"][number]) {
  if (signal === "memory") return "Memory";
  if (signal === "security") return "Security";
  return "Gateway timeout";
}
