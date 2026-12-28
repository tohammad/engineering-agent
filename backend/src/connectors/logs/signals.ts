/** A view of a log line. "all" keeps every line; the others keep lines that match that signal. */
export type LogView = "all" | "error" | "warn" | "memory" | "gateway_timeout" | "security";

export const logViews: LogView[] = ["all", "error", "warn", "memory", "gateway_timeout", "security"];

export const logViewLabels: Record<LogView, string> = {
  all: "All",
  error: "Errors",
  warn: "Warnings",
  memory: "Memory",
  gateway_timeout: "Gateway timeout",
  security: "Security",
};

export type LogLevel = "error" | "warn" | "info";
export type LogSignal = "memory" | "gateway_timeout" | "security";

const memoryPattern =
  /\b(out of memory|oom[\s-]?killed|oomkill|javascript heap|heap out of memory|allocation failed|cannot allocate memory|memory cgroup|reached heap limit|fatal error: invalid|container.*(killed|oom))\b|\boom\b/i;

const gatewayPattern =
  /\bgateway\s*time-?outs?\b|\bupstream timed out\b|\bupstream timeout\b|\b504\s+gateway\b|\bstatus(?:\s*code)?[\s:=]+504\b|\b(?:error|http)(?:\s*code)?[\s:=]+504\b|\bHTTP\/\d(?:\.\d)?["\s]+504\b/i;

const errorPattern = /\b(ERROR|FATAL|PANIC|EXCEPTION|TRACEBACK)\b|"level"\s*:\s*"error"|\blevel=(?:error|fatal|panic)\b/i;
const warnPattern = /\b(WARN|WARNING)\b|"level"\s*:\s*"warn(?:ing)?"|\blevel=warn(?:ing)?\b/i;

/**
 * Lines that look like an attack or a failed authorization. Kept deliberately broad and product-neutral:
 * authorization denials and "not authorized" codes, forged or spoofed gateway/consumer identity headers,
 * and the usual injection and traversal probes (SQL, NoSQL operators, path traversal, cross-site script).
 * An application adds its own indicators of compromise through securityTerms in its logs.yaml.
 */
const securityPattern = new RegExp(
  [
    "\\bnot\\s+authori[sz]ed\\b",
    "\\b(unauthori[sz]ed|forbidden|access\\s+denied)\\b",
    "\\b(invalid|forged|spoofed|tampered)\\s+(token|signature|consumer|header|credential)",
    "\\bx-(consumer|authenticated|credential|forwarded)[-a-z]*\\b",
    "\\bunion\\s+select\\b|\\bselect\\b.{0,40}\\bfrom\\b.{0,40}\\bwhere\\b",
    "\\$where\\b|\\$ne\\b|\\$gt\\b|\\$regex\\b",
    "\\.\\./\\.\\./|%2e%2e%2f|/etc/passwd",
    "<script\\b|onerror\\s*=|javascript:",
    "\\bSQL\\s*injection\\b|\\bbrute\\s*force\\b|\\brate\\s*limit(?:ed|ing)?\\b",
  ].join("|"),
  "i",
);

/** A line is a security signal if the built-in pattern matches, or if it contains one of the application's own terms. */
function hasSecuritySignal(message: string, securityTerms: string[]): boolean {
  if (securityPattern.test(message)) return true;
  if (securityTerms.length === 0) return false;
  const haystack = message.toLowerCase();
  return securityTerms.some((term) => term && haystack.includes(term.toLowerCase()));
}

export function classifyLog(message: string, securityTerms: string[] = []): { level: LogLevel; signals: LogSignal[] } {
  const signals: LogSignal[] = [];
  if (memoryPattern.test(message)) signals.push("memory");
  if (gatewayPattern.test(message)) signals.push("gateway_timeout");
  if (hasSecuritySignal(message, securityTerms)) signals.push("security");
  const level: LogLevel = errorPattern.test(message) ? "error" : warnPattern.test(message) ? "warn" : "info";
  return { level, signals };
}

export function matchesView(message: string, view: LogView, securityTerms: string[] = []) {
  if (view === "all") return true;
  const classified = classifyLog(message, securityTerms);
  if (view === "error") return classified.level === "error";
  if (view === "warn") return classified.level === "warn";
  return classified.signals.includes(view);
}

/** The phrases the Security view searches for: the built-in attack markers plus the application's own terms. */
export function securityQueryTerms(securityTerms: string[] = []): string[] {
  const builtin = [
    "not authorized",
    "not authorised",
    "unauthorized",
    "forbidden",
    "access denied",
    "SQL injection",
    "union select",
    "x-consumer-username",
    "x-authenticated-userid",
    "brute force",
  ];
  return [...new Set([...builtin, ...securityTerms.filter(Boolean)])];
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
            : view === "security"
              ? '?"not authorized" ?"not authorised" ?"Unauthorized" ?"Forbidden" ?"access denied" ?"SQL injection" ?"union select" ?"x-consumer" ?"x-authenticated" ?"brute force"'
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
            : view === "security"
              ? "(?i)(not authori[sz]ed|unauthori[sz]ed|forbidden|access denied|sql injection|union select|x-consumer|x-authenticated|brute force)"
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
