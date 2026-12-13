import fs from "node:fs";
import { storyIdFromText } from "../../pipeline/core/story-doc.js";
import { parseDelivery } from "../../pipeline/delivery/options.js";
import { CliOptions, PrMode, RunOrder, TestTier, testTiers } from "../../types.js";

const defaultKeyPattern = /^[A-Z][A-Z0-9]+-\d+$/;

export interface ParseOptions {
  /** Anchored pattern for one issue key. Comes from tracker.key_pattern in agent.yaml. */
  keyPattern?: RegExp;
  /** Used in error messages, such as PROJ-123. */
  keyExample?: string;
}

export function usage(example = "PROJ-123") {
  const second = example.replace(/\d+$/, (digits) => String(Number(digits) + 1));
  return `Usage: npm run agent -- ${example} [${second}] [--context=KEY,KEY] [--pr=separate|one] [--parallel] [--branch=name] [--base=main] [--start-from=branch] [--tracker=jira|off] [--scm=bitbucket|github|gitlab|codecommit] [--database=postgres|mongodb|off] [--account=<id>] [--tier=smoke|sanity|regression] [--only=story|analysis|code-only|manual-subtasks|investigate-bug|resolve-bug|deploy] [--skip=impact-analysis-subtask] [--review=mild|standard|strict] [--review-account=<id>] [--merge=approval|auto] [--merge-strategy=merge|squash|fast-forward] [--deploy=<env>] [--deploy-order=after-merge|before-merge] [--deploy-ref=branch|base] [--approve] [--approve-all] [--plan-only] [--update-status] [--skip-subtasks] [--fresh] [--local|--cloud] [--notes="text"|--notes-file=path] [--attach=path,path] [--files=repo/path,repo/path]
       npm run agent -- --write-story --app=<id> --requirement="text" [--publish] [--implement]
       npm run agent -- --from-story=<draft-id> [--publish]`;
}

