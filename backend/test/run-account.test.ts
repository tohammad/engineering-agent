import assert from "node:assert/strict";
import test from "node:test";
import { accountForRun } from "../src/platform/config/run-account.js";

const config = {
  defaultAccountId: "claude",
  accounts: [{ id: "claude" }, { id: "personal" }, { id: "official" }],
  applications: [
    { id: "sample", enabled: true, projects: ["APP"], intake: { args: ["--review=standard", "--account=personal"], requireTargetBranch: false } },
    { id: "acme", enabled: true, projects: ["PROJ"], intake: { args: ["--account=claude"], requireTargetBranch: false } },
  ],
} as never;

test("a story uses its application's account when the request still has the installation default", () => {
  assert.equal(accountForRun(config, { storyKeys: ["APP-4021"], account: "claude" }), "personal");
  assert.equal(accountForRun(config, { storyKeys: ["APP-4021"] }), "personal");
  assert.equal(accountForRun(config, { storyKeys: ["PROJ-10"], account: "claude" }), "claude");
});

test("an explicit account other than the default is kept", () => {
  assert.equal(accountForRun(config, { storyKeys: ["APP-4021"], account: "official" }), "official");
  assert.equal(accountForRun(config, { storyKeys: ["APP-4021"], account: "personal" }), "personal");
});
