const codeShape = /^[A-Za-z0-9_.:-]{2,40}$/;

const ignoredCodes = new Set([
  "ERROR",
  "FATAL",
  "PANIC",
  "EXCEPTION",
  "WARN",
  "WARNING",
  "INFO",
  "DEBUG",
  "TRACE",
  "NULL",
  "TRUE",
  "FALSE",
  "HTTP",
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
]);

/** Codes the person typed. Rejects anything that would change a log query's shape. */
export function assertCodes(values: string[]): string[] {
  const clean: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const code = value.trim();
    if (!code) continue;
    if (!codeShape.test(code)) {
      throw new Error(`Error code "${code}" is not valid. Use 2 to 40 letters, numbers, dots, underscores, colons, or hyphens.`);
    }
    const key = code.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push(code);
  }
  if (clean.length > 8) throw new Error("Search up to 8 error codes at once.");
  return clean;
}

function stringField(record: Record<string, unknown>, key: string) {
  const value = record[key];
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

/** Container JSON (a CloudWatch envelope, or a line whose message is itself JSON) reduced to the words a person would read. */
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

/** The line a person should read: the exception, or the message inside a JSON envelope. */
export function focusLine(message: string) {
  const text = meaningfulText(message);
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return lines.find((line) => /\b(?:[A-Za-z0-9.]+(?:Exception|Error)|FATAL|PANIC)\b/.test(line) && !/^at\s+/.test(line)) ?? lines[0] ?? "";
}

/**
 * A stable key for "the same error". Ids, times, and counts are removed so
 * "order 7" and "order 99" land in one group, and a stack trace groups on the exception line.
 * A 3-digit status such as 504 stays, so two HTTP failures do not collapse into one.
 */
export function logSignature(message: string): string {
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

/** Codes worth showing and filtering: labeled codes, errno-style names, exception classes, and HTTP 4xx/5xx. */
export function errorCodes(message: string): string[] {
  const found = new Map<string, string>();
  const add = (raw: string, labeled = false) => {
    const code = raw.trim().replace(/[.,;]+$/, "");
    if (!codeShape.test(code) || ignoredCodes.has(code.toUpperCase())) return;
    if (/^\d+$/.test(code) && !labeled && !/^[45]\d{2}$/.test(code)) return;
    const key = code.toLowerCase();
    if (!found.has(key)) found.set(key, code);
  };

  for (const match of message.matchAll(/\b(?:error(?:[_\s-]?code)?|errno|sqlstate|status(?:[_\s-]?code)?|http(?:[_\s-]?status)?|code)\s*[:=]\s*["']?([A-Za-z0-9][A-Za-z0-9_.:-]{0,39})/gi)) {
    add(match[1] ?? "", true);
  }
  for (const match of message.matchAll(/\b(ERR_[A-Z0-9_]+)\b/g)) add(match[1] ?? "");
  for (const match of message.matchAll(/\b(E[A-Z][A-Z0-9_]{3,})\b/g)) add(match[1] ?? "");
  for (const match of message.matchAll(/\b([A-Z][A-Za-z0-9]+(?:Exception|Error))\b/g)) add(match[1] ?? "");
  for (const match of message.matchAll(/\bHTTP\/\d(?:\.\d)?["\s]+([45]\d{2})\b/g)) add(match[1] ?? "", true);
  return [...found.values()];
}

/** True when any requested code is on the line, without matching a longer token such as 50421. */
export function matchesCodes(message: string, codes: string[]): boolean {
  if (codes.length === 0) return true;
  const extracted = new Set(errorCodes(message).map((code) => code.toLowerCase()));
  return codes.some((code) => {
    const wanted = code.toLowerCase();
    if (extracted.has(wanted)) return true;
    const escaped = wanted.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^A-Za-z0-9_])${escaped}(?:[^A-Za-z0-9_]|$)`, "i").test(message);
  });
}

export function describeLine(message: string) {
  return { signature: logSignature(message), codes: errorCodes(message) };
}
