import assert from "node:assert/strict";
import test from "node:test";
import { adhocMessage } from "../src/features/adhoc/notice.js";

const record: any = { repository: "web", branch: "sandbox", request: "Add the Order Summary tab back\nmore", issueKey: "ACME-9", commit: "abcdef0123456789", diffStat: " tab.txt | 1 +\n 1 file changed, 1 insertion(+)", deployment: { environment: "sandbox", state: "done", lines: ["job #12: SUCCESS"] } };

test("each moment maps to an event people already choose, addressed to the owner", () => {
  assert.equal(adhocMessage("ready", record, "h@x.com").event, "needs_approval");
  assert.equal(adhocMessage("deployed", record).event, "completed");
  assert.equal(adhocMessage("pushed", record).event, "completed");
  assert.equal(adhocMessage("deploy_failed", record).event, "failed");
  assert.equal(adhocMessage("failed", record).event, "failed");
  const ready = adhocMessage("ready", record, "h@x.com");
  assert.equal(ready.owner, "h@x.com");
  assert.equal(ready.link, "#adhoc");
  assert.match(ready.text, /Add the Order Summary tab back/);
  assert.doesNotMatch(ready.text, /more/);
  assert.ok(ready.facts?.some((fact) => fact.value === "ACME-9"));
  assert.equal(adhocMessage("pushed", record).owner, undefined);
});
