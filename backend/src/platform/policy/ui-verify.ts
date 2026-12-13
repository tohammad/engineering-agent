/** One interface the agent can test and fix: an app a person opens in the browser, or a micro-frontend that such an app loads. */
export interface UiVerifyTarget {
  id: string;
  name: string;
  /** The repository (a name from the application's repositories) and the folder of the interface inside it. */
  repository: string;
  uiRoot: string;
  /** The interface a person opens in the browser (a web app). A micro-frontend is loaded by it, so it is not a host. */
  host: boolean;
  /**
   * A development server started from the run's own copy of the repository, so the browser sees the agent's changes. Absent: the target is
   * only tested where it is already deployed, and a fix cannot be seen until it is deployed.
   */
  serve?: { command: string; /** A different command for one environment, by its id, such as the local stack's own start script. */ commandByEnvironment: Record<string, string>; cwd: string; port: number; readyPath: string; env: Record<string, string>; timeoutSeconds: number };
}

/** A place to test: a staging or test environment. The sign-in details are never kept here; a person gives them for one run. */
export interface UiVerifyEnvironment {
  id: string;
  label: string;
  /** Where the page is deployed, without a path: https://staging.example.com. Used when no host target is served from the run's copy. */
  url: string;
  /** Other addresses of this environment by name, such as a micro-frontend server's. Used as {url:<name>} in a rewrite. */
  urls: Record<string, string>;
  /**
   * true: a development server must use its own port, never a nearby free one. For a backend that only accepts requests from the usual
   * addresses (CORS), where a run on another port would be refused. The run then needs the person's own server on that port to be stopped.
   */
  fixedPorts: boolean;
  /**
   * true (the default): the run starts the interface from its own code, against this environment, so a fix can be seen. false: the
   * environment is tested where it is deployed, which can only be looked at and reported, not fixed (nothing the agent changes is in it).
   */
  served: boolean;
}

export interface UiVerifyViewport {
  name: string;
  width: number;
  height: number;
}

export interface UiVerifyTheme {
  name: string;
  /** JavaScript run in the page to switch to this theme, such as setting data-theme. Empty: the page as it is. */
  script: string;
}

/**
 * How the application's live interface is tested and fixed in a loop: sign in with an account a person gives, open a page at several sizes and
 * themes, find what is wrong, let the agent fix it in a copy of the code, test again, and open a pull request. What the agent may change is
 * limited to the chosen targets' folders, minus `deny`, and is enforced on the diff after the agent has finished.
 */
export interface UiVerifyPolicy {
  /** Branches offered in the console. A run may use any other branch too, unless restrictBase is on. */
  baseBranches: string[];
  /** true: only branches matching baseBranches (a * stands for any characters) may be started from or opened a pull request into. */
  restrictBase: boolean;
  branchPrefix: string;
  targets: UiVerifyTarget[];
  environments: UiVerifyEnvironment[];
  /** The sign-in page and how to fill it. Selectors are CSS. */
  login: {
    path: string;
    /** Pages that ask for the email first: the button that goes on to the password. */
    next?: string;
    email: string;
    password: string;
    submit: string;
    /** Shown only when signed in. */
    success: string;
    timeoutSeconds: number;
    /** Accounts with multi-factor sign-in: the field for the one-time code, and the button that sends it (Enter when absent). */
    otp?: { field: string; submit?: string; timeoutSeconds: number };
  };
  /**
   * Requests for the left address are answered from the right one, so a page opened on the deployed environment can load a micro-frontend served
   * from the run's own copy. {url:<name>} stands for one of the chosen environment's addresses and {port:<target id>} for a target's local address.
   */
  rewrites: Array<{ from: string; to: string }>;
  /** A folder that has Playwright installed (for example the repository that already runs Playwright tests), as repository + dir. */
  playwright: { repository?: string; dir: string; /** An absolute folder that has Playwright installed, used instead of a repository's. */ path?: string };
  viewports: UiVerifyViewport[];
  themes: UiVerifyTheme[];
  /** Paths (globs from the repository root) the agent may never change, besides packages, lockfiles, tests and configuration. */
  deny: string[];
  /** Run before the agent and after, so a worse result is caught: a lint, a build. */
  checks: Array<{ id: string; label: string; command: string; repository: string; cwd: string; timeoutMinutes: number }>;
  fixRounds: number;
  maxFiles: number;
}

