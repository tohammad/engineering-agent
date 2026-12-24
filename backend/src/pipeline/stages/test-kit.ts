import fs from "node:fs";
import path from "node:path";

import { RunContext } from "../core/deps.js";
import { saveState } from "../core/state.js";
import { kitsDir } from "../test-kits/kit.js";
import { parseKitReply, testKitFixPrompt, testKitPrompt } from "../test-kits/generate.js";
import { testKitsFor } from "../test-kits/index.js";
import type { TestKit } from "../../model/test-kits.js";

import { followUpAgent, runAgent } from "./agent.js";
import { changedRepositories } from "./pull-request.js";

/** Times the agent is asked to fix what a local run of the kit found. */
const fixAttempts = 2;

/**
 * Test kit writer: the agent writes the story's test kit from the change (the messages to send and the log lines that prove each step), the
 * orchestrator saves it in the application's test-kits folder, runs it on the local services, and sends failed steps back to the agent. The
 * pull request then carries the results. Nothing here stops the run: a kit that cannot be written or run is reported and the run goes on.
 */
export async function testKitStage(run: RunContext) {
  const { app, config, stories, state, scope, log } = run;
  const key = stories[0]?.key ?? "";
  if (!app.dir) return log(`${app.name} has no folder in agent-config, so there is nowhere to keep a test kit.`);
  const file = path.join(kitsDir(app.dir), `${key}.yaml`);
  const existing = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined;
  const prompt = testKitPrompt({ app, stories, key, branch: scope.branch, repositories: changedRepositories(run), existing });

  let snapshot = await runAgent(run, "test_kit", prompt);
  let parsed = parseKitReply(snapshot.result ?? "", key);
  if ("error" in parsed) {
    log(`The test kit was not readable (${parsed.error}). Asking again.`);
    snapshot = await followUpAgent(run, "test_kit", `Your last reply had no readable kit: ${parsed.error} Reply again with the summary and the whole kit as one fenced yaml block in the format above.`);
    parsed = parseKitReply(snapshot.result ?? "", key);
  }
  if ("error" in parsed) return record(run, { key, file: "", passed: 0, failed: 0, notRun: 0, note: `the agent did not return a readable kit (${parsed.error})` });
  save(run, file, parsed.yaml, Boolean(existing));

  const skip = await reasonNotToRun(run, parsed.kit);
  if (skip) {
    log(`The test kit was not run locally: ${skip}.`);
    return record(run, { key, file, passed: 0, failed: 0, notRun: parsed.kit.steps.length, note: skip });
  }

  const runner = (run.deps.testKits ?? ((cfg, id) => testKitsFor(cfg, id, true)))(config, app.id);
  let kit = parsed.kit;
  for (let attempt = 0; ; attempt += 1) {
    // Each run starts a new session, so log lines from an earlier attempt are not taken for this one.
    runner.clear(key, "local");
    const failures: Array<{ title: string; detail: string }> = [];
    let notRun = 0;
    for (const step of kit.steps) {
      if (!step.send && step.expect.length === 0) {
        notRun += 1;
        continue;
      }
      try {
        const result = await runner.runStep({ key, step: step.id, environment: "local", values: {}, by: "agent" });
        log(`Test kit, ${step.title}: ${result.status}.`);
        if (result.status === "failed") failures.push({ title: step.title, detail: result.detail });
      } catch (error) {
        // A step that needs a value nobody gave cannot run here; a person fills it in on the Test kits page.
        log(`Test kit, ${step.title}: not run (${(error as Error).message})`);
        notRun += 1;
      }
    }
    const passed = kit.steps.length - failures.length - notRun;
    if (failures.length === 0 || attempt >= fixAttempts) {
      log(`Test kit: ${passed} passed, ${failures.length} failed, ${notRun} left for a person.`);
      return record(run, { key, file, passed, failed: failures.length, notRun, report: runner.report(key, "local"), ...(notRun ? { note: `${notRun} step${notRun === 1 ? " is" : "s are"} checked by a person.` } : {}) });
    }
    log(`${failures.length} test kit step${failures.length === 1 ? "" : "s"} failed. Asking the agent to fix ${failures.length === 1 ? "it" : "them"} (${attempt + 1} of ${fixAttempts}).`);
    snapshot = await followUpAgent(run, "test_kit", testKitFixPrompt(failures, scope.branch));
    const fixed = parseKitReply(snapshot.result ?? "", key);
    if (!("error" in fixed)) {
      save(run, file, fixed.yaml, true);
      kit = fixed.kit;
    }
  }
}

/** Why the kit cannot run on this machine's services now, or undefined when it can. */
async function reasonNotToRun(run: RunContext, kit: TestKit): Promise<string | undefined> {
  const { app, config, scope } = run;
  if (!kit.steps.some((step) => step.send || step.expect.length)) return "every step is checked by a person";
  if (!scope.localWorkspace) return "the agent works in the cloud, away from this machine's services";
  if (app.isolation.mode === "worktree") return "the run works in its own worktree, and the local services run the main checkout";
  if (!app.services) return "the application lists no local services";
  const runner = (run.deps.testKits ?? ((cfg, id) => testKitsFor(cfg, id, true)))(config, app.id);
  const local = runner.environments.find((item) => item.id === "local");
  if (kit.steps.some((step) => step.send) && local?.detail) return local.detail.replace(/\.$/, "");
  const services = [...new Set(kit.steps.flatMap((step) => step.expect.map((check) => check.service ?? "")).filter(Boolean))];
  const stopped = await runner.notRunning(services);
  if (stopped.length) return `start ${stopped.join(", ")} on the Local services page, then run it from the Test kits page`;
  return undefined;
}

function save(run: RunContext, file: string, text: string, updated: boolean) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  run.log(`Test kit ${updated ? "updated" : "written"}: ${file}`);
}

function record(run: RunContext, testKit: NonNullable<RunContext["state"]["testKit"]>) {
  if (testKit.note && !testKit.report && !testKit.file) run.log(`No test kit: ${testKit.note}.`);
  run.state.testKit = testKit;
  saveState(run.config.paths.stateDir, run.state);
}
