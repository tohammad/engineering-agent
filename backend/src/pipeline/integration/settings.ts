import { IntegrationService, IntegrationSettings, IntegrationSuite, IntegrationSuiteType, RelatedTests, TestDataSettings, TestDataStep, TestTier, testTiers } from "../../types.js";

export const defaultPlaywrightCommand = "npx playwright test";

export interface RawIntegration {
  write_tests?: boolean;
  max_fix_attempts?: number | string;
  on_failure?: string;
  services?: RawService[];
  suites?: RawSuite[];
  test_data?: RawTestData;
}

interface RawTestData {
  prefix_env?: string;
  prefix?: string;
  verify?: Array<string | RawStep>;
  seed?: Array<string | RawStep>;
  reset?: Array<string | RawStep>;
}

interface RawStep {
  command?: string;
  repository?: string;
  dir?: string;
}

interface RawService {
  name?: string;
  repository?: string;
  dir?: string;
  command?: string;
  ready_url?: string;
  ready_pattern?: string;
  timeout_seconds?: number | string;
  env?: Record<string, unknown>;
}

interface RawSuite {
  name?: string;
  type?: string;
  repository?: string;
  dir?: string;
  command?: string;
  setup?: string | string[];
  base_url?: string;
  env?: Record<string, unknown>;
  timeout_minutes?: number | string;
  when?: string | string[];
  optional?: boolean;
  tier?: string;
  known_failures?: string | string[];
  services?: string | string[];
  related?: { mode?: string; command?: string; sources?: string | string[]; tests?: string | string[]; full_when?: string | string[] };
  teardown?: string | string[];
  guard?: { env?: string; pattern?: string };
}

/** integration_testing in application.yaml. Without it the agent finds and runs the repositories' own suites. */
export function normalizeIntegration(raw: RawIntegration | undefined, appId: string, repositories: string[]): IntegrationSettings {
  const known = new Set(repositories);
  const checkRepository = (owner: string, repository?: string) => {
    if (repository && !known.has(repository)) {
      throw new Error(`Application ${appId}: ${owner} names repository "${repository}", which is not in repositories.`);
    }
  };
  const onFailure = raw?.on_failure ?? "stop";
  if (onFailure !== "stop" && onFailure !== "continue") {
    throw new Error(`Application ${appId}: integration_testing.on_failure is "${onFailure}". Use stop or continue.`);
  }

  const services: IntegrationService[] = (raw?.services ?? []).map((service, index) => {
    const name = service.name || `service-${index + 1}`;
    if (!service.command) throw new Error(`Application ${appId}: integration service ${name} needs a command.`);
    checkRepository(`integration service ${name}`, service.repository);
    if (service.ready_pattern) assertPattern(appId, name, service.ready_pattern);
    return {
      name,
      repository: service.repository,
      dir: service.dir,
      command: service.command,
      readyUrl: service.ready_url || undefined,
      readyPattern: service.ready_pattern || undefined,
      timeoutSeconds: positive(service.timeout_seconds, 120),
      env: stringMap(service.env),
    };
  });

  const suites: IntegrationSuite[] = (raw?.suites ?? []).map((suite, index) => {
    const type = (suite.type ?? "command").toLowerCase() as IntegrationSuiteType;
    if (type !== "playwright" && type !== "command") {
      throw new Error(`Application ${appId}: integration suite type "${suite.type}". Use playwright or command.`);
    }
    const name = suite.name || `${type}-${index + 1}`;
    const command = suite.command || (type === "playwright" ? defaultPlaywrightCommand : "");
    if (!command) throw new Error(`Application ${appId}: integration suite ${name} needs a command.`);
    checkRepository(`integration suite ${name}`, suite.repository);
    return {
      name,
      type,
      repository: suite.repository,
      dir: suite.dir,
      command,
      setup: Array.isArray(suite.setup) ? suite.setup : suite.setup ? [suite.setup] : [],
      baseUrl: suite.base_url || undefined,
      env: stringMap(suite.env),
      timeoutMinutes: positive(suite.timeout_minutes, 30),
      when: strings(suite.when),
      ...(suite.optional === true ? { optional: true } : {}),
      ...(suite.tier ? { tier: tierOf(appId, name, suite.tier) } : {}),
      ...(strings(suite.known_failures).length ? { knownFailures: knownFailuresOf(appId, name, strings(suite.known_failures)) } : {}),
      services: strings(suite.services),
      ...(suite.related ? { related: normalizeRelated(appId, name, suite.related) } : {}),
      teardown: strings(suite.teardown),
      ...(suite.guard?.env && suite.guard.pattern ? { guard: guardOf(appId, name, suite.guard) } : {}),
    };
  });
  const serviceNames = new Set(services.map((service) => service.name));
  for (const suite of suites) {
    const missing = (suite.services ?? []).find((name) => !serviceNames.has(name));
    if (missing) throw new Error(`Application ${appId}: integration suite ${suite.name} needs service "${missing}", which is not in integration_testing.services (${[...serviceNames].join(", ") || "none"}).`);
  }
  const names = suites.map((suite) => suite.name);
  const duplicate = names.find((name, index) => names.indexOf(name) !== index);
  if (duplicate) throw new Error(`Application ${appId}: integration suite name "${duplicate}" is used twice.`);

  return {
    ...(raw?.test_data ? { testData: normalizeTestData(raw.test_data, appId, checkRepository) } : {}),
    writeTests: raw?.write_tests !== false,
    maxFixAttempts: Math.max(0, Math.floor(Number(raw?.max_fix_attempts ?? 2) || 0)),
    onFailure,
    services,
    suites,
  };
}

