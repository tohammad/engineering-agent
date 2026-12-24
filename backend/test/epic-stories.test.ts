import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parseArgs } from "../src/interfaces/cli/args.js";
import { createStoriesFromEpic, EpicRequests } from "../src/features/epics/from-epic.js";
import { Intake } from "../src/pipeline/intake/intake.js";
import { normalizeIntake } from "../src/pipeline/intake/settings.js";
import { memoryStore } from "../src/pipeline/intake/store.js";
import { defaultEpics } from "../src/platform/policy/epics.js";
import { story, testConfig } from "./helpers.js";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "epic-stories-"));
const app = testConfig().applications.find((item) => item.projects.includes("ACME"))!;
const security = { secrets: "block", extraPatterns: [] } as any;
const never = async () => {
  throw new Error("the agent must not be asked");
};

function epicTracker(fields: Record<string, unknown>) {
  return {
    getStory: async (key: string) => ({ ...story(key, { summary: "order summary", description: "" }), issueType: "Epic", ...fields }) as any,
    downloadAttachment: async () => Buffer.from(""),
    createIssue: async () => {
      throw new Error("nothing should be created");
    },
    browseUrl: (key: string) => `https://jira/${key}`,
  } as any;
}

const base = (workDir: string, tracker: any, plan: any = never) => ({ app, tracker, policy: defaultEpics, store: {} as any, security, workDir, plan, publish: true, productName: "Engineering Agent", log: () => {} });

test("an epic with nothing attached and no description gets a comment, and the agent is not asked", async () => {
  const outcome = await createStoriesFromEpic(base(tmp(), epicTracker({})), "ACME-9");
  assert.match(outcome.comment, /No stories were created/);
  assert.deepEqual(outcome.created, []);
});

test("an issue that is not an epic is refused", async () => {
  const outcome = await createStoriesFromEpic(base(tmp(), epicTracker({ issueType: "Story" })), "ACME-9");
  assert.match(outcome.comment, /is for an epic.*is a Story/);
});

test("a requirement with a secret is not sent to the agent", async () => {
  const description = `The customer sees risk. ${"More detail about the screen. ".repeat(12)} key AKIAIOSFODNN7EXAMPLE and password=hunter2hunter2`;
  const outcome = await createStoriesFromEpic(base(tmp(), epicTracker({ description })), "ACME-9");
  assert.match(outcome.comment, /No stories were created/);
  assert.match(outcome.comment, /secret|key|password|credential/i);
});

test("with publish off the stories are only planned and the comment says so", async () => {
  const description = "The customer sees an order summary of each seller. ".repeat(10);
  const plan = async () => ({ status: "ready", plan: { stories: [{ ref: "a", summary: "As a customer, I see the tab" }], notes: [] } }) as any;
  const outcome = await createStoriesFromEpic({ ...base(tmp(), epicTracker({ description }), plan), publish: false }, "ACME-9");
  assert.match(outcome.comment, /1 stories planned, not created/);
  assert.match(outcome.comment, /As a customer, I see the tab/);
});

test("epic requests remember when an epic was handled", () => {
  const requests = new EpicRequests(tmp());
  assert.equal(requests.at("ACME-9"), undefined);
  requests.mark("ACME-9", "2026-11-02T10:00:00.000Z");
  assert.equal(requests.at("ACME-9"), "2026-11-02T10:00:00.000Z");
});

const settings = normalizeIntake({ enabled: true, poll_seconds: 0, max_parallel: 1, trigger_status: "AI Implementation", stories: { enabled: true } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

function intakeFor(options: { labelled?: string[]; commented?: Array<{ text: string; created: string }>; fail?: boolean; handledAt?: string; stories?: boolean }) {
  const calls = { comments: [] as string[], removed: [] as string[], created: [] as Array<[string, string]>, marked: [] as string[] };
  const tracker: any = {
    getStory: async (key: string) => ({ ...story(key), issueType: "Epic", commentInfo: (options.commented ?? []).map((comment, index) => ({ id: String(index), ...comment })) }),
    getStatus: async () => "To Do",
    findByStatus: async () => [],
    findByLabel: async () => (options.labelled ?? []).map((key) => ({ key, status: "To Do" })),
    findByComment: async () => (options.commented?.length ? [{ key: "ACME-5", status: "To Do" }] : []),
    addComment: async (_key: string, text: string) => void calls.comments.push(text),
    removeLabel: async (key: string, label: string) => void calls.removed.push(`${key}:${label}`),
    transitionTo: async () => {},
  };
  const intake = new Intake({
    settings: options.stories === false ? { ...settings, stories: { ...settings.stories, enabled: false } } : settings,
    applications: [app],
    trackerFor: () => tracker,
    parseOptions: (args) => parseArgs(args),
    startRun: async () => {
      throw new Error("no run");
    },
    store: memoryStore(),
    log: () => {},
    productName: "Engineering Agent",
    createStories: async (_app, key, guidance) => {
      calls.created.push([key, guidance]);
      if (options.fail) throw new Error("agent down");
      return { comment: "### 2 stories created under this epic", created: [] };
    },
    epicHandledAt: () => options.handledAt,
    markEpic: (key) => void calls.marked.push(key),
  });
  return { intake, calls };
}

test("an epic with the create-stories label gets its stories, a summary comment, and the label comes off", async () => {
  const { intake, calls } = intakeFor({ labelled: ["ACME-5"] });
  await intake.poll();
  await tick();
  assert.deepEqual(calls.created, [["ACME-5", ""]]);
  assert.match(calls.comments.at(-1)!, /2 stories created/);
  assert.deepEqual(calls.removed, ["ACME-5:create-stories"]);
  assert.deepEqual(calls.marked, ["ACME-5"]);
});

test("a comment that says create stories starts it, and the words after it are the focus", async () => {
  const { intake, calls } = intakeFor({ commented: [{ text: "Create stories: web only, no mobile", created: "2026-11-02T10:00:00.000Z" }] });
  await intake.poll();
  await tick();
  assert.deepEqual(calls.created, [["ACME-5", "web only, no mobile"]]);
});

test("a comment from before the epic was last handled does not start it again", async () => {
  const { intake, calls } = intakeFor({ commented: [{ text: "create stories", created: "2026-11-02T10:00:00.000Z" }], handledAt: "2026-11-02T11:00:00.000Z" });
  await intake.poll();
  await tick();
  assert.deepEqual(calls.created, []);
});

test("the agent's own comment that starts with the phrase does not start it", async () => {
  const { intake, calls } = intakeFor({ commented: [{ text: "Engineering Agent: create stories was asked", created: "2026-11-02T10:00:00.000Z" }] });
  await intake.poll();
  await tick();
  assert.deepEqual(calls.created, []);
});

test("nothing is looked for when the feature is off", async () => {
  const { intake, calls } = intakeFor({ labelled: ["ACME-5"], stories: false });
  await intake.poll();
  await tick();
  assert.deepEqual(calls.created, []);
});

test("a failure says so on the epic and leaves the label for another try", async () => {
  const { intake, calls } = intakeFor({ labelled: ["ACME-5"], fail: true });
  await intake.poll();
  await tick();
  assert.match(calls.comments.at(-1)!, /could not create stories.*agent down/);
  assert.deepEqual(calls.removed, []);
});
