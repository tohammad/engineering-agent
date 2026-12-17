import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { LocalServices, renderCommand, type ServiceHost } from "../src/platform/services/runner.js";
import { attachConfiguration, attachLaunchDocument } from "../src/platform/services/debug-launch.js";
import { applyPortsFile, normalizeServices, readApplicationServices, selectServices } from "../src/platform/services/settings.js";

const defs = normalizeServices({
  services: [
    { id: "db", kind: "container", container: "mongo1", port: 27018, group: "infra" },
    { id: "api", command: "node server.js", cwd: ".", port: 3000, group: "backend", depends_on: ["db"] },
    { id: "web", command: "npm start", cwd: ".", group: "ui", depends_on: ["api"] },
  ],
}).services;

function fake() {
  const calls: string[] = [];
  const open = new Set<number>();
  const pids = new Set<number>();
  let nextPid = 100;
  const host: ServiceHost = {
    async run(file, args) {
      calls.push([file, ...args].join(" "));
      if (args[0] === "info") return "27";
      if (args[0] === "inspect") return open.has(27018) ? "true" : "false";
      if (args[0] === "start") open.add(27018);
      if (args[0] === "stop") open.delete(27018);
      return "";
    },
    portOpen: async (port) => open.has(port),
    listeners: async () => [],
    alive: (pid) => pids.has(pid),
    spawnDetached: (script) => { calls.push(`spawn ${script.split("\n").pop()}`); const pid = nextPid++; pids.add(pid); if (script.includes("server.js")) open.add(3000); return pid; },
    kill: (pid) => { pids.delete(pid); open.delete(3000); },
    sleep: async () => {},
  };
  return { host, calls, open };
}

const make = (host: ServiceHost) => new LocalServices({ applicationId: "t", definitions: defs, workspaceRoot: os.tmpdir(), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "svc-")), host });

test("start brings dependencies up first and stop leaves them alone", async () => {
  const { host, calls } = fake();
  const services = make(host);
  assert.deepEqual(selectServices(defs, "web").map((item) => item.id), ["db", "api", "web"]);
  const started = await services.start("api");
  assert.deepEqual(started.map((item) => [item.id, item.action]), [["db", "started"], ["api", "started"]]);
  assert.ok(calls.indexOf("docker start mongo1") < calls.findIndex((item) => item.startsWith("spawn")));
  const stopped = await services.stop("api");
  assert.deepEqual(stopped.map((item) => [item.id, item.action]), [["api", "stopped"]]);
  assert.equal((await services.status("db"))[0].state, "running");
});

test("free port ends a listener the agent did not start, and only on a service port", async () => {
  const { host, open } = fake();
  open.add(3000);
  const listeners = new Map<number, number[]>([[3000, [4242]]]);
  const killed: number[] = [];
  const freeing: ServiceHost = {
    ...host,
    listeners: async (port) => listeners.get(port) ?? [],
    kill: (pid) => { killed.push(pid); listeners.set(3000, []); open.delete(3000); },
  };
  const services = make(freeing);
  const freed = await services.freePort("api");
  assert.deepEqual(freed.map((item) => item.action), ["stopped"]);
  assert.match(freed[0].message, /Freed port 3000 \(pid 4242\)/);
  assert.deepEqual(killed, [4242]);
  const again = await services.freePort("api");
  assert.equal(again[0].action, "already-stopped");
});

test("a port answered by a process the agent did not start is never stopped", async () => {
  const { host, open } = fake();
  open.add(3000);
  const services = make(host);
  assert.equal((await services.status("api"))[0].state, "external");
  assert.equal((await services.stop("api"))[0].action, "skipped");
});

