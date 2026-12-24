/** A view of a log line. "all" keeps every line; the others keep lines that match that signal. */
export type LogView = "all" | "error" | "warn" | "memory" | "gateway_timeout";

export const logViews: LogView[] = ["all", "error", "warn", "memory", "gateway_timeout"];

export const logViewLabels: Record<LogView, string> = {
  all: "All",
  error: "Errors",
  warn: "Warnings",
  memory: "Memory",
  gateway_timeout: "Gateway timeout",
};

export type LogLevel = "error" | "warn" | "info";
export type LogSignal = "memory" | "gateway_timeout";

const memoryPattern =
  /\b(out of memory|oom[\s-]?killed|oomkill|javascript heap|heap out of memory|allocation failed|cannot allocate memory|memory cgroup|reached heap limit|fatal error: invalid|container.*(killed|oom))\b|\boom\b/i;

const gatewayPattern =
  /\bgateway\s*time-?outs?\b|\bupstream timed out\b|\bupstream timeout\b|\b504\s+gateway\b|\bstatus(?:\s*code)?[\s:=]+504\b|\b(?:error|http)(?:\s*code)?[\s:=]+504\b|\bHTTP\/\d(?:\.\d)?["\s]+504\b/i;

const errorPattern = /\b(ERROR|FATAL|PANIC|EXCEPTION|TRACEBACK)\b|"level"\s*:\s*"error"|\blevel=(?:error|fatal|panic)\b/i;
const warnPattern = /\b(WARN|WARNING)\b|"level"\s*:\s*"warn(?:ing)?"|\blevel=warn(?:ing)?\b/i;

export function classifyLog(message: string): { level: LogLevel; signals: LogSignal[] } {
  const signals: LogSignal[] = [];
  if (memoryPattern.test(message)) signals.push("memory");
  if (gatewayPattern.test(message)) signals.push("gateway_timeout");
  const level: LogLevel = errorPattern.test(message) ? "error" : warnPattern.test(message) ? "warn" : "info";
  return { level, signals };
}

export function matchesView(message: string, view: LogView) {
  if (view === "all") return true;
  const classified = classifyLog(message);
  if (view === "error") return classified.level === "error";
  if (view === "warn") return classified.level === "warn";
  return classified.signals.includes(view);
}

/** One required term, or several optional terms so CloudWatch keeps a line that has any of them. */
function patternClause(terms: string[]): string {
  if (terms.length === 0) return "";
  if (terms.length === 1) return `"${terms[0]}"`;
  return terms.map((term) => `?"${term}"`).join(" ");
}

/**
 * CloudWatch filter pattern that narrows a request. The result is still checked with matchesView,
 * the service list, and the error codes. One service or code is required; several are alternatives.
 */
export function cloudWatchFilterPattern(view: LogView, service?: string | string[], codes: string[] = []) {
  // "error" is its own word. A Go line is one word, level=error, so that word has to be listed too.
  const viewPattern =
    view === "error"
      ? '?"ERROR" ?"Error" ?"error" ?"FATAL" ?"PANIC" ?"Exception" ?"level=error" ?"level=fatal" ?"level=panic"'
      : view === "warn"
        ? '?"WARN" ?"WARNING" ?"Warning" ?"level=warn" ?"level=warning"'
        : view === "memory"
          ? '?"OutOfMemory" ?"out of memory" ?"OOMKilled" ?"oom" ?"heap"'
          : view === "gateway_timeout"
            ? '?"Gateway Timeout" ?"gateway timeout" ?"504" ?"upstream timed out"'
            : "";
  const matches = (Array.isArray(service) ? service : service?.trim() ? [service.trim()] : []).filter(Boolean);
  const pattern = [viewPattern, patternClause(matches), patternClause(codes.map((code) => code.trim()).filter(Boolean))].filter(Boolean).join(" ");
  return pattern || undefined;
}

/** A character that would change the Insights regex is escaped, so the phrase stays a phrase. */
function escapeInsights(value: string) {
  return value.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/**
 * Logs Insights query for a normal search. FilterLogEvents returns the oldest events and
 * stops after a page, so a recent level=error line never arrives. Insights sorts newest first.
 * The service name is matched in the message or the stream: Container Insights often puts the
 * image name only on the stream.
 */
export function insightsSearchQuery(view: LogView, serviceMatches: string[], codes: string[], text: string, limit: number) {
  const filters = [
    insightViewFilter(view),
    insightServiceFilter(serviceMatches),
    insightCodeFilter(codes),
    insightPhraseFilter(text),
  ].filter(Boolean);
  return [
    "fields @timestamp, @message, @logStream, kubernetes.pod_name, kubernetes.container_image",
    ...filters.map((filter) => `filter ${filter}`),
    "sort @timestamp desc",
    `limit ${limit}`,
  ].join("\n| ");
}

function insightViewFilter(view: LogView) {
  const pattern =
    view === "error"
      ? "(?i)(^|[^A-Za-z])(error|fatal|panic|exception|traceback)([^A-Za-z]|$)"
      : view === "warn"
        ? "(?i)(^|[^A-Za-z])(warning|warn)([^A-Za-z]|$)"
        : view === "memory"
          ? "(?i)(out of memory|oom[- ]?killed|javascript heap|cannot allocate memory|heap out of memory)"
          : view === "gateway_timeout"
            ? "(?i)(gateway time-?outs?|upstream timed out|upstream timeout|\\b504\\b)"
            : "";
  return pattern ? `@message like /${pattern}/` : "";
}

function insightServiceFilter(serviceMatches: string[]) {
  const body = serviceMatches.map((match) => escapeInsights(match.trim())).filter(Boolean).join("|");
  if (!body) return "";
  const pattern = `(?i)(${body})`;
  return `@message like /${pattern}/ or @logStream like /${pattern}/ or kubernetes.container_image like /${pattern}/`;
}

function insightCodeFilter(codes: string[]) {
  const parts = codes.map((code) => {
    const body = escapeInsights(code.trim());
    return body ? `@message like /(^|[^A-Za-z0-9_])${body}([^A-Za-z0-9_]|$)/` : "";
  }).filter(Boolean);
  return parts.join(" or ");
}

function insightPhraseFilter(text: string) {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 256) return "";
  return `@message like /(?i)${escapeInsights(clean)}/`;
}
