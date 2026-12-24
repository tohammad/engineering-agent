import fs from "node:fs";
import path from "node:path";

import { aboutMarkdown, buildAbout } from "../../features/about/index.js";
import { loadConfig } from "../../platform/config/index.js";

/** Writes docs/agents.md from the catalogue (backend/src/features/about/catalog.ts) and the package.json files. */
const backend = loadConfig().paths.backendRoot;
const file = path.join(backend, "docs", "agents.md");
fs.writeFileSync(file, `${aboutMarkdown(buildAbout({ backend, ui: path.resolve(backend, "..", "ui") }))}\n`);
console.log(`Wrote ${file}`);