test("a service whose dependency fails is not started", async () => {
  const { host } = fake();
  const failing: ServiceHost = { ...host, run: async (file, args) => { if (args[0] === "start") throw new Error("no such container"); return host.run(file, args); } };
  const results = await make(failing).start("web");
  // Everything that cannot start is reported, down the chain: api needs db, and web needs api.
  assert.deepEqual(results.map((item) => [item.id, item.action]), [["db", "failed"], ["api", "skipped"], ["web", "skipped"]]);
  assert.match(results[1].message, /db failed/);
  assert.match(results[2].message, /api was not started/);
});

const optional = normalizeServices({
  services: [
    { id: "db", kind: "container", container: "mongo1", port: 27018 },
    { id: "chain", kind: "container", container: "peer1", port: 7051, depends_on: ["db"] },
    { id: "api", command: "node server.js", cwd: ".", port: 3000, depends_on: ["db"], optional_depends_on: ["chain"] },
    { id: "other", command: "node other.js", cwd: "." },
  ],
}).services;

test("an optional dependency starts first, and the service starts even when it does not come up", async () => {
  assert.deepEqual(selectServices(optional, "api", true).map((item) => item.id), ["db", "chain", "api"]);

  const { host, open } = fake();
  open.add(27018);
  const failing: ServiceHost = { ...host, run: async (file, args) => { if (args[0] === "start" && args[1] === "peer1") throw new Error("the peer panics"); return host.run(file, args); } };
  const services = new LocalServices({ applicationId: "t", definitions: optional, workspaceRoot: os.tmpdir(), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "svc-")), host: failing });
  const results = await services.start("api");

  assert.deepEqual(results.map((item) => [item.id, item.action]), [["db", "already-running"], ["chain", "failed"], ["api", "started"]]);
  assert.match(results[2].message, /Started without chain, which did not come up/);
});

test("when what the optional dependency needs fails, both are skipped, the service that needs it too, and the others carry on", async () => {
  const { host } = fake();
  const failing: ServiceHost = { ...host, run: async (file, args) => { if (args[0] === "start" && args[1] === "mongo1") throw new Error("no such container"); return host.run(file, args); } };
  const services = new LocalServices({ applicationId: "t", definitions: optional, workspaceRoot: os.tmpdir(), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "svc-")), host: failing });
  const results = await services.start("all");

  // db fails, so chain and api (which need db) are skipped; "other" needs nothing and still starts.
  assert.deepEqual(results.map((item) => [item.id, item.action]), [["db", "failed"], ["chain", "skipped"], ["api", "skipped"], ["other", "started"]]);
});

test("an optional dependency that is also required, or that is not listed, is refused", () => {
  assert.throws(() => normalizeServices({ services: [{ id: "a", command: "a" }, { id: "b", command: "b", depends_on: ["a"], optional_depends_on: ["a"] }] }), /both depends_on and optional_depends_on/);
  assert.throws(() => normalizeServices({ services: [{ id: "b", command: "b", optional_depends_on: ["zzz"] }] }), /not listed/);
});

test("a service that runs outside the agent is up, so it does not block what depends on it", async () => {
  const { host, open } = fake();
  open.add(27018); // db is running
  open.add(3000); // the api answers on its port, but not from a process the agent started
  const services = new LocalServices({ applicationId: "t", definitions: defs, workspaceRoot: os.tmpdir(), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "svc-")), host });
  const results = await services.start("web");

  assert.deepEqual(results.map((item) => [item.id, item.action]), [["db", "already-running"], ["api", "skipped"], ["web", "started"]]);
});