const text = (value: unknown) => String(value ?? "").trim();
const list = (value: unknown, fallback: string[]) => (Array.isArray(value) ? value.map(text).filter(Boolean) : fallback);
const id = (value: unknown, where: string) => {
  const found = text(value).toLowerCase();
  if (!/^[a-z][a-z0-9-]*$/.test(found)) throw new Error(`${where} has an invalid id "${text(value)}". Use lower-case letters, digits and hyphens.`);
  return found;
};

const defaultViewports: UiVerifyViewport[] = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "laptop-1280", width: 1280, height: 800 },
  { name: "tablet-1024", width: 1024, height: 768 },
  { name: "mobile-390", width: 390, height: 844 },
];

/** Reads the `ui_verify:` part of an application's policy.yaml. Mistakes are errors, so a typo cannot quietly widen what the agent may change. */
export function normalizeUiVerify(raw: Record<string, any> | undefined, source = "policy.yaml"): UiVerifyPolicy | undefined {
  if (!raw) return undefined;
  const where = `${source} ui_verify`;
  const baseBranches = list(raw.base_branches, []);
  const restrictBase = raw.restrict_base === true;
  if (restrictBase && baseBranches.length === 0) throw new Error(`${where} has restrict_base: true, so it needs base_branches: the only branches a run may start from and open its pull request into.`);
  const prefix = text(raw.branch_prefix) || "ui-verify/";
  if (!/^[A-Za-z0-9._/-]+\/$/.test(prefix)) throw new Error(`${where}.branch_prefix "${prefix}" must end with a slash and use letters, digits and . _ - only.`);
  const targets = (Array.isArray(raw.targets) ? raw.targets : []).map((item: Record<string, any>, index: number) => {
    const name = `${where}.targets[${index}]`;
    const targetId = id(item?.id, name);
    if (!text(item.repository)) throw new Error(`${name} (${targetId}) needs repository.`);
    const serve = item.serve
      ? {
          command: text(item.serve.command),
          commandByEnvironment: Object.fromEntries(Object.entries((item.serve.command_by_environment ?? {}) as Record<string, unknown>).map(([key, value]) => [key, text(value)])),
          cwd: text(item.serve.cwd) || ".",
          port: Number(item.serve.port),
          readyPath: text(item.serve.ready_path) || "/",
          env: Object.fromEntries(Object.entries((item.serve.env ?? {}) as Record<string, unknown>).map(([key, value]) => [key, text(value)])),
          timeoutSeconds: Math.max(10, Math.min(900, Number(item.serve.timeout_seconds) || 240)),
        }
      : undefined;
    if (serve && (!serve.command || !Number.isInteger(serve.port) || serve.port < 1 || serve.port > 65535)) throw new Error(`${name} (${targetId}).serve needs a command and a port.`);
    return { id: targetId, name: text(item.name) || targetId, repository: text(item.repository), host: item.host === true, uiRoot: text(item.ui_root).replace(/^\/+|\/+$/g, "") || ".", ...(serve ? { serve } : {}) } satisfies UiVerifyTarget;
  });
  if (targets.length === 0) throw new Error(`${where} needs targets: at least one interface (an app, a micro-frontend) to test.`);
  const environments = (Array.isArray(raw.environments) ? raw.environments : []).map((item: Record<string, any>, index: number) => {
    const name = `${where}.environments[${index}]`;
    const url = text(item?.url).replace(/\/+$/, "");
    if (!/^https?:\/\//.test(url)) throw new Error(`${name} needs a url that starts with http:// or https://.`);
    const urls = Object.fromEntries(Object.entries((item.urls ?? {}) as Record<string, unknown>).map(([key, value]) => [key, text(value).replace(/\/+$/, "")]));
    return { id: id(item.id, name), label: text(item.label) || text(item.id), url, urls, fixedPorts: item.fixed_ports === true, served: item.served !== false } satisfies UiVerifyEnvironment;
  });
  if (environments.length === 0) throw new Error(`${where} needs environments: at least one place to test (a staging or test environment, the local stack).`);
  const login = raw.login ?? {};
  for (const key of ["path", "email", "password", "submit", "success"]) if (!text(login[key])) throw new Error(`${where}.login needs ${key}.`);
  if (!raw.playwright || (!text(raw.playwright.repository) && !text(raw.playwright.path))) throw new Error(`${where}.playwright needs a repository (and dir) or an absolute path: a folder that has Playwright installed.`);
  if (text(raw.playwright.path) && !/^(\/|[A-Za-z]:[\\/])/.test(text(raw.playwright.path))) throw new Error(`${where}.playwright.path must be an absolute path.`);
  const viewports = Array.isArray(raw.viewports) && raw.viewports.length
    ? raw.viewports.map((item: Record<string, any>, index: number) => ({ name: id(item?.name, `${where}.viewports[${index}]`), width: Math.max(280, Math.min(3840, Number(item.width) || 0)), height: Math.max(400, Math.min(2400, Number(item.height) || 800)) }))
    : defaultViewports;
  const themes = Array.isArray(raw.themes) && raw.themes.length
    ? raw.themes.map((item: Record<string, any>, index: number) => ({ name: id(item?.name, `${where}.themes[${index}]`), script: text(item.script) }))
    : [{ name: "default", script: "" }];
  const checks = (Array.isArray(raw.checks) ? raw.checks : []).map((item: Record<string, any>, index: number) => {
    if (!text(item?.command) || !text(item.repository)) throw new Error(`${where}.checks[${index}] needs a command and a repository.`);
    return { id: id(item.id, `${where}.checks[${index}]`), label: text(item.label) || text(item.id), command: text(item.command), repository: text(item.repository), cwd: text(item.cwd) || ".", timeoutMinutes: Math.max(1, Math.min(60, Number(item.timeout_minutes) || 15)) };
  });
  return {
    baseBranches,
    restrictBase,
    branchPrefix: prefix,
    targets,
    environments,
    login: { path: text(login.path), ...(text(login.next) ? { next: text(login.next) } : {}), ...(login.otp && text(login.otp.field) ? { otp: { field: text(login.otp.field), ...(text(login.otp.submit) ? { submit: text(login.otp.submit) } : {}), timeoutSeconds: Math.max(30, Math.min(600, Number(login.otp.timeout_seconds) || 180)) } } : {}), email: text(login.email), password: text(login.password), submit: text(login.submit), success: text(login.success), timeoutSeconds: Math.max(5, Math.min(120, Number(login.timeout_seconds) || 30)) },
    rewrites: (Array.isArray(raw.rewrites) ? raw.rewrites : []).map((item: Record<string, unknown>) => ({ from: text(item?.from), to: text(item?.to) })).filter((item: { from: string; to: string }) => item.from && item.to),
    playwright: { ...(text(raw.playwright.repository) ? { repository: text(raw.playwright.repository) } : {}), dir: text(raw.playwright.dir) || ".", ...(text(raw.playwright.path) ? { path: text(raw.playwright.path) } : {}) },
    viewports,
    themes,
    deny: list(raw.deny, []),
    checks,
    fixRounds: Math.max(0, Math.min(10, raw.fix_rounds === undefined ? 4 : Number(raw.fix_rounds) || 0)),
    maxFiles: Math.max(1, Math.min(500, Number(raw.max_files) || 40)),
  };
}