export function parseArgs(argv: string[], options: ParseOptions = {}): CliOptions {
  const keyPattern = options.keyPattern ?? defaultKeyPattern;
  const isKey = (value: string) => keyPattern.test(value);
  const continuedContext = storyKeysAfterOpenContext(argv, isKey);
  const storyKeys = unique(argv.filter((arg) => isKey(arg) && !continuedContext.has(arg)));
  const writeStory = argv.includes("--write-story");
  const fromStory = readValue(argv, "from-story")?.trim();
  const publish = argv.includes("--publish");
  if (writeStory && fromStory) throw new Error("Pass either --write-story or --from-story, not both.");
  if (publish && !writeStory && !fromStory) throw new Error("--publish needs --write-story or --from-story.");
  if (storyKeys.length > 0 && (writeStory || fromStory)) {
    throw new Error("A written story does not take an issue key. Use --from-story to implement one that was already written.");
  }
  if (!writeStory && !fromStory && storyKeys.length === 0) {
    throw new Error(usage(options.keyExample));
  }

  const contextKeys = unique([
    ...readValues(argv, "context")
      .flatMap((value) => value.split(","))
      .map((item) => item.trim())
      .filter(Boolean),
    ...continuedContext,
  ]);
  for (const key of contextKeys) {
    if (!isKey(key)) {
      throw new Error(`Invalid context story "${key}". Use issue keys such as ${options.keyExample ?? "PROJ-123"}.`);
    }
  }

  const prMode = parsePrMode(readValue(argv, "pr") ?? "separate");
  const order = parseOrder(argv);
  if (order === "parallel" && prMode === "one") {
    throw new Error("Stories that share one pull request run as one piece of work. Drop --parallel, or use --pr=separate so each story can run at the same time.");
  }
  const branch = readValue(argv, "branch");
  if (branch && prMode === "separate" && storyKeys.length > 1) {
    throw new Error("--branch is for --pr=one, or for a single story. Separate stories use their issue keys as branch names.");
  }

  if (argv.includes("--local") && argv.includes("--cloud")) {
    throw new Error("Pass either --local or --cloud, not both.");
  }
  const base = readValue(argv, "base")?.trim() || undefined;
  const startFrom = readValue(argv, "start-from")?.trim() || undefined;
  const notesFile = readValue(argv, "notes-file");
  if (notesFile && !fs.existsSync(notesFile)) throw new Error(`--notes-file not found: ${notesFile}`);
  const notesText = [readValue(argv, "notes"), notesFile ? fs.readFileSync(notesFile, "utf8") : undefined].filter((text) => text?.trim()).join("\n\n");
  const requirementFile = readValue(argv, "requirement-file");
  if (requirementFile && !fs.existsSync(requirementFile)) throw new Error(`--requirement-file not found: ${requirementFile}`);
  let requirement = [readValue(argv, "requirement"), requirementFile ? fs.readFileSync(requirementFile, "utf8") : undefined]
    .filter((text) => text?.trim())
    .join("\n\n")
    .trim();
  let notes = notesText;
  if (writeStory && !requirement) {
    if (!notes.trim()) throw new Error('--write-story needs --requirement="text" or --requirement-file=path.');
    requirement = notes.trim();
    notes = "";
  }
  if (requirement.length > 20_000) throw new Error("The requirement is limited to 20,000 characters.");
  const applicationId = readValue(argv, "app")?.trim();
  if (writeStory && !applicationId) throw new Error("--write-story needs --app=<application id>.");
  if (fromStory && !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(fromStory)) {
    throw new Error(`Invalid --from-story=${fromStory}. Use the draft id, for example draft-export-invoices.`);
  }
  const explicitOnly = readValue(argv, "only");
  const implement =
    argv.includes("--implement") ||
    (writeStory && Boolean(explicitOnly) && explicitOnly !== "story") ||
    (Boolean(fromStory) && explicitOnly !== "story");
  let only = explicitOnly ?? "full";
  if ((writeStory || fromStory) && !implement) only = "story";
  if (implement && only === "story") only = "full";
  const list = (name: string) => unique(readValues(argv, name).flatMap((value) => value.split(",")).map((item) => item.trim()).filter(Boolean));

  const delivery = parseDelivery(argv);
  if (only === "deploy" && !delivery.deployEnv) throw new Error("--only=deploy needs --deploy=<environment>.");
  if (only === "deploy" && storyKeys.length === 0) throw new Error("--only=deploy needs a story key, so the branch can be found.");
  if (only === "deploy") {
    delivery.review = "off";
    delivery.reviewAccount = undefined;
    delivery.merge = "off";
  }

  const implementing = new Set(storyKeys);
  const draftId = writeStory ? storyIdFromText(requirement) : "";
  return {
    storyKey: storyKeys[0] ?? draftId,
    storyKeys: storyKeys.length > 0 ? storyKeys : draftId ? [draftId] : [],
    contextKeys: contextKeys.filter((key) => !implementing.has(key)),
    batchKeys: storyKeys,
    prMode,
    order,
    branch,
    base,
    startFrom,
    only,
    skip: readValues(argv, "skip").flatMap(csv),
    ...profileFlags(argv),
    approve: argv.includes("--approve") || argv.includes("--approve-all"),
    approveAll: argv.includes("--approve-all"),
    planOnly: argv.includes("--plan-only"),
    fresh: argv.includes("--fresh"),
    updateStatus: argv.includes("--update-status"),
    // --skip-jira-tasks is the earlier name.
    skipSubtasks: argv.includes("--skip-subtasks") || argv.includes("--skip-jira-tasks"),
    account: readValue(argv, "account"),
    runtime: argv.includes("--cloud") ? "cloud" : argv.includes("--local") ? "local" : "auto",
    notes: notes || undefined,
    attachments: list("attach"),
    files: list("files"),
    writeStory,
    applicationId: applicationId || undefined,
    project: readValue(argv, "project")?.trim() || undefined,
    requirement: requirement || undefined,
    publish,
    implement,
    fromStory: fromStory || undefined,
    tracker: parseTool(argv, "tracker"),
    scm: parseTool(argv, "scm"),
    database: parseTool(argv, "database"),
    delivery,
  };
}

function csv(value: string | undefined) {
  return (value ?? "").split(",").map((item) => item.trim()).filter(Boolean);
}

const efforts = ["low", "medium", "high", "xhigh", "max"] as const;
const gateNames = ["implementation", "pr", "merge", "deploy"];

