import "../../polyfills.js";
import fs from "node:fs";
import { applicationByProject } from "../../platform/config/index.js";
import { groomComment, groomMarkdown } from "../../pipeline/grooming/groom.js";
import { groomWithRuntime } from "../../pipeline/grooming/service.js";
import { bootstrap } from "../../runtime.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";

/**
 * npm run groom -- <STORY-KEY> [--account=<id>] [--post] [--json] [--out=report.md]
 * Checks a story for readiness: missing acceptance criteria, ambiguity, edge cases, dependencies, related stories.
 * Nothing is written to the tracker unless --post is given.
 */
async function main() {
  const runtime = bootstrap();
  const args = process.argv.slice(2);
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const key = args.find((arg) => !arg.startsWith("--"));
  if (!key) throw new Error("Usage: npm run groom -- <STORY-KEY> [--account=<id>] [--post] [--json] [--out=report.md]");
  const app = applicationByProject(runtime.config.applications.filter((item) => item.enabled), key);
  if (!app) throw new Error(`No enabled application owns ${key}.`);
  const tracker = trackerForApplication(runtime.config.tracker, app, runtime.tracker);
  const story = await tracker.getStory(key);
  console.error(`Grooming ${key} for ${app.name}…`);
  const report = await groomWithRuntime(runtime, app, story, { account: value("account"), log: (line) => console.error(line) });
  const markdown = groomMarkdown(report);
  const out = value("out");
  if (out) fs.writeFileSync(out, markdown);
  console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : markdown);
  if (args.includes("--post")) {
    await tracker.addComment(key, groomComment(report, runtime.config.product.name));
    console.error(`Posted on ${key}.`);
  }
  console.error(`${report.ready ? "Ready" : "Not ready"}: ${report.score}/100.`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
