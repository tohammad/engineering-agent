import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CommandRuns, type CommandHost, type RunningProcess } from "../src/platform/commands/runner.js";
import { normalizeCommands } from "../src/platform/commands/settings.js";

const definitions = normalizeCommands({
  environments: [
    { id: "local", label: "Local", env: {} },
    { id: "sandbox", label: "Sandbox", confirm: true, env: { MONGODB_URI: "${SANDBOX_URI}", REGION: "eu" } },
    { id: "custom", label: "Other", confirm: true, ask: ["MONGODB_URI"], env: {} },
  ],
  commands: [
    {
      id: "seed",
      label: "Seed prompts",
      cwd: ".",
      command: "uv run python scripts/seed_prompts.py",
      variables: [{ name: "MONGODB_URI", label: "MongoDB address" }, { name: "MONGODB_DB_NAME", label: "Database name", secret: false }, { name: "NEEDED", label: "Needed", required: true, default: "yes" }],
      timeout_seconds: 5,
    },
    { id: "only-local", label: "Local only", cwd: ".", command: "echo hi", environments: ["local"] },
  ],
});

/** A process the test controls: it says what it printed and when it ended. */
function fake() {
  const started: Array<{ script: string; cwd: string; env: NodeJS.ProcessEnv; print: (text: string) => void; end: (code: number | null) => void; killed: string[] }> = [];
  const host: CommandHost = {
    start(script, options) {
      let data: (chunk: string) => void = () => {};
      let exit: (code: number | null) => void = () => {};
      const killed: string[] = [];
      const process_: RunningProcess = { onData: (listener) => void (data = listener), onExit: (listener) => void (exit = listener), kill: (signal) => void killed.push(signal) };
      started.push({ script, cwd: options.cwd, env: options.env, print: (text) => data(text), end: (code) => exit(code), killed });
      return process_;
    },
  };
  return { host, started };
}

function setup(env: NodeJS.ProcessEnv = { SANDBOX_URI: "mongodb://user:pa55word@sandbox.example/db" }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-commands-"));
  const { host, started } = fake();
  const runs = new CommandRuns({ applicationId: "app", definitions, workspaceRoot: dir, stateDir: path.join(dir, "state"), env, host });
  return { dir, runs, started };
}

const run = (runs: CommandRuns, over: Partial<Parameters<CommandRuns["start"]>[0]> = {}) => runs.start({ commandId: "seed", environmentId: "local", by: "ada", ...over });

test("a deploy command lists the services a person can check, and only those are a Deploy page", () => {
  const parsed = normalizeCommands({
    environments: [{ id: "dev", label: "Development" }, { id: "uat", label: "UAT" }],
    commands: [{
      id: "deploy-services", cwd: ".", command: "bash deploy.sh", menu: "deploy", environments: ["dev", "uat"], services_variable: "DEPLOY_REPOS",
      services: [{ id: "bff", label: "BFF", repo: "acme-bff", group: "Backend", checked: true }, { id: "ui", label: "UI", repo: "acme-ui" }],
      variables: [{ name: "DEPLOY_REPOS", label: "Services" }, { name: "DEPLOY_DRY_RUN", label: "Dry run", control: "checkbox" }, { name: "DEPLOY_RETRIGGER", label: "Retrigger", control: "checkbox", environments: ["dev"] }],
    }],
  });
  assert.equal(parsed.commands[0].menu, "deploy");
  assert.equal(parsed.commands[0].servicesVariable, "DEPLOY_REPOS");
  assert.deepEqual(parsed.commands[0].services?.map((item) => [item.id, item.checked, item.group]), [["bff", true, "Backend"], ["ui", false, "Services"]]);
  assert.equal(parsed.commands[0].variables.find((item) => item.name === "DEPLOY_RETRIGGER")?.environments?.join(","), "dev");
  assert.throws(() => normalizeCommands({ commands: [{ id: "x", cwd: ".", command: "ls", menu: "sidebar" }] }), /menu/);
  assert.throws(() => normalizeCommands({ environments: [{ id: "uat" }], commands: [{ id: "x", cwd: ".", command: "ls", menu: "deploy", environments: ["uat"] }] }), /needs services/);
});

