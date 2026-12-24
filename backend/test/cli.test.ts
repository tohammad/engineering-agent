import assert from "node:assert/strict";
import test from "node:test";
import { parseArgs, parseMobileText } from "../src/interfaces/cli/args.js";
import { pullRequestBranch } from "../src/pipeline/core/branch.js";
import { issueKeyRegExp } from "../src/platform/config/index.js";
import { usesLocalWorkspace } from "../src/connectors/engines/cursor-cloud.js";
import { agentCommand, optionsFromRequest, stepChangeFrom } from "../src/interfaces/server/console-api.js";

const keys = { keys: { keyPattern: issueKeyRegExp(), keyExample: "ACME-123" } };

test("cli and mobile text accept the operator commands", () => {
  const full = parseArgs(["ACME-41763"]);
  assert.equal(full.only, "full");
  assert.equal(full.approve, false);
  assert.equal(full.updateStatus, false);

  assert.deepEqual(parseArgs(["--skip=impact-analysis-subtask", "ACME-41763"]).skip, ["impact-analysis-subtask"]);

  const mobile = parseMobileText("Implement ACME-41763 --only=code-only --approve");
  assert.equal(mobile.storyKey, "ACME-41763");
  assert.equal(mobile.only, "code-only");
  assert.equal(mobile.approve, true);
  assert.equal(mobile.approveAll, false);

  assert.equal(parseArgs(["ACME-41763", "--account=personal"]).account, "personal");
  assert.equal(parseArgs(["ACME-41763", "--update-status"]).updateStatus, true);
  assert.equal(parseArgs(["ACME-41763"]).skipSubtasks, false);
  assert.equal(parseArgs(["ACME-41763", "--skip-subtasks"]).skipSubtasks, true);
  assert.equal(parseArgs(["ACME-41763", "--skip-jira-tasks"]).skipSubtasks, true);
  assert.equal(parseArgs(["ACME-41763"]).runtime, "auto");
  assert.equal(parseArgs(["ACME-41763", "--local"]).runtime, "local");
  assert.equal(parseArgs(["ACME-41763", "--cloud"]).runtime, "cloud");
  assert.throws(() => parseArgs(["ACME-41763", "--local", "--cloud"]), /not both/);
  assert.equal(usesLocalWorkspace("local", "auto"), true);
  assert.equal(usesLocalWorkspace("local", "cloud"), false);
  assert.equal(usesLocalWorkspace("cloud", "auto"), false);
  assert.equal(usesLocalWorkspace("cloud", "local"), true);
  assert.equal(parseArgs(["ACME-41763"]).base, undefined);
  assert.equal(parseArgs(["ACME-41763", "--base=feature/customer-collaboration"]).base, "feature/customer-collaboration");
  assert.throws(() => parseArgs(["--approve"], { keyExample: "SHOP-123" }), /npm run agent -- SHOP-123 \[SHOP-124\]/);
});

test("a story can be written without an issue key and implemented from the file", () => {
  const draft = parseArgs(["--write-story", "--app=acme", "--requirement=Customers can export invoices"]);
  assert.equal(draft.writeStory, true);
  assert.equal(draft.publish, false);
  assert.equal(draft.implement, false);
  assert.equal(draft.only, "story");
  assert.equal(draft.applicationId, "acme");
  assert.equal(draft.storyKey, "draft-customers-can-export-invoices");
  assert.equal(draft.storyKeys[0], draft.storyKey);

  const both = parseArgs(["--write-story", "--app=acme", "--requirement=Customers can export invoices", "--publish", "--implement"]);
  assert.equal(both.publish, true);
  assert.equal(both.implement, true);
  assert.equal(both.only, "full");

  const coded = parseArgs(["--write-story", "--app=acme", "--requirement=Customers can export invoices", "--only=code-only"]);
  assert.equal(coded.implement, true);
  assert.equal(coded.only, "code-only");

  assert.equal(parseArgs(["--from-story=draft-export-invoices"]).only, "full");
  assert.equal(parseArgs(["--from-story=draft-export-invoices", "--only=story", "--publish"]).implement, false);
  assert.throws(() => parseArgs(["--write-story", "--requirement=Export"]), /--app=/);
  assert.throws(() => parseArgs(["--publish", "ACME-1"]), /--publish needs/);
  assert.throws(() => parseArgs(["ACME-1", "--write-story", "--app=acme", "--requirement=Export invoices"]), /does not take an issue key/);
});

test("a configured key pattern decides what counts as an issue key", () => {
  const options = { keyPattern: issueKeyRegExp("\\d{4}-\\d+"), keyExample: "2024-17" };
  assert.deepEqual(parseArgs(["2024-17", "ACME-1", "--context=2023-9"], options).storyKeys, ["2024-17"]);
  assert.deepEqual(parseArgs(["2024-17", "--context=2023-9"], options).contextKeys, ["2023-9"]);
  assert.throws(() => parseArgs(["2024-17", "--context=ACME-1"], options), /Invalid context story "ACME-1". Use issue keys such as 2024-17/);
  assert.throws(() => parseMobileText("Implement ACME-1", options), /for example: Implement 2024-17/);
});

