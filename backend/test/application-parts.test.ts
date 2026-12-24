import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { readApplicationYaml } from "../src/platform/config/index.js";

test("an application's testing and delivery sections can sit in their own files, and a section is never in two places", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "app-parts-"));
  fs.writeFileSync(path.join(dir, "application.yaml"), "id: demo\nname: Demo\n");
  fs.writeFileSync(path.join(dir, "testing.yaml"), "integration_testing:\n  suites: []\n");
  fs.writeFileSync(path.join(dir, "delivery.yaml"), "delivery:\n  review: off\n");
  assert.deepEqual(Object.keys(readApplicationYaml(dir)).sort(), ["delivery", "id", "integration_testing", "name"]);
  fs.writeFileSync(path.join(dir, "delivery.yaml"), "name: Other\n");
  assert.throws(() => readApplicationYaml(dir), /already sets/);
});