test("a UI service can be pointed at another environment, which is remembered, protected from being switched by accident, and kept on restart", async () => {
  const stagedDefs = normalizeServices({
    services: [{
      id: "ui", command: "npm run start", cwd: ".", port: 4200,
      stages: [{ id: "qa", label: "QA", command: "npm run start-qa" }, { id: "prod", label: "Production", command: "npm run start-prod", confirm: true }],
    }],
  }).services;
  const spawned: string[] = [];
  const open = new Set<number>();
  const pids = new Set<number>();
  const host: ServiceHost = {
    async run() { return ""; },
    portOpen: async (port) => open.has(port),
    listeners: async () => [],
    alive: (pid) => pids.has(pid),
    spawnDetached: (script) => { spawned.push(script.split("\n").pop()!); const pid = 500 + spawned.length; pids.add(pid); open.add(4200); return pid; },
    kill: (pid) => { pids.delete(pid); open.delete(4200); },
    sleep: async () => {},
  };
  const services = new LocalServices({ applicationId: "t", definitions: stagedDefs, workspaceRoot: os.tmpdir(), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "svc-")), host });

  assert.deepEqual((await services.status("ui"))[0].stages, [{ id: "qa", label: "QA", confirm: false }, { id: "prod", label: "Production", confirm: true }]);
  assert.equal((await services.start("ui", { stage: "qa" }))[0].action, "started");
  assert.deepEqual(spawned, ["npm run start-qa"], "the environment's own command runs, not the default");
  const running = (await services.status("ui"))[0];
  assert.equal(running.stage, "qa");
  assert.match(running.detail ?? "", /against QA/);

  assert.match((await services.start("ui", { stage: "" }))[0].message, /Already running against qa/, "starting again does not quietly switch it");
  assert.equal(spawned.length, 1);

  assert.equal((await services.restart("ui")).at(-1)?.action, "started");
  assert.equal(spawned.at(-1), "npm run start-qa", "a restart keeps the environment it had");
  assert.equal((await services.restart("ui", { stage: "prod" })).at(-1)?.action, "started");
  assert.equal(spawned.at(-1), "npm run start-prod");
  assert.equal((await services.restart("ui", { stage: "" })).at(-1)?.action, "started");
  assert.equal(spawned.at(-1), "npm run start", "an empty choice is the default again");
  assert.equal((await services.status("ui"))[0].stage, undefined);

  await services.stop("ui");
  const unknown = await services.start("ui", { stage: "nope" });
  assert.equal(unknown[0].action, "failed");
  assert.match(unknown[0].message, /no environment "nope"\. It can run against: qa, prod/);
  assert.equal(spawned.length, 4, "nothing was started for an unknown environment");
});

test("service stages need an id of lower-case letters, a command, and a process service", () => {
  const make = (stages: unknown, extra: Record<string, unknown> = {}) => () => normalizeServices({ services: [{ id: "ui", command: "npm start", ...extra, stages: stages as never }] });
  assert.doesNotThrow(make([{ id: "qa", command: "npm run qa" }]));
  assert.throws(make([{ id: "Q A", command: "x" }]), /stage with id "Q A"/);
  assert.throws(make([{ id: "qa" }]), /stage qa needs a command/);
  assert.throws(make([{ id: "qa", command: "a" }, { id: "qa", command: "b" }]), /lists a stage twice/);
  assert.throws(() => normalizeServices({ services: [{ id: "db", kind: "container", container: "c", stages: [{ id: "qa", command: "x" }] as never }] }), /stages are for process services/);
});

test("a debugger that is always listening is shown as on, with how to attach, and needs no mode to switch", async () => {
  const always = normalizeServices({ services: [{ id: "py", command: "python -m debugpy --listen 9260 -m app", cwd: ".", port: 3008, debug_port: 9260, debug_always: true, debug_adapter: "python" }] }).services;
  const open = new Set<number>();
  const pids = new Set<number>();
  const host: ServiceHost = {
    async run() { return ""; },
    portOpen: async (port) => open.has(port),
    listeners: async () => [],
    alive: (pid) => pids.has(pid),
    spawnDetached: () => { pids.add(900); open.add(3008); return 900; },
    kill: (pid) => { pids.delete(pid); open.delete(3008); },
    sleep: async () => {},
  };
  const services = new LocalServices({ applicationId: "t", definitions: always, workspaceRoot: os.tmpdir(), stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "svc-")), host });
  const stopped = (await services.status("py"))[0];
  assert.deepEqual([stopped.debugPort, stopped.debugAlways, stopped.debugAdapter, stopped.debug], [9260, true, "python", undefined], "known before it starts, but not on until it runs");
  await services.start("py");
  const running = (await services.status("py"))[0];
  assert.equal(running.debug, true);
  assert.match(running.detail ?? "", /debugger on port 9260/);
  // Asking for the debugger mode on a service that has none to switch is refused, not pretended.
  await services.stop("py");
  const refused = (await services.start("py", { debug: true }))[0];
  assert.equal(refused.action, "failed");
  assert.match(refused.message, /always on \(port 9260\)/);
});