test("multiple stories can share one pull request or keep separate branches", () => {
  const separate = parseArgs(["ACME-41770", "ACME-41771", "--context=ACME-41192,ACME-40918", "--context=ACME-41770"]);
  assert.deepEqual(separate.storyKeys, ["ACME-41770", "ACME-41771"]);
  assert.deepEqual(separate.contextKeys, ["ACME-41192", "ACME-40918"]);
  assert.equal(separate.prMode, "separate");
  assert.equal(separate.order, "sequence");
  assert.equal(pullRequestBranch(separate.storyKeys, "separate"), "ACME-41770");

  const spaced = parseArgs(["ACME-41773", "--context=ACME-41192,ACME-41252,", "ACME-41031"]);
  assert.deepEqual(spaced.storyKeys, ["ACME-41773"]);
  assert.deepEqual(spaced.contextKeys, ["ACME-41192", "ACME-41252", "ACME-41031"]);

  const one = parseArgs(["ACME-41770", "ACME-41771", "--pr=combined", "--branch=customer-decline"]);
  assert.equal(one.prMode, "one");
  assert.throws(() => parseArgs(["ACME-41770", "ACME-41771", "--pr=one", "--parallel"]), /one pull request/);
  const parallel = parseArgs(["ACME-41770", "ACME-41771", "--parallel"]);
  assert.equal(parallel.order, "parallel");
  assert.equal(parallel.prMode, "separate");
  assert.equal(agentCommand(parallel), "npm run agent -- ACME-41770 ACME-41771 --parallel");
  const tools = parseArgs(["ACME-1", "--tracker=off", "--scm=github", "--database=postgres"]);
  assert.equal(tools.tracker, "off");
  assert.equal(tools.scm, "github");
  assert.equal(tools.database, "postgres");
  assert.equal(agentCommand(tools), "npm run agent -- ACME-1 --tracker=off --scm=github --database=postgres");
  assert.equal(optionsFromRequest({ stories: "ACME-1", tracker: "jira", scm: "bitbucket", database: "off" }, keys).tracker, "jira");
  assert.throws(() => parseArgs(["ACME-1", "--tracker=Jira Site"]), /Invalid --tracker/);
  assert.equal(pullRequestBranch(one.storyKeys, one.prMode, one.branch), "customer-decline");
  assert.equal(pullRequestBranch(one.storyKeys, "one"), "ACME-41770_ACME-41771");

  assert.throws(() => parseArgs(["ACME-41770", "ACME-41771", "--branch=shared"]), /--branch is for --pr=one/);
  assert.throws(() => parseArgs(["ACME-41770", "--pr=together"]), /Unknown --pr=together/);

  const mobile = parseMobileText("Implement ACME-41770 ACME-41771 --context=ACME-41192 --pr=one");
  assert.deepEqual(mobile.storyKeys, ["ACME-41770", "ACME-41771"]);
  assert.deepEqual(mobile.contextKeys, ["ACME-41192"]);
  assert.equal(mobile.prMode, "one");
});

test("the application's branch convention names the branch", () => {
  assert.equal(pullRequestBranch(["SHOP-12"], "separate", undefined, "feature/{key}"), "feature/SHOP-12");
  assert.equal(pullRequestBranch(["SHOP-12", "SHOP-13"], "one", undefined, "feature/{key}"), "feature/SHOP-12_SHOP-13");
  assert.equal(pullRequestBranch(["SHOP-12"], "separate", "hotfix", "feature/{key}"), "hotfix");
});

test("console requests become the equivalent npm command", () => {
  const options = optionsFromRequest(
    { stories: "ACME-41774", context: "ACME-41192, ACME-41252", pr: "separate", runtime: "local", only: "analysis" },
    keys
  );
  assert.equal(agentCommand(options), "npm run agent -- ACME-41774 --context=ACME-41192,ACME-41252 --only=analysis --local");

  const cloud = optionsFromRequest({ stories: "ACME-41763", base: "feature/customer-collaboration", runtime: "cloud" }, keys);
  assert.equal(agentCommand(cloud), "npm run agent -- ACME-41763 --base=feature/customer-collaboration --cloud");

  // skipJiraTasks is what earlier console builds send.
  assert.equal(optionsFromRequest({ stories: "ACME-1", skipJiraTasks: true }, keys).skipSubtasks, true);
  assert.equal(agentCommand(optionsFromRequest({ stories: "ACME-1", skipSubtasks: true }, keys)), "npm run agent -- ACME-1 --skip-subtasks");
  assert.equal(agentCommand(optionsFromRequest({ stories: "ACME-1", fresh: true }, keys)), "npm run agent -- ACME-1 --fresh");

  const story = optionsFromRequest(
    { intent: "write", applicationId: "acme", requirement: "Customers can export invoices", publish: true },
    keys
  );
  assert.equal(story.writeStory, true);
  assert.equal(story.publish, true);
  assert.equal(story.only, "story");
  assert.match(agentCommand(story), /--write-story --app=acme --requirement='Customers can export invoices' --publish/);

  // Steps ticked and unticked in the form. A name the server does not know is dropped.
  const steps = optionsFromRequest({ stories: "ACME-1", with: ["developer-testing"], skip: ["impact-analysis", "development-subtask", "rm -rf"] }, keys);
  assert.equal(agentCommand(steps), "npm run agent -- ACME-1 --with=developer-testing --skip=impact-analysis,development-subtask");

  const local = optionsFromRequest({ fromStory: "draft-export-invoices", only: "code-only" }, keys);
  assert.equal(local.fromStory, "draft-export-invoices");
  assert.equal(local.storyKeys.length, 0);
  assert.equal(agentCommand(local), "npm run agent -- --from-story=draft-export-invoices --only=code-only");
});

test("a step change for a saved run names only known steps", () => {
  assert.equal(stepChangeFrom(undefined), undefined);
  assert.deepEqual(stepChangeFrom({ with: ["integration-testing"], skip: [] }), { with: ["integration-testing"], skip: [] });
  assert.throws(() => stepChangeFrom({ skip: ["merge"] }), /Unknown step merge/);
});
