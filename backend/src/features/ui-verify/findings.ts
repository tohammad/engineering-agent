/** What the checker (checker.mjs) reports, and the pure rules around it: what counts, what changed between two looks, how a report reads. */

export type Severity = "error" | "warning";

export interface CheckerFinding {
  rule: string;
  severity: Severity;
  selector: string;
  message: string;
  text: string;
}

export interface CheckerSize {
  viewport: string;
  width: number;
  theme: string;
  picture: string;
  findings: CheckerFinding[];
}

export interface CheckerResult {
  baseUrl: string;
  pagePath: string;
  signedIn: boolean;
  fatal: string;
  sizes: CheckerSize[];
}

export interface Finding extends CheckerFinding {
  viewport: string;
  theme: string;
}

/** One finding per place it shows: the same problem at another size or theme is another finding, since the fix may differ. */
export const flatten = (result: CheckerResult): Finding[] => result.sizes.flatMap((size) => size.findings.map((finding) => ({ ...finding, viewport: size.viewport, theme: size.theme })));

/** Identifies a finding across looks. The message is left out because it holds measurements that change as the fix does. */
export const keyOf = (finding: Finding) => [finding.rule, finding.viewport, finding.theme, finding.selector || finding.message.slice(0, 80)].join("|");

export const counts = (findings: Finding[]) => ({ errors: findings.filter((item) => item.severity === "error").length, warnings: findings.filter((item) => item.severity === "warning").length });

export interface Comparison {
  fixed: Finding[];
  remaining: Finding[];
  introduced: Finding[];
}

/** What the last round did: what is gone, what is still there, and what is new (a fix that broke something else). */
export function compare(before: Finding[], after: Finding[]): Comparison {
  const beforeKeys = new Set(before.map(keyOf));
  const afterKeys = new Set(after.map(keyOf));
  return { fixed: before.filter((item) => !afterKeys.has(keyOf(item))), remaining: after.filter((item) => beforeKeys.has(keyOf(item))), introduced: after.filter((item) => !beforeKeys.has(keyOf(item))) };
}

/** The look passes when nothing is an error. Warnings are reported but never keep the loop going: they are matters of taste. */
export const passes = (findings: Finding[]) => findings.every((item) => item.severity !== "error");

/** Replaces the sign-in details in a line of output, so they are never shown or saved, even if a page or a tool prints them. */
export function redact(line: string, secrets: Array<string | undefined>) {
  return secrets.filter((secret): secret is string => Boolean(secret && secret.length >= 3)).reduce((text, secret) => text.split(secret).join("***"), line);
}

/** {env} is the chosen environment's address, {stage} its id, {url:name} another of its addresses, and {port:id} a target served from the run's copy. */
export function fillTemplate(template: string, values: { env: string; stage?: string; urls?: Record<string, string>; ports: Record<string, number> }) {
  return template
    .replace(/\{env\}/g, values.env)
    .replace(/\{stage\}/g, values.stage ?? "")
    .replace(/\{url:([a-z][a-z0-9-]*)\}/g, (_, name: string) => values.urls?.[name] ?? "")
    .replace(/\{port:([a-z][a-z0-9-]*)\}/g, (_, id: string) => `http://localhost:${values.ports[id] ?? 0}`);
}

const never = [/(^|\/)package(-lock)?\.json$/, /(^|\/)(yarn|pnpm)-lock\.ya?ml$/, /\.(test|spec)\.[jt]sx?$/, /(^|\/)__tests__\//, /(^|\/)(webpack|craco|babel|jest|tsconfig|\.eslintrc)[^/]*$/, /(^|\/)\.env/];

/** Files the agent may not change: packages, lockfiles, tests, build configuration, and whatever the policy denies. */
export function notAllowed(file: string, deny: RegExp[]) {
  return never.some((pattern) => pattern.test(file)) || deny.some((pattern) => pattern.test(file));
}

export interface RoundFact {
  number: number;
  errors: number;
  warnings: number;
  fixed: number;
  introduced: number;
  files: number;
  said?: string;
}

export interface VerifyFacts {
  id: string;
  applicationName: string;
  environment: string;
  page: string;
  story: string;
  base: string;
  branch: string;
  targets: string[];
  rounds: RoundFact[];
  before: Finding[];
  after: Finding[];
  files: Array<{ repository: string; path: string; status: string }>;
  reverted: string[];
  checks: Array<{ label: string; before: string; after: string }>;
  pictures: Array<{ name: string; before?: string; after?: string }>;
  stoppedBecause: "clean" | "rounds" | "nothing" | "sign-in" | "stuck" | "report";
  fatal?: string;
}

const table = (findings: Finding[], limit = 25) =>
  findings.length === 0
    ? ["None."]
    : [
        "| Rule | Where | Size / theme | What |",
        "| --- | --- | --- | --- |",
        ...findings.slice(0, limit).map((item) => `| ${item.rule} | \`${item.selector || "page"}\` | ${item.viewport} / ${item.theme} | ${item.message.replace(/\|/g, "/")} |`),
        ...(findings.length > limit ? [`| … | | | ${findings.length - limit} more |`] : []),
      ];

export function verifyReport(facts: VerifyFacts): string {
  const before = counts(facts.before);
  const after = counts(facts.after);
  const headline = {
    clean: "No errors are left.",
    rounds: "Stopped at the round limit: errors are left, listed below.",
    nothing: "Nothing needed fixing.",
    "sign-in": "Could not sign in, so nothing was checked.",
    stuck: "Stopped: the agent made no change that helped.",
    report: "Report only: errors were found and nothing was changed.",
  }[facts.stoppedBecause];
  return [
    `# UI check of ${facts.page} on ${facts.environment}`,
    "",
    `${facts.applicationName} · ${facts.targets.join(", ")} · branch \`${facts.branch}\` from \`${facts.base}\``,
    ...(facts.story ? ["", `**Story:** ${facts.story.split("\n")[0].slice(0, 300)}`] : []),
    "",
    `**Result:** ${headline}`,
    ...(facts.fatal ? ["", `> ${facts.fatal}`] : []),
    "",
    `| | Errors | Warnings |`,
    `| --- | --- | --- |`,
    `| Before | ${before.errors} | ${before.warnings} |`,
    `| After | ${after.errors} | ${after.warnings} |`,
    "",
    "## Rounds",
    ...(facts.rounds.length ? ["| Round | Errors | Warnings | Fixed | New | Files changed |", "| --- | --- | --- | --- | --- | --- |", ...facts.rounds.map((round) => `| ${round.number} | ${round.errors} | ${round.warnings} | ${round.fixed} | ${round.introduced} | ${round.files} |`)] : ["No fix rounds were needed."]),
    "",
    "## Still wrong",
    ...table(facts.after),
    "",
    "## Files changed",
    ...(facts.files.length ? facts.files.map((file) => `- ${file.repository}: \`${file.path}\` (${file.status})`) : ["None."]),
    ...(facts.reverted.length ? ["", "## Put back (not allowed to change)", ...facts.reverted.map((file) => `- \`${file}\``)] : []),
    ...(facts.checks.length ? ["", "## Checks", ...facts.checks.map((check) => `- ${check.label}: ${check.before} before, ${check.after} after`)] : []),
    "",
    "## Pictures",
    ...(facts.pictures.length ? facts.pictures.map((picture) => `- ${picture.name}: ${[picture.before ? `before \`${picture.before}\`` : "", picture.after ? `after \`${picture.after}\`` : ""].filter(Boolean).join(", ")}`) : ["None."]),
  ].join("\n");
}
