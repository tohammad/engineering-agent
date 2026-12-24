import "../../polyfills.js";
import fs from "node:fs";
import path from "node:path";
import { applicationById } from "../../platform/config/index.js";
import { publishDraft } from "../../features/epics/publish.js";
import { startPlan } from "../../features/epics/service.js";
import { openDraftStore } from "../../features/epics/store.js";
import { defaultEpics } from "../../platform/policy/epics.js";
import { bootstrap } from "../../runtime.js";
import { scanInput, secretsVerdict } from "../../platform/security/enforce.js";
import { describeFindings } from "../../platform/security/secrets.js";
import { securityFor } from "../../platform/security/settings.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";
import { orderChain } from "../../features/epic-runs/model.js";
import { pullRequestBranch } from "../../pipeline/core/branch.js";

const usage = `Usage:
  npm run epic -- plan <file> --app=<id> [--epic=<KEY> | --new-epic="name"] [--guidance="..."] [--publish] [--account=<id>]
  npm run epic -- publish <draft-id> [--epic=<KEY> | --new-epic="name"] [--only=S1,S2]
  npm run epic -- list [--app=<id>]            epics you can put stories in, and your drafts
  npm run epic -- show <EPIC-KEY> [--app=<id>]  everything under an epic: stories, bugs, tests, sub-tasks
  npm run epic -- chain <EPIC-KEY> [--base=master] [--exclude=KEY,KEY]  the order an epic run would build the stories in
  npm run epic -- create "name" --app=<id> [--description="..."]`;

async function main() {
  const runtime = bootstrap();
  const { config } = runtime;
  const store = await openDraftStore(config.history, config.paths.stateDir);
  try {
    await run(runtime, store);
  } finally {
    await store.close();
  }
}