test("debug_always needs a debug port, and the adapter is node, python or go", () => {
  assert.throws(() => normalizeServices({ services: [{ id: "p", command: "x", debug_always: true }] }), /debug_always needs debug_port/);
  assert.throws(() => normalizeServices({ services: [{ id: "p", command: "x", debug_port: 9000, debug_adapter: "java" }] }), /Use node, python or go/);
  assert.doesNotThrow(() => normalizeServices({ services: [{ id: "p", command: "x", debug_port: 9000, debug_adapter: "node" }] }));
  assert.throws(() => normalizeServices({ services: [{ id: "p", command: "{delve} .", debug_port: 9000, debug_adapter: "node" }] }), /debug_adapter node and also uses \{delve\}/);
});

test("a Go service is inferred as Delve and a Node token as the inspector", () => {
  const go = normalizeServices({ services: [{ id: "api", command: "{delve} .", cwd: "acme-rfqManagement", debug_port: 39302 }] }).services[0];
  const node = normalizeServices({ services: [{ id: "web", command: "node {inspect} server.js", debug_port: 9229 }] }).services[0];
  assert.equal(go.debugAdapter, "go");
  assert.equal(node.debugAdapter, "node");
  const attach = attachConfiguration(go);
  assert.equal(attach?.type, "go");
  assert.equal(attach?.mode, "remote");
  assert.equal(attach?.host, "127.0.0.1");
  assert.equal(attach?.port, 39302);
  assert.equal(attach?.cwd, "${workspaceFolder}/acme-rfqManagement");
  const document = attachLaunchDocument([go, node]);
  assert.deepEqual(document.compounds?.[0].configurations, ["Attach: api", "Attach: web"]);
});

test("reading services writes that application's attach file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "attach-"));
  fs.writeFileSync(path.join(dir, "services.yaml"), [
    "services:",
    "  - id: api",
    "    label: API",
    "    cwd: svc",
    "    command: \"{delve} .\"",
    "    port: 8080",
    "    debug_port: 39302",
    "  - id: worker",
    "    label: Worker",
    "    command: node {inspect} worker.js",
    "    debug_port: 9229",
  ].join("\n"));
  const services = readApplicationServices(dir);
  assert.equal(services?.services[0].debugAdapter, "go");
  assert.equal(services?.services[1].debugAdapter, "node");
  const written = JSON.parse(fs.readFileSync(path.join(dir, "debug", "launch.json"), "utf8")) as { configurations: Array<{ name: string; type: string; port?: number }>; compounds: Array<{ name: string }> };
  assert.deepEqual(written.configurations.map((item) => [item.name, item.type, item.port]), [["Attach: API", "go", 39302], ["Attach: Worker", "node", 9229]]);
  assert.equal(written.compounds[0].name, "Attach all");
  const again = fs.readFileSync(path.join(dir, "debug", "launch.json"));
  readApplicationServices(dir);
  assert.deepEqual(fs.readFileSync(path.join(dir, "debug", "launch.json")), again);
});

