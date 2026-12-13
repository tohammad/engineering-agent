/**
 * Finds text that looks like a secret or personal data, so it can be stopped before it is sent to an agent, posted on a
 * ticket, or kept in a report. It looks at shape, not meaning, so it can be wrong in both directions: it will miss
 * a secret with no recognisable shape, and flag something harmless. A finding is a reason to look, not proof.
 */
export interface SecretFinding {
  /** Stable id of the kind of thing found, such as aws-access-key. */
  kind: string;
  /** What it is called to a person. */
  label: string;
  /** secret: lets someone in. personal: identifies a person or a payment. */
  severity: "secret" | "personal";
  /** 1-based line of the text it was found on. */
  line: number;
  /** The start of it, with the rest hidden, so the warning never repeats the secret. */
  sample: string;
}

export interface Pattern {
  kind: string;
  label: string;
  severity: SecretFinding["severity"];
  regex: RegExp;
  /** For patterns that capture the secret in group 1 and want to test it. */
  value?: (match: RegExpMatchArray) => string;
  accept?: (value: string) => boolean;
}

const placeholder = /^(<.*>|\{\{.*\}\}|\$\{.*\}|\$[A-Z_]+|x{3,}|\*{3,}|\.{3,}|your[-_ ]|example|sample|dummy|changeme|change[-_]me|\[?redacted|placeholder|null|undefined|none|true|false|process\.env|env\.|[a-z_]+\(\))/i;

/** A long digit run that passes the Luhn check, so a random number is not taken for a card. */
function luhn(digits: string) {
  let sum = 0;
  let flip = false;
  for (let index = digits.length - 1; index >= 0; index -= 1) {
    let n = Number(digits[index]);
    if (flip) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    flip = !flip;
  }
  return sum % 10 === 0;
}

export const secretPatterns: Pattern[] = [
  { kind: "private-key", label: "a private key", severity: "secret", regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g },
  { kind: "aws-access-key", label: "an AWS access key", severity: "secret", regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { kind: "anthropic-key", label: "an Anthropic API key", severity: "secret", regex: /\bsk-ant-[A-Za-z0-9_-]{20,}/g },
  { kind: "openai-key", label: "an API key (sk-...)", severity: "secret", regex: /\bsk-(?!ant-)[A-Za-z0-9]{32,}\b/g },
  { kind: "github-token", label: "a GitHub token", severity: "secret", regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/g },
  { kind: "slack-token", label: "a Slack token", severity: "secret", regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}/g },
  { kind: "google-key", label: "a Google API key", severity: "secret", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { kind: "atlassian-token", label: "an Atlassian API token", severity: "secret", regex: /\bATATT[A-Za-z0-9_=-]{20,}/g },
  { kind: "stripe-key", label: "a Stripe live key", severity: "secret", regex: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/g },
  { kind: "jwt", label: "a JSON web token", severity: "secret", regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { kind: "bearer", label: "a bearer token", severity: "secret", regex: /\bBearer\s+([A-Za-z0-9._~+/-]{24,}=*)/g, value: (match) => match[1] },
  {
    kind: "url-password",
    label: "a password inside a connection string",
    severity: "secret",
    regex: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/'"<>]+:([^\s@/'"<>]{3,})@/gi,
    value: (match) => match[1],
    accept: (value) => !placeholder.test(value),
  },
  {
    kind: "password-assignment",
    label: "a password, secret, or token set to a value",
    severity: "secret",
    regex: /\b(?:pass(?:word|wd)?|pwd|secret|api[_-]?key|access[_-]?key|auth[_-]?token|access[_-]?token|client[_-]?secret|private[_-]?key|token)\b["']?\s*[=:]\s*["']?([^\s"',;)]{6,})/gi,
    value: (match) => match[1],
    accept: (value) => !placeholder.test(value) && /[A-Za-z]/.test(value) && /[0-9A-Z_@#$%^&*!-]/.test(value),
  },
  {
    kind: "card-number",
    label: "a payment card number",
    severity: "personal",
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    value: (match) => match[0].replace(/[ -]/g, ""),
    accept: (value) => value.length >= 13 && value.length <= 19 && luhn(value) && !/^(\d)\1+$/.test(value),
  },
  { kind: "us-ssn", label: "a US social security number", severity: "personal", regex: /\b\d{3}-\d{2}-\d{4}\b/g, accept: (value) => !/^(000|666|9)/.test(value) },
];

export interface ExtraPattern {
  name: string;
  regex: string;
}

export function compileExtraPatterns(extra: ExtraPattern[] = []): Pattern[] {
  return extra.map((item) => ({ kind: `custom-${item.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`, label: item.name, severity: "secret" as const, regex: new RegExp(item.regex, "g") }));
}

const mask = (value: string) => `${value.slice(0, 4)}${value.length > 4 ? "…" : ""} (${value.length} characters)`;

/** Everything in the text that looks like a secret or personal data. At most `limit` findings, in order of position. */
export function scanText(text: string, extra: ExtraPattern[] = [], limit = 20): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const all = [...secretPatterns, ...compileExtraPatterns(extra)];
  const lineStarts = [0];
  for (let index = 0; index < text.length; index += 1) if (text[index] === "\n") lineStarts.push(index + 1);
  const lineOf = (position: number) => {
    let low = 0;
    let high = lineStarts.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (lineStarts[mid] <= position) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
  // The patterns run from the specific to the general, so a value found by a specific one is not found again by "token=...".
  const spans: Array<[number, number]> = [];
  for (const pattern of all) {
    for (const match of text.matchAll(pattern.regex)) {
      const value = pattern.value ? pattern.value(match) : match[0];
      if (pattern.accept && !pattern.accept(value)) continue;
      const position = match.index ?? 0;
      const end = position + match[0].length;
      if (spans.some(([from, to]) => position < to && end > from)) continue;
      spans.push([position, end]);
      findings.push({ kind: pattern.kind, label: pattern.label, severity: pattern.severity, line: lineOf(position), sample: mask(value) });
    }
  }
  return findings.sort((left, right) => left.line - right.line).slice(0, limit);
}

/** The text with each secret or personal value replaced, for text that must be kept or posted. */
export function redactSecrets(text: string, extra: ExtraPattern[] = []): { text: string; count: number } {
  let count = 0;
  let out = text;
  for (const pattern of [...secretPatterns, ...compileExtraPatterns(extra)]) {
    out = out.replace(pattern.regex, (...args) => {
      const groups = args.slice(0, -2) as string[];
      const whole = groups[0];
      const match = Object.assign([...groups], { index: 0 }) as unknown as RegExpMatchArray;
      const value = pattern.value ? pattern.value(match) : whole;
      if (pattern.accept && !pattern.accept(value)) return whole;
      count += 1;
      return pattern.value && value !== whole ? whole.replace(value, `[REDACTED ${pattern.label}]`) : `[REDACTED ${pattern.label}]`;
    });
  }
  return { text: out, count };
}

/** A sentence that says what was found, with no secret in it. */
export function describeFindings(findings: SecretFinding[]) {
  const kinds = new Map<string, number>();
  for (const finding of findings) kinds.set(finding.label, (kinds.get(finding.label) ?? 0) + 1);
  return [...kinds.entries()].map(([label, count]) => (count > 1 ? `${count} × ${label}` : label)).join(", ");
}