async function run(runtime: ReturnType<typeof bootstrap>, store: Awaited<ReturnType<typeof openDraftStore>>) {
  const { config } = runtime;
  const args = process.argv.slice(2);
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const positional = args.filter((arg) => !arg.startsWith("--"));
  const [command, target] = positional;
  const enabled = config.applications.filter((item) => item.enabled);
  const app = () => applicationById(config.applications, value("app") ?? (enabled.length === 1 ? enabled[0].id : ""));

  if (command === "plan") {
    if (!target) throw new Error(usage);
    const file = path.resolve(target);
    if (!fs.existsSync(file)) throw new Error(`${file} does not exist.`);
    const application = app();
    const security = securityFor(config.applications, application.id);
    if (security.secrets !== "off") {
      const verdict = secretsVerdict(scanInput({ files: [file], texts: [{ where: "the guidance", text: value("guidance") ?? "" }] }, security.extraPatterns), security.secrets, args.includes("--acknowledge-secrets"));
      if (verdict.status !== "clear") throw new Error(`This looks like it contains ${describeFindings(verdict.findings)}. ${verdict.status === "blocked" ? "This application's policy does not allow sending it to the agent." : "It would be sent to the model provider. Remove it, or add --acknowledge-secrets to send it anyway."}`);
    }
    const { draft, done } = await startPlan(runtime, store, { application, file, name: path.basename(file), guidance: value("guidance"), epicKey: value("epic"), account: value("account"), log: (line) => console.error(line) });
    console.error(`Draft ${draft.id} (stored in ${store.driver}). The agent is reading the document…`);
    const finished = await done;
    if (finished.status !== "ready" || !finished.plan) throw new Error(finished.error ?? "No plan was made.");
    const plan = finished.plan;
    console.log(`\nEpic: ${plan.epic.summary}\n`);
    for (const story of plan.stories) {
      console.log(`${story.ref}  ${story.summary}  [${story.section}]${story.readiness ? `  readiness ${story.readiness.score}/100` : ""}${story.dependsOn.length ? `  after ${story.dependsOn.join(", ")}` : ""}`);
      for (const flag of story.flags) console.log(`      ${flag.kind === "cannot_show" ? "CANNOT SHOW" : flag.kind === "assumption" ? "ASSUMED" : "QUESTION"}: ${flag.text}`);
    }
    for (const note of plan.notes) console.log(`\nNote: ${note}`);
    if (!args.includes("--publish")) {
      console.log(`\nNothing was created in the tracker. To create these, run:\n  npm run epic -- publish ${finished.id} ${finished.epicKey ? `--epic=${finished.epicKey}` : '--new-epic="<epic name>"'}`);
      return;
    }
    await publishFrom(finished.id);
    return;
  }

  async function publishFrom(id: string) {
    const owner = `cli-${process.pid}`;
    if (!(await store.get(id))) throw new Error(`There is no draft ${id}. Run: npm run epic -- list`);
    if (!(await store.claim(id, owner))) throw new Error("Someone is already publishing this draft.");
    try {
      await publishClaimed(id);
    } finally {
      await store.release(id, owner);
    }
  }

  async function publishClaimed(id: string) {
    const draft = (await store.get(id))!;
    const application = applicationById(config.applications, draft.applicationId);
    const only = value("only")?.split(",").map((item) => item.trim()).filter(Boolean);
    const newEpic = value("new-epic");
    const result = await publishDraft(
      { tracker: trackerForApplication(config.tracker, application, runtime.tracker), policy: application.policy?.epics ?? defaultEpics, store, log: (line) => console.error(line) },
      draft,
      { epicKey: value("epic") ?? draft.epicKey, ...(newEpic || !(value("epic") ?? draft.epicKey) ? { newEpic: { summary: newEpic ?? draft.plan?.epic.summary ?? "", description: draft.plan?.epic.description } } : {}), refs: only }
    );
    const tracker = trackerForApplication(config.tracker, application, runtime.tracker);
    console.log(`Epic ${result.epic.key}${result.epic.created ? " (created)" : ""}: ${tracker.browseUrl(result.epic.key)}`);
    for (const item of result.created) console.log(`  created ${item.key}  ${item.summary}`);
    for (const item of result.kept) console.log(`  already ${item.key} (${item.ref})`);
    for (const item of result.failed) console.log(`  FAILED ${item.ref}  ${item.summary}: ${item.error}`);
    for (const item of result.linkProblems) console.log(`  link not made: ${item}`);
    if (result.failed.length) process.exitCode = 1;
  }

  if (command === "publish") {
    if (!target) throw new Error(usage);
    await publishFrom(target);
    return;
  }
  if (command === "list") {
    const application = app();
    const tracker = trackerForApplication(config.tracker, application, runtime.tracker);
    const epics = tracker.findEpics ? await tracker.findEpics(application.projects[0], "", 40) : [];
    console.log(epics.length ? `Open epics in ${application.projects[0]}:` : `No open epics in ${application.projects[0]}.`);
    for (const epic of epics) console.log(`  ${epic.key}  ${epic.summary}  [${epic.status}]`);
    const drafts = (await store.list(100)).filter((draft) => draft.applicationId === application.id);
    console.log(drafts.length ? "\nDrafts:" : "\nNo drafts.");
    for (const draft of drafts.slice(0, 15)) console.log(`  ${draft.id}  ${draft.status}  ${draft.source.name}  ${draft.plan?.stories.length ?? 0} stories, ${Object.keys(draft.created).length} created${draft.epic ? `  in ${draft.epic.key}` : ""}`);
    return;
  }
  if (command === "show") {
    if (!target) throw new Error(usage);
    const application = app();
    const tracker = trackerForApplication(config.tracker, application, runtime.tracker);
    if (!tracker.listChildren) throw new Error(`${tracker.label} cannot list what is under an epic.`);
    const children = await tracker.listChildren(target);
    console.log(`${target}: ${tracker.browseUrl(target)} (${children.length} issue${children.length === 1 ? "" : "s"})`);
    for (const child of children) console.log(`${child.parentKey === target ? "  " : "      "}${child.key}  ${child.type}  [${child.status}]  ${child.summary}`);
    return;
  }
  if (command === "chain") {
    if (!target) throw new Error(usage);
    const application = app();
    const tracker = trackerForApplication(config.tracker, application, runtime.tracker);
    if (!tracker.listRoadmap) throw new Error(`${tracker.label} cannot list an epic's stories with their links.`);
    const base = value("base") ?? "master";
    const { keys, leftOut } = orderChain(await tracker.listRoadmap(target), target, (value("exclude") ?? "").split(","));
    console.log(`${target}: an epic run would build these one after another (nothing is changed):`);
    keys.forEach((key, index) => console.log(`  ${index + 1}. ${key}  starts from ${index === 0 ? base : pullRequestBranch([keys[index - 1]], "separate", undefined, application.conventions.branch)}, pull request into ${base}`));
    for (const item of leftOut) console.log(`  left out: ${item.key} (${item.reason})`);
    return;
  }
  if (command === "create") {
    if (!target) throw new Error(usage);
    const application = app();
    const tracker = trackerForApplication(config.tracker, application, runtime.tracker);
    const policy = application.policy?.epics ?? defaultEpics;
    const made = await tracker.createIssue(application.projects[0], target, value("description") ?? target, ["Epic"], { markdown: true, epic: true, labels: policy.labels });
    console.log(`Created epic ${made.key}: ${tracker.browseUrl(made.key)}`);
    return;
  }
  throw new Error(usage);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