function normalizeRelated(appId: string, suite: string, raw: NonNullable<RawSuite["related"]>): RelatedTests {
  const mode = String(raw.mode ?? "").toLowerCase();
  if (mode !== "files" && mode !== "tests") throw new Error(`Application ${appId}: suite ${suite} related.mode is "${raw.mode ?? ""}". Use files or tests.`);
  const command = raw.command?.trim() ?? "";
  const placeholder = mode === "files" ? "{files}" : "{tests}";
  if (!command.includes(placeholder)) throw new Error(`Application ${appId}: suite ${suite} related.command must contain ${placeholder}, where the ${mode === "files" ? "changed files" : "related test files"} go.`);
  return { mode, command, sources: strings(raw.sources), tests: mode === "tests" ? strings(raw.tests).length ? strings(raw.tests) : ["test/**/*.spec.js", "test/**/*.test.js"] : strings(raw.tests), fullWhen: strings(raw.full_when) };
}

/** The prefix must say test and end in an underscore, so a collection name can never be read as a real one. */
const prefixPattern = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*_$/;

function normalizeTestData(raw: RawTestData, appId: string, checkRepository: (owner: string, repository?: string) => void): TestDataSettings {
  const prefix = String(raw.prefix ?? "").trim();
  if (!prefixPattern.test(prefix) || !prefix.includes("test")) {
    throw new Error(`Application ${appId}: integration_testing.test_data.prefix "${prefix}" must be lower case, contain "test", and end in an underscore, such as zz_test_.`);
  }
  const steps = (name: string, list: Array<string | RawStep> | undefined): TestDataStep[] =>
    (list ?? []).map((item) => {
      const step = typeof item === "string" ? { command: item } : item;
      if (!step.command?.trim()) throw new Error(`Application ${appId}: a test_data.${name} step has no command.`);
      checkRepository(`test_data.${name}`, step.repository);
      return { command: step.command.trim(), repository: step.repository, dir: step.dir };
    });
  const verify = steps("verify", raw.verify);
  if (verify.length === 0) {
    throw new Error(`Application ${appId}: test_data needs a verify command. It must succeed only when the application really uses the prefix for every collection, so seeding can never write into real data.`);
  }
  return { prefixEnv: raw.prefix_env?.trim() || "TEST_COLLECTION_PREFIX", prefix, verify, seed: steps("seed", raw.seed), reset: steps("reset", raw.reset) };
}

function strings(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value : value ? [value] : []).map((item) => String(item).trim()).filter(Boolean);
}

function guardOf(appId: string, name: string, raw: { env?: string; pattern?: string }) {
  assertPattern(appId, `${name} guard`, raw.pattern!);
  return { env: raw.env!, pattern: raw.pattern! };
}

function assertPattern(appId: string, name: string, pattern: string) {
  try {
    new RegExp(pattern);
  } catch {
    throw new Error(`Application ${appId}: ready_pattern of ${name} is not a valid regular expression.`);
  }
}

function positive(value: unknown, fallback: number) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
}

function tierOf(appId: string, suite: string, value: string): TestTier {
  const tier = value.trim().toLowerCase();
  if (!(testTiers as string[]).includes(tier)) throw new Error(`Application ${appId}: integration suite ${suite} has tier "${value}". Use ${testTiers.join(", ")}.`);
  return tier as TestTier;
}

function knownFailuresOf(appId: string, suite: string, items: string[]) {
  for (const item of items) {
    const match = item.match(/^\/(.+)\/$/);
    if (!match) continue;
    try {
      new RegExp(match[1]);
    } catch {
      throw new Error(`Application ${appId}: integration suite ${suite} has known_failures "${item}", which is not a valid regular expression.`);
    }
  }
  return items;
}

/** Whether a failing test title is one the suite lists as already failing on the base branch. */
export function isKnownFailure(suite: Pick<IntegrationSuite, "knownFailures">, title: string) {
  return (suite.knownFailures ?? []).some((item) => {
    const match = item.match(/^\/(.+)\/$/);
    return match ? new RegExp(match[1]).test(title) : title.includes(item);
  });
}

function stringMap(value: Record<string, unknown> | undefined) {
  return Object.fromEntries(Object.entries(value ?? {}).map(([key, item]) => [key, String(item)]));
}

/**
 * The suites a run uses: those marked optional only when the run asks for them (--with-suite), and never those it
 * leaves out (--skip-suite). Names the application does not have are returned, so the run can say so.
 */
export function suitesForRun(suites: IntegrationSuite[], profile: { withSuites?: string[]; skipSuites?: string[]; tiers?: TestTier[] } | undefined) {
  const wanted = new Set(profile?.withSuites ?? []);
  const dropped = new Set(profile?.skipSuites ?? []);
  const tiers = new Set(profile?.tiers ?? []);
  const known = new Set(suites.map((suite) => suite.name));
  // A run that names tiers runs the suites in them, optional or not, and the optional ones it asked for by name.
  // A suite with no tier counts as regression. A run that names none runs the suites it always did.
  const inTier = (suite: IntegrationSuite) => tiers.has(suite.tier ?? "regression");
  const chosen = (suite: IntegrationSuite) => (tiers.size > 0 ? inTier(suite) || wanted.has(suite.name) : !suite.optional || wanted.has(suite.name));
  return {
    suites: suites.filter((suite) => chosen(suite) && !dropped.has(suite.name)),
    unknown: [...wanted, ...dropped].filter((name) => !known.has(name)),
  };
}