/** --effort, --with, --gate, --with-suite, --skip-suite: how this run differs from the defaults. */
function profileFlags(argv: string[]) {
  const all = (name: string) => argv.filter((arg) => arg.startsWith(`--${name}=`)).flatMap((arg) => csv(arg.slice(name.length + 3)));
  const effort = readValue(argv, "effort")?.trim().toLowerCase();
  if (effort && !(efforts as readonly string[]).includes(effort)) throw new Error(`Unknown --effort=${effort}. Use ${efforts.join(", ")}.`);
  const gates = all("gate").map((name) => name.toLowerCase());
  for (const gate of gates) if (!gateNames.includes(gate)) throw new Error(`Unknown --gate=${gate}. Use ${gateNames.join(", ")}.`);
  const tiers = all("tier").map((name) => name.toLowerCase());
  for (const tier of tiers) if (!(testTiers as string[]).includes(tier)) throw new Error(`Unknown --tier=${tier}. Use ${testTiers.join(", ")}.`);
  const fixAttempts = readValue(argv, "fix-attempts")?.trim();
  if (fixAttempts !== undefined && !/^[0-9]$/.test(fixAttempts)) throw new Error(`--fix-attempts=${fixAttempts} must be a number from 0 to 9.`);
  return {
    ...(argv.includes("--write-tests") ? { writeTests: true } : {}),
    ...(fixAttempts !== undefined ? { fixAttempts: Number(fixAttempts) } : {}),
    ...(effort ? { effort: effort as (typeof efforts)[number] } : {}),
    enable: all("with"),
    gates,
    withSuites: all("with-suite"),
    skipSuites: all("skip-suite"),
    ...(tiers.length ? { tiers: [...new Set(tiers)] as TestTier[] } : {}),
  };
}

/** Free text from a chat or phone, such as "Implement PROJ-123 --approve". Only issue keys and flags are kept. */
export function parseMobileText(text: string, options: ParseOptions = {}): CliOptions {
  const keyPattern = options.keyPattern ?? defaultKeyPattern;
  const tokens = text.split(/\s+/).filter((token) => keyPattern.test(token) || token.startsWith("--"));
  if (!tokens.some((token) => keyPattern.test(token))) {
    throw new Error(`The trigger needs an issue key, for example: Implement ${options.keyExample ?? "PROJ-123"}`);
  }
  return parseArgs(tokens, options);
}

export function parsePrMode(value: string): PrMode {
  const normalized = value.toLowerCase();
  if (normalized === "one" || normalized === "shared" || normalized === "combined") return "one";
  if (normalized === "separate" || normalized === "split") return "separate";
  throw new Error(`Unknown --pr=${value}. Use --pr=one or --pr=separate.`);
}

export function parseOrder(argv: string[]): RunOrder {
  const named = readValue(argv, "order")?.toLowerCase();
  const parallel = argv.includes("--parallel");
  if (parallel && named === "sequence") throw new Error("Pass either --parallel or --order=sequence, not both.");
  if (named && named !== "parallel" && named !== "sequence") throw new Error(`Unknown --order=${named}. Use --order=sequence or --order=parallel.`);
  return parallel || named === "parallel" ? "parallel" : "sequence";
}

function storyKeysAfterOpenContext(argv: string[], isKey: (value: string) => boolean) {
  const keys = new Set<string>();
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--context=") || !arg.trim().endsWith(",")) continue;
    for (let next = index + 1; next < argv.length; next += 1) {
      if (argv[next].startsWith("--")) break;
      if (!isKey(argv[next])) break;
      keys.add(argv[next]);
    }
  }
  return keys;
}

function parseTool(argv: string[], name: string) {
  const value = readValue(argv, name)?.trim().toLowerCase();
  if (!value) return undefined;
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(value)) throw new Error(`Invalid --${name}=${value}. Use a tool id such as jira, bitbucket, or off.`);
  return value;
}

function readValue(argv: string[], name: string) {
  return readValues(argv, name)[0];
}

function readValues(argv: string[], name: string) {
  const prefix = `--${name}=`;
  return argv.filter((arg) => arg.startsWith(prefix)).map((arg) => arg.slice(prefix.length));
}

function unique(values: string[]) {
  return [...new Set(values)];
}
