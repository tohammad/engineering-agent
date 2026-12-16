// Small pure helpers for the Kafka page: numbers, sizes, durations, and what a topic setting means.

export function compact(value: number) {
  if (!Number.isFinite(value)) return "–";
  if (Math.abs(value) < 1000) return String(value);
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function bytes(value: number) {
  if (!Number.isFinite(value) || value < 0) return "–";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 ? size : size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`;
}

export function duration(ms: number) {
  if (!Number.isFinite(ms)) return "–";
  if (ms < 0) return "forever";
  const seconds = ms / 1000;
  const parts: Array<[number, string]> = [[86400, "day"], [3600, "hour"], [60, "minute"], [1, "second"]];
  for (const [size, name] of parts) {
    if (seconds >= size && seconds % size === 0) {
      const count = seconds / size;
      return `${count} ${name}${count === 1 ? "" : "s"}`;
    }
  }
  for (const [size, name] of parts) if (seconds >= size) return `${(seconds / size).toFixed(1)} ${name}s`;
  return `${ms} ms`;
}

/** A topic setting's value in words, where its name says what kind of value it is. */
export function configValue(name: string, value: string | null) {
  if (value === null) return "hidden";
  const number = Number(value);
  if (value.trim() === "" || !Number.isFinite(number)) return value;
  if (name.endsWith(".ms")) return number === -1 || number >= 9223372036854775000 ? "forever" : duration(number);
  if (name.endsWith(".bytes")) return number === -1 ? "no limit" : bytes(number);
  return value;
}

/** The settings people look for first, with what they mean. */
export const keySettings: Record<string, string> = {
  "cleanup.policy": "delete removes old messages; compact keeps the latest per key",
  "retention.ms": "how long messages are kept",
  "retention.bytes": "how much each partition keeps before deleting old messages",
  "max.message.bytes": "the largest message the topic accepts",
  "min.insync.replicas": "replicas that must have a message before a producer with acks=all is told it is saved",
  "segment.ms": "how often a new log segment is started",
  "compression.type": "how messages are compressed on disk",
};

export function relative(iso: string | number, now = Date.now()) {
  const at = typeof iso === "number" ? iso : Date.parse(iso);
  const seconds = Math.round((now - at) / 1000);
  if (!Number.isFinite(seconds)) return "";
  if (Math.abs(seconds) < 45) return "just now";
  const units: Array<[number, Intl.RelativeTimeFormatUnit]> = [[60, "second"], [60, "minute"], [24, "hour"], [30, "day"], [12, "month"], [Number.POSITIVE_INFINITY, "year"]];
  let value = seconds;
  for (let index = 0; index < units.length; index += 1) {
    const [size, unit] = units[index];
    if (Math.abs(value) < size) return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(-Math.round(value), unit);
    value /= size;
  }
  return "";
}

export const exactTime = (ms: number) => {
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? "" : `${date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}.${String(date.getMilliseconds()).padStart(3, "0")}`;
};

/** A consumer group's state as a colour and words. */
export function groupState(state: string): { dot: string; label: string; hint: string } {
  switch (state) {
    case "Stable":
      return { dot: "bg-emerald-500", label: "Active", hint: "Members are reading." };
    case "PreparingRebalance":
    case "CompletingRebalance":
      return { dot: "bg-amber-400 animate-pulse", label: "Rebalancing", hint: "Members are joining or leaving; reading is paused." };
    case "Empty":
      return { dot: "bg-line-strong", label: "No members", hint: "Nothing is reading now. The committed offsets are kept, so lag still shows how far behind it would start." };
    case "Dead":
      return { dot: "bg-red-500", label: "Dead", hint: "The group is being removed." };
    default:
      return { dot: "bg-line-strong", label: state || "Unknown", hint: "" };
  }
}

/** A lag number with a colour: none, some, or a lot. */
export function lagTone(lag: number) {
  if (lag <= 0) return "text-muted";
  if (lag < 100) return "text-amber-700 dark:text-amber-300";
  return "text-red-600 dark:text-red-400";
}

/** The value of a datetime-local input for a time. */
export function localInput(ms: number) {
  const date = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return date.toISOString().slice(0, 16);
}