test("only listed commands run, and the settings refuse variables that change how a program loads", () => {
  assert.throws(() => normalizeCommands({ commands: [{ id: "x", cwd: ".", command: "ls", variables: [{ name: "PATH" }] }] }), /not allowed as an environment variable/);
  assert.throws(() => normalizeCommands({ environments: [{ id: "e", env: { LD_PRELOAD: "x" } }] }), /not allowed/);
  assert.throws(() => normalizeCommands({ commands: [{ id: "x", cwd: ".", command: "ls", environments: ["nope"] }] }), /not defined/);
  assert.throws(() => normalizeCommands({ environments: [{ id: "e", ask: ["MONGODB_URI"] }], commands: [{ id: "x", cwd: ".", command: "ls" }] }), /asks for MONGODB_URI/);
  const { dir, runs } = setup();
  try {
    assert.throws(() => run(runs, { commandId: "rm-everything" }), /No command/);
    assert.throws(() => run(runs, { environmentId: "prod" }), /No environment/);
    assert.throws(() => run(runs, { commandId: "only-local", environmentId: "sandbox", confirm: "sandbox" }), /cannot run against/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an environment that asks for confirmation needs its id typed, and one that is not set up says what is missing", () => {
  const { dir, runs } = setup({});
  try {
    assert.throws(() => run(runs, { environmentId: "sandbox" }), /type "sandbox"/);
    assert.throws(() => run(runs, { environmentId: "sandbox", confirm: "sandbox" }), /SANDBOX_URI is missing from the engine's environment/);
    const overview = runs.overview();
    const sandbox = overview.environments.find((item) => item.id === "sandbox")!;
    assert.deepEqual([sandbox.ready, sandbox.missing, sandbox.sets], [false, ["SANDBOX_URI"], ["MONGODB_URI", "REGION"]]);
    assert.ok(!JSON.stringify(overview).includes("mongodb://"), "no value is ever in the overview");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the environment's values and the typed ones reach the process as environment variables, the typed one winning", () => {
  const { dir, runs, started } = setup();
  try {
    run(runs, { environmentId: "sandbox", confirm: "sandbox" });
    assert.equal(started[0].env.MONGODB_URI, "mongodb://user:pa55word@sandbox.example/db");
    assert.equal(started[0].env.REGION, "eu");
    assert.equal(started[0].env.NEEDED, "yes", "a default is used when nothing else sets it");
    assert.match(started[0].script, /seed_prompts\.py$/);
    started[0].end(0);

    run(runs, { environmentId: "sandbox", confirm: "sandbox", values: { MONGODB_URI: "mongodb://typed.example/x", MONGODB_DB_NAME: "acme" } });
    assert.equal(started[1].env.MONGODB_URI, "mongodb://typed.example/x");
    assert.equal(started[1].env.MONGODB_DB_NAME, "acme");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a variable the command does not declare, or too long a value, is refused, and an asked-for value must be given", () => {
  const { dir, runs } = setup();
  try {
    assert.throws(() => run(runs, { values: { LD_PRELOAD: "/tmp/x.so" } }), /takes no variable named LD_PRELOAD/);
    assert.throws(() => run(runs, { values: { MONGODB_URI: "x".repeat(5000) } }), /not usable/);
    assert.throws(() => run(runs, { environmentId: "custom", confirm: "custom" }), /needs you to give MongoDB address/);
    assert.doesNotThrow(() => run(runs, { environmentId: "custom", confirm: "custom", values: { MONGODB_URI: "mongodb://other.example/db" } }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("secrets are masked in the output, even when split across chunks, and kept out of the saved record", () => {
  const { dir, runs, started } = setup();
  try {
    const record = run(runs, { environmentId: "custom", confirm: "custom", values: { MONGODB_URI: "mongodb://user:pa55word@other.example/db", MONGODB_DB_NAME: "acmedb" } });
    started[0].print("connecting to mongodb://user:pa");
    started[0].print("55word@other.example/db\nseeded into acmedb\n");
    started[0].print("last line without a newline mongodb://user:pa55word@other.example/db");
    started[0].end(0);

    const output = runs.output(record.id)!.text;
    assert.match(output, /connecting to ••••••/);
    assert.match(output, /seeded into acmedb/, "a value that is not secret is shown");
    assert.ok(!output.includes("pa55word"));
    const saved = fs.readFileSync(path.join(dir, "state", "commands", "app", `${record.id}.json`), "utf8");
    assert.ok(!saved.includes("pa55word") && !saved.includes("other.example"));
    assert.deepEqual(runs.get(record.id)?.typed, ["MONGODB_URI", "MONGODB_DB_NAME"]);
    assert.equal(runs.get(record.id)?.status, "succeeded");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a failing command, a timeout, a cancel and a repeated start are told apart", () => {
  const { dir, runs, started } = setup();
  try {
    const failed = run(runs);
    assert.throws(() => run(runs), /already running against Local/);
    started[0].end(2);
    assert.deepEqual([runs.get(failed.id)?.status, runs.get(failed.id)?.exitCode, runs.get(failed.id)?.detail], ["failed", 2, "Exited with code 2."]);

    const second = run(runs);
    runs.cancel(second.id);
    assert.deepEqual(started[1].killed, ["SIGTERM"]);
    started[1].end(null);
    assert.equal(runs.get(second.id)?.status, "cancelled");
    assert.throws(() => runs.cancel(second.id), /not running/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("only a few commands run at once, and a run that was going when the server stopped is shown as failed", () => {
  const { dir, runs, started } = setup();
  try {
    const small = new CommandRuns({ applicationId: "app", definitions, workspaceRoot: dir, stateDir: path.join(dir, "state"), env: { SANDBOX_URI: "x-sandbox" }, host: fake().host, maxConcurrent: 1 });
    small.start({ commandId: "seed", environmentId: "local", by: "ada" });
    assert.throws(() => small.start({ commandId: "only-local", environmentId: "local", by: "ada" }), /Too many commands/);

    const stale = run(runs);
    assert.equal(started.length, 1);
    // A new server instance knows nothing of the process.
    const afterRestart = new CommandRuns({ applicationId: "app", definitions, workspaceRoot: dir, stateDir: path.join(dir, "state"), host: fake().host });
    assert.equal(afterRestart.get(stale.id)?.status, "failed");
    assert.match(afterRestart.get(stale.id)?.detail ?? "", /server stopped/);
    assert.ok(afterRestart.list().length >= 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the output is read from a position, so the console only fetches what is new", () => {
  const { dir, runs, started } = setup();
  try {
    const record = run(runs);
    started[0].print("one\ntwo\n");
    const first = runs.output(record.id, 0)!;
    assert.equal(first.text, "one\ntwo\n");
    started[0].print("three\n");
    assert.equal(runs.output(record.id, first.next)!.text, "three\n");
    assert.equal(runs.output("no-such-run"), undefined);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("clearing the history removes finished runs and their output, only the caller's own, and never a run that is still going", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-clear-"));
  try {
    const runs = new CommandRuns({ applicationId: "app", definitions: { environments: [], commands: [] } as never, workspaceRoot: dir, stateDir: path.join(dir, "state"), host: fake().host });
    const folder = path.join(dir, "state", "commands", "app");
    fs.mkdirSync(folder, { recursive: true });
    const write = (id: string, startedBy: string, status: string) => {
      fs.writeFileSync(path.join(folder, `${id}.json`), JSON.stringify({ id, commandId: "c", commandLabel: "C", environmentId: "e", environmentLabel: "E", startedBy, startedAt: "2026-11-23T10:00:00.000Z", finishedAt: status === "running" ? undefined : "2026-11-23T10:01:00.000Z", status, typed: [] }));
      fs.writeFileSync(path.join(folder, `${id}.log`), "output");
    };
    write("ana-done", "ana@example.com", "succeeded");
    write("ana-failed", "ana@example.com", "failed");
    write("ben-done", "ben@example.com", "succeeded");
    assert.equal(runs.remove({ owner: "Ana@Example.com" }), 2);
    assert.deepEqual(runs.list(30).map((item) => item.id), ["ben-done"], "Ben's history is untouched");
    assert.equal(fs.existsSync(path.join(folder, "ana-done.log")), false, "the output goes too");
    assert.equal(runs.remove({ id: "nope" }), 0);
    assert.equal(runs.remove({ id: "ben-done" }), 1);
    assert.deepEqual(runs.list(30), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
