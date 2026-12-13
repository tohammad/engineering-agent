/**
 * A first guess at why a test failed: the product, the test, the environment, the data or the account.
 * It reads only the failure message, so it is a hint to start from, never a verdict. Rules run in order and the first match wins,
 * with the most specific causes first. Anything it cannot place is "unknown" rather than a guess.
 */
export type FailureKind = "environment" | "account" | "data" | "test" | "product" | "unknown";

export interface Triage {
  kind: FailureKind;
  /** How sure the rule is. Only "likely" or "possible", because a message is not proof. */
  confidence: "likely" | "possible";
  why: string;
  next: string;
}

interface Rule {
  kind: FailureKind;
  confidence: Triage["confidence"];
  pattern: RegExp;
  why: string;
  next: string;
}

const RULES: Rule[] = [
  { kind: "environment", confidence: "likely", pattern: /ERR_CONNECTION_(REFUSED|RESET|TIMED_OUT)|ECONNREFUSED|ECONNRESET|ERR_NAME_NOT_RESOLVED|ENOTFOUND|ERR_CERT|ERR_SSL|EAI_AGAIN/i, why: "The browser or test could not reach the application.", next: "Check that the UI and API for this environment are up, then run again." },
  { kind: "environment", confidence: "likely", pattern: /\b(502|503|504)\b.*(gateway|unavailable|timeout)|bad gateway|service unavailable|gateway time-?out/i, why: "The server answered that it is unavailable.", next: "Wait for the environment to recover, then run again. Not a product failure unless it repeats." },
  { kind: "account", confidence: "likely", pattern: /sign-?in failed|login failed|invalid (credentials|password|email)|incorrect (password|email)|account (is )?locked|unauthori[sz]ed|\b401\b|\b403\b/i, why: "Signing in, or the account's permission, was the problem.", next: "Check the test account for this environment in Run tests. It is not tried again, so it will not lock." },
  { kind: "data", confidence: "possible", pattern: /no (such )?(supplier|buyer|connection|record|data|results?) (found|available)|not found in (the )?(list|table)|empty (list|state)|expected .*\b(>|at least)\s*\d|received: ?0\b.*expected/i, why: "The page loaded but the data the test needs was not there.", next: "Check the test account has the supplier, connection or record this case needs in this environment." },
  { kind: "test", confidence: "likely", pattern: /strict mode violation|resolved to \d+ elements|is not a function|cannot read propert|is not defined|SyntaxError|ReferenceError|TypeError|invalid selector|unexpected token/i, why: "The test itself is wrong: a selector matches several things, or the code errored.", next: "Fix the test. This says nothing about the product." },
  { kind: "test", confidence: "possible", pattern: /locator\.\w+: Timeout|waiting for (locator|getBy)|element\(s\) not found|waiting for selector|Timeout \d+ms exceeded.*(click|fill|locator)/i, why: "The test waited for an element that never appeared. The page may have changed, or the test may use the wrong selector.", next: "Open the page by hand. If the element is there, fix the selector. If it is gone, the product changed." },
  { kind: "product", confidence: "possible", pattern: /expect\(.*\)\.(toBe|toEqual|toHaveText|toContainText|toHaveURL|toHaveCount|toBeVisible|toBeHidden|not\.)|expected:.*received:|Expected (string|pattern|substring)|\b(500|400|404|422)\b.*(response|status)|status(Code)?:? ?(500|400|404|422)/i, why: "The page loaded and behaved differently from what the case expects.", next: "Open the page by hand and compare it with the case. If it differs, it is a product issue." },
  { kind: "environment", confidence: "possible", pattern: /Timeout \d+ms exceeded|timed out|navigation.*(timeout|failed)/i, why: "Something took too long. A slow environment is the usual cause.", next: "Run again. If it fails the same way twice it is not a one-off." }
];

const FALLBACK: Triage = { kind: "unknown", confidence: "possible", why: "The message does not point to a clear cause.", next: "Read the message and the steps of the case." };

export function triageFailure(message: string | undefined): Triage {
  const text = (message ?? "").replace(/\u001b\[[0-9;]*m/g, "");
  if (!text.trim()) return FALLBACK;
  const rule = RULES.find((item) => item.pattern.test(text));
  return rule ? { kind: rule.kind, confidence: rule.confidence, why: rule.why, next: rule.next } : FALLBACK;
}

/** The failures of one run grouped by likely cause, biggest first. Used for the one-line summary. */
export function triageSummary(failures: Array<{ triage?: Triage }>): Array<{ kind: FailureKind; count: number }> {
  const counts = new Map<FailureKind, number>();
  for (const failure of failures) {
    const kind = failure.triage?.kind ?? "unknown";
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  return [...counts].map(([kind, count]) => ({ kind, count })).sort((a, b) => b.count - a.count);
}
