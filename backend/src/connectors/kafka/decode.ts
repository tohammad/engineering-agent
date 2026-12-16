import type { KafkaBrowseRequest, KafkaMessageView, KafkaPayload } from "../../model/kafka.js";

/** A value larger than this is cut before it is sent to the browser. */
export const maxPayloadText = 256 * 1024;

const utf8 = new TextDecoder("utf-8", { fatal: true });
/** Text with control characters other than tab and line breaks is shown as binary. */
const controlCharacters = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/;

const cut = (value: string, limit: number) => (value.length > limit ? { text: value.slice(0, limit), truncated: true } : { text: value, truncated: false });

/** Reads a key or value: JSON pretty-printed (also when it is a JSON string holding JSON), text as it is, anything else as base64. */
export function decodePayload(bytes: Buffer | null | undefined, limit = maxPayloadText): KafkaPayload {
  if (!bytes || bytes.length === 0) return { kind: "empty", text: "", size: 0, truncated: false };
  let decoded: string;
  try {
    decoded = utf8.decode(bytes);
  } catch {
    return { kind: "binary", ...cut(bytes.toString("base64"), limit), size: bytes.length };
  }
  if (controlCharacters.test(decoded)) return { kind: "binary", ...cut(bytes.toString("base64"), limit), size: bytes.length };
  const trimmed = decoded.trim();
  if (/^[[{"]/.test(trimmed)) {
    try {
      let parsed = JSON.parse(trimmed) as unknown;
      let nested = false;
      // Some producers stringify twice: the value is a JSON string whose text is JSON.
      if (typeof parsed === "string" && /^\s*[[{]/.test(parsed)) {
        try { parsed = JSON.parse(parsed); nested = true; } catch { /* a plain string */ }
      }
      if (typeof parsed === "object" && parsed !== null) return { kind: "json", ...cut(JSON.stringify(parsed, null, 2), limit), size: bytes.length, ...(nested ? { nested } : {}) };
    } catch { /* not JSON */ }
  }
  return { kind: "text", ...cut(decoded, limit), size: bytes.length };
}

/** Header values arrive as bytes, strings, or lists of them. */
export function decodeHeaders(headers: Record<string, unknown> | undefined): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const [name, raw] of Object.entries(headers ?? {})) {
    for (const item of Array.isArray(raw) ? raw : [raw]) {
      if (item === undefined || item === null) out.push({ name, value: "" });
      else if (Buffer.isBuffer(item)) out.push({ name, value: decodePayload(item, 4096).text });
      else out.push({ name, value: String(item) });
    }
  }
  return out;
}

/** Whether a message's key, value or one of its headers contains the text, case ignored. */
export function matches(message: KafkaMessageView, filter: string | undefined): boolean {
  const needle = filter?.trim().toLowerCase();
  if (!needle) return true;
  if (message.key.text.toLowerCase().includes(needle) || message.value.text.toLowerCase().includes(needle)) return true;
  // Pretty-printed JSON puts a space after a colon; a search typed as "id":"x" should still find it.
  const compact = needle.replace(/\s+/g, "");
  if (message.value.kind === "json" && message.value.text.replace(/\s+/g, "").toLowerCase().includes(compact)) return true;
  return message.headers.some((header) => `${header.name}=${header.value}`.toLowerCase().includes(needle));
}

export interface PartitionOffsets {
  partition: number;
  low: number;
  high: number;
}

/** The offsets to read in one partition: from (included) to (excluded). */
export interface ReadRange {
  partition: number;
  from: number;
  to: number;
}

export const browseLimits = { maxLimit: 500, maxScanPerPartition: 10_000, maxTotalScan: 50_000 };

/**
 * Which offsets to read for a browse request. Each partition is read on its own, because offsets mean nothing across partitions; the
 * results are merged by time afterwards. `byTimestamp` gives the first offset at or after the request's time per partition (-1: none).
 */
export function planRanges(request: KafkaBrowseRequest, partitions: PartitionOffsets[], byTimestamp?: Map<number, number>): ReadRange[] {
  const chosen = request.partition === undefined ? partitions : partitions.filter((item) => item.partition === request.partition);
  if (request.partition !== undefined && chosen.length === 0) throw Object.assign(new Error(`The topic has no partition ${request.partition}.`), { status: 400 });
  const limit = Math.max(1, Math.min(browseLimits.maxLimit, Math.floor(request.limit)));
  const filtering = Boolean(request.filter?.trim());
  // With a filter, look through more messages than are returned; keep the total bounded.
  const perPartition = filtering
    ? Math.min(browseLimits.maxScanPerPartition, Math.floor(browseLimits.maxTotalScan / Math.max(1, chosen.length)), Math.max(limit, Math.floor(request.scan ?? 1000)))
    : limit;
  const clamp = (value: number, item: PartitionOffsets) => Math.max(item.low, Math.min(item.high, value));
  return chosen.map((item) => {
    switch (request.mode) {
      case "newest":
        return { partition: item.partition, from: Math.max(item.low, item.high - perPartition), to: item.high };
      case "oldest":
        return { partition: item.partition, from: item.low, to: Math.min(item.high, item.low + perPartition) };
      case "offset": {
        if (request.offset === undefined || !Number.isFinite(request.offset) || request.offset < 0) throw Object.assign(new Error("Give an offset of 0 or more."), { status: 400 });
        const from = clamp(request.offset, item);
        return { partition: item.partition, from, to: Math.min(item.high, from + perPartition) };
      }
      case "timestamp": {
        const found = byTimestamp?.get(item.partition);
        const from = found === undefined || found < 0 ? item.high : clamp(found, item);
        return { partition: item.partition, from, to: Math.min(item.high, from + perPartition) };
      }
      case "after": {
        const next = request.cursor?.[String(item.partition)];
        // A partition the cursor does not know (new, or not read before) starts at its end: live tail shows what arrives from now on.
        const from = next === undefined ? item.high : clamp(next, item);
        return { partition: item.partition, from, to: Math.min(item.high, from + perPartition) };
      }
      default:
        throw Object.assign(new Error(`Unknown mode "${String(request.mode)}". Use newest, oldest, offset, timestamp or after.`), { status: 400 });
    }
  });
}

/**
 * Where the next "after" read starts. A range read to its end moves to its end (even when compaction left nothing in it); a read cut short by
 * the time limit resumes after the last message it got. Partitions that were not part of this read keep their place.
 */
export function nextCursor(ranges: ReadRange[], partitions: PartitionOffsets[], read: KafkaMessageView[], previous?: Record<string, number>, complete = true): Record<string, number> {
  const cursor: Record<string, number> = {};
  for (const item of partitions) cursor[String(item.partition)] = previous?.[String(item.partition)] ?? item.high;
  for (const range of ranges) {
    const last = read.filter((message) => message.partition === range.partition).reduce((max, message) => Math.max(max, message.offset + 1), range.from);
    cursor[String(range.partition)] = complete ? Math.max(last, range.to) : last;
  }
  return cursor;
}

/**
 * Orders what was read and keeps what the request asked for: newest first for "newest", oldest first otherwise, at most `limit`, and only
 * matches when there is a filter. Ties on time keep partition then offset order, so the list is stable.
 */
export function selectMessages(request: KafkaBrowseRequest, read: KafkaMessageView[]): KafkaMessageView[] {
  const limit = Math.max(1, Math.min(browseLimits.maxLimit, Math.floor(request.limit)));
  const kept = read.filter((message) => matches(message, request.filter));
  // Within one partition the offset is the true order (producers' clocks can disagree); across partitions only time can merge them.
  const onePartition = new Set(kept.map((message) => message.partition)).size <= 1;
  const ascending = (a: KafkaMessageView, b: KafkaMessageView) => (onePartition ? a.offset - b.offset : a.timestamp - b.timestamp || a.partition - b.partition || a.offset - b.offset);
  if (request.mode === "newest") return kept.sort((a, b) => ascending(b, a)).slice(0, limit);
  return kept.sort(ascending).slice(0, limit);
}

export interface CommittedOffset {
  topic: string;
  partition: number;
  /** -1 when nothing is committed. */
  offset: number;
}

/**
 * How far behind a group is per partition: the high watermark minus the committed offset. Nothing committed counts as 0 (shown as "not
 * committed"): where such a group starts depends on its auto.offset.reset, which the cluster does not know.
 */
export function partitionLag(committed: number, offsets: PartitionOffsets): number {
  if (committed < 0) return 0;
  return Math.max(0, offsets.high - Math.max(committed, offsets.low));
}