test("ports_file fills the listen port and {port:name} from one file", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ports-"));
  fs.writeFileSync(path.join(dir, "ports.env"), "web=7004\nremote=7003\n");
  fs.writeFileSync(path.join(dir, "services.yaml"), [
    "ports_file: ports.env",
    "services:",
    "  - id: web",
    "    command: npm start",
    "    port_from: web",
    "    env:",
    "      PORT: \"{port:web}\"",
    "      REMOTE: \"http://localhost:{port:remote}/remoteEntry.js\"",
  ].join("\n"));
  const services = readApplicationServices(dir);
  assert.equal(services?.services[0].port, 7004);
  assert.equal(services?.services[0].env.PORT, "7004");
  assert.equal(services?.services[0].env.REMOTE, "http://localhost:7003/remoteEntry.js");
});

test("debug mode uses Delve for Go and leaves go run otherwise", () => {
  const service = normalizeServices({ services: [{ id: "api", command: "{delve} .", debug_port: 39300 }] }).services[0];
  assert.equal(renderCommand(service, false), "go run .");
  assert.match(renderCommand(service, true), /^dlv debug --headless --listen=127\.0\.0\.1:39300 .* --continue \.$/);
});

test("ports_file refuses two names on the same port", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ports-"));
  fs.writeFileSync(path.join(dir, "ports.env"), "a=9091\nb=9091\n");
  fs.writeFileSync(path.join(dir, "services.yaml"), "ports_file: ports.env\nservices:\n  - { id: a, command: go run ., port_from: a }\n");
  assert.throws(() => readApplicationServices(dir), /port 9091 is assigned to both a and b/);
});

test("a ports_file missing on this machine leaves the application with no local services instead of failing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ports-"));
  fs.writeFileSync(path.join(dir, "services.yaml"), "ports_file: not-here.env\nservices:\n  - { id: a, command: go run ., port_from: a }\n");
  assert.equal(readApplicationServices(dir), undefined);
});

test("applyPortsFile leaves out the sections that need ports when the ports_file is missing on this machine", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ports-"));
  const applied = applyPortsFile(
    { ports_file: "not-here.env", ui_verify: { targets: [{ serve: { command: "npm start", port_from: "web" } }] }, links: { app: "http://localhost:{port:web}" }, costs: { claude: { level: "metered" } } },
    dir,
    "policy.yaml",
  );
  assert.deepEqual(applied, { costs: { claude: { level: "metered" } } });
});

test("a process service shows its repository's branch, and switching fetches a branch that is not here yet", async () => {
  const { host } = fake();
  const root = os.tmpdir();
  let current = "main";
  const local = new Set(["main"]);
  const git: string[] = [];
  const gitHost: ServiceHost = {
    ...host,
    async run(file, args, options) {
      if (file !== "git") return host.run(file, args, options);
      git.push(args.join(" "));
      if (args[0] === "rev-parse") return `${path.join(root, "shop")}\n${current}\n`;
      if (args[0] === "for-each-ref") return [...local].join("\n");
      if (args[0] === "fetch") { local.add(args[2]); return ""; }
      if (args[0] === "switch") { if (!local.has(args[1])) throw new Error(`invalid reference: ${args[1]}`); current = args[1]; }
      return "";
    },
  };
  const services = make(gitHost);
  const rows = await services.status();
  assert.deepEqual(rows.map((item) => [item.id, item.repo, item.branch]), [["db", undefined, undefined], ["api", "shop", "main"], ["web", "shop", "main"]]);
  assert.deepEqual(await services.branches("api"), ["main"]);
  const result = await services.switchBranch("api", "feature/orders");
  assert.equal(result.action, "switched");
  assert.match(result.message, /shop is now on feature\/orders\. Also in this repository: web\./);
  assert.ok(git.includes("fetch origin feature/orders"));
  assert.equal((await services.status("web"))[0].branch, "feature/orders");
  await assert.rejects(services.switchBranch("api", "--force"), /Name a branch/);
  await assert.rejects(services.switchBranch("db", "main"), /not a service in a git repository/);
});
