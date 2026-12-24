/** One command run before and after the audit, so a worse result is caught: a lint, a build, the unit tests. */
export interface UiAuditCheck {
  id: string;
  label: string;
  command: string;
  /** Relative to the repository. */
  cwd: string;
  timeoutMinutes: number;
}

/** A screen the audit takes a picture of before and after, with the structure of what is on it. */
export interface UiAuditScreen {
  id: string;
  name: string;
  about: string;
}

/**
 * How the application's interface is audited against its design system, and what the audit may never do. The guardrails (no library change, no
 * functional change, no breaking change) are enforced after the agent has finished, by looking at the diff, so they do not depend on the agent obeying.
 */
export interface UiAuditPolicy {
  /** The repository whose interface is audited. */
  repository: string;
  /** The folder of the interface inside it, such as ui. */
  uiRoot: string;
  /** The branches an audit may start from (a * stands for any characters). The audit never changes them: it works on a branch of its own. */
  baseBranches: string[];
  /** The new branch is this plus an id. */
  branchPrefix: string;
  /** The folder of the design system under the application's design folder. Empty: the design folder itself. */
  designFolder: string;
  /** What may change when only styles may: stylesheets. */
  styleExtensions: string[];
  /** What may also change when markup is allowed: the components that draw the screen. */
  markupExtensions: string[];
  /** Paths (globs, from the repository root) that may never change, besides the ones that never may (packages, lockfiles, tests, configuration). */
  deny: string[];
  /** Where changes may be: globs from the repository root. Empty: everything under uiRoot/src. */
  allow: string[];
  /** Named parts of the interface to offer in the console, such as the customer dashboard. A person can also type any path. */
  scopes: Array<{ name: string; paths: string[] }>;
  checks: UiAuditCheck[];
  /** Pictures before and after. Absent: no pictures, and the report says so. */
  capture?: { suite: string; environment: string; screens: UiAuditScreen[] };
  /** true: a person may turn a guardrail off for one audit. false: the guardrails are always on. */
  allowRelax: boolean;
  /** The most files one audit may change. A bigger change is a sign it went wrong. */
  maxFiles: number;
  /**
   * Tests that run on the change itself, after the agent has fixed it. A command may contain {files}: the changed files, relative to cwd, so only
   * the tests around the change run. A failure that the starting point did not have goes back to the agent.
   */
  tests: UiAuditCheck[];
  /** Names of the application's integration suites (testing.yaml), such as a Playwright login-and-screens suite, run against the changed copy on the isolated test stack. */
  e2eSuites: string[];
  /** How many times a failing test or check is sent back to the agent to fix before the audit stops and says what still fails. */
  fixRounds: number;
}

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown, fallback: string[]) => (Array.isArray(value) ? value.map(text).filter(Boolean) : fallback);

/** Reads the `ui_audit:` part of an application's policy.yaml. Mistakes are errors, so a typo cannot quietly widen what an audit may change. */
export function normalizeUiAudit(raw: Record<string, any> | undefined, source = "policy.yaml"): UiAuditPolicy | undefined {
  if (!raw) return undefined;
  const where = `${source} ui_audit`;
  const repository = text(raw.repository);
  if (!repository) throw new Error(`${where} needs repository: the repository whose interface is audited.`);
  const baseBranches = list(raw.base_branches, []);
  if (baseBranches.length === 0) throw new Error(`${where} needs base_branches: the branches an audit may start from.`);
  const prefix = text(raw.branch_prefix) || "ui-design-audit/";
  if (!/^[A-Za-z0-9._/-]+\/$/.test(prefix)) throw new Error(`${where}.branch_prefix "${prefix}" must end with a slash and use letters, digits and . _ - only.`);
  const extension = (item: string) => (item.startsWith(".") ? item.toLowerCase() : `.${item.toLowerCase()}`);
  const commands = (value: unknown, name: string): UiAuditCheck[] =>
    (Array.isArray(value) ? (value as Array<Record<string, any>>) : []).map((item, index) => {
      const id = text(item?.id).toLowerCase();
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${where}.${name}[${index}] has an invalid id "${text(item?.id)}".`);
      if (!text(item.command)) throw new Error(`${where}.${name}[${index}] (${id}) needs a command.`);
      return { id, label: text(item.label) || id, command: text(item.command), cwd: text(item.cwd) || ".", timeoutMinutes: Math.max(1, Math.min(60, Number(item.timeout_minutes) || 15)) };
    });
  const checks = commands(raw.checks, "checks");
  const tests = commands(raw.tests, "tests");
  const ids = [...checks, ...tests].map((item) => item.id);
  const repeated = ids.find((id, index) => ids.indexOf(id) !== index);
  if (repeated) throw new Error(`${where} uses the id "${repeated}" twice in checks and tests.`);
  let capture: UiAuditPolicy["capture"];
  if (raw.capture) {
    const screens = (Array.isArray(raw.capture.screens) ? raw.capture.screens : []).map((item: Record<string, unknown>, index: number) => {
      const id = text(item?.id).toLowerCase();
      if (!/^[a-z][a-z0-9-]*$/.test(id)) throw new Error(`${where}.capture.screens[${index}] has an invalid id "${text(item?.id)}".`);
      return { id, name: text(item.name) || id, about: text(item.about) };
    });
    if (!text(raw.capture.suite)) throw new Error(`${where}.capture needs suite: the name of the test suite that takes the pictures.`);
    capture = { suite: text(raw.capture.suite), environment: text(raw.capture.environment) || "the local test stack", screens };
  }
  return {
    repository,
    uiRoot: text(raw.ui_root).replace(/^\/+|\/+$/g, "") || "ui",
    baseBranches,
    branchPrefix: prefix,
    designFolder: text(raw.design_folder),
    styleExtensions: list(raw.style_extensions, [".scss", ".css", ".sass"]).map(extension),
    markupExtensions: list(raw.markup_extensions, [".js", ".jsx", ".tsx", ".ts"]).map(extension),
    deny: list(raw.deny, []),
    allow: list(raw.allow, []),
    scopes: (Array.isArray(raw.scopes) ? raw.scopes : []).map((item: Record<string, unknown>, index: number) => {
      const paths = list(item?.paths, []);
      if (!text(item?.name) || paths.length === 0) throw new Error(`${where}.scopes[${index}] needs a name and paths.`);
      return { name: text(item.name), paths };
    }),
    checks,
    tests,
    e2eSuites: list(raw.e2e_suites, []),
    fixRounds: Math.max(0, Math.min(8, raw.fix_rounds === undefined ? 3 : Number(raw.fix_rounds) || 0)),
    ...(capture ? { capture } : {}),
    allowRelax: raw.allow_relax === true,
    maxFiles: Math.max(1, Math.min(500, Number(raw.max_files) || 60)),
  };
}
