import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import { backendRoot } from "../src/platform/config/paths.js";

// Imports run downwards: interfaces -> features -> pipeline -> connectors -> platform (see src/README.md).
const rank: Record<string, number> = { platform: 0, connectors: 1, pipeline: 2, features: 3, interfaces: 4 };
const allowed = new Set(["platform/config/index.ts", "platform/config/application.ts", "platform/policy/index.ts", "platform/policy/tickets.ts", "platform/security/enforce.ts"]);

test("source folders only import from the layers below them", () => {
  const src = path.join(backendRoot, "src");
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
  const upward: string[] = [];
  for (const file of walk(src).filter((item) => item.endsWith(".ts"))) {
    const name = path.relative(src, file).split(path.sep).join("/");
    const mine = name.split("/")[0];
    if (!(mine in rank) || allowed.has(name)) continue;
    for (const match of fs.readFileSync(file, "utf8").matchAll(/from\s+["'](\.[^"']+)["']/g)) {
      const target = path.relative(src, path.resolve(path.dirname(file), match[1])).split(path.sep)[0];
      if (target in rank && rank[target] > rank[mine]) upward.push(`${name} imports ${match[1]}`);
    }
  }
  assert.deepEqual(upward, []);
});
