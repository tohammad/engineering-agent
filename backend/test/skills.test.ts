import assert from "node:assert/strict";
import test from "node:test";
import { claudeOptions, skillsEnabled } from "../src/connectors/engines/claude.js";

const credential = { apiKey: "k" } as never;
const session = { id: "s", resume: false };

test("claude options carry the application's skill plugins", () => {
  const options = claudeOptions("development", credential, "/w", session, [], undefined, ["/skills"], {});
  assert.equal(options.skills, "all");
  assert.deepEqual(options.plugins, [{ type: "local", path: "/skills" }]);
});

test("CLAUDE_SKILLS=off removes skills and plugins", () => {
  assert.equal(skillsEnabled({ CLAUDE_SKILLS: "off" }), false);
  const options = claudeOptions("development", credential, "/w", session, [], undefined, ["/skills"], { CLAUDE_SKILLS: "off" });
  assert.equal(options.skills, undefined);
  assert.equal(options.plugins, undefined);
});
