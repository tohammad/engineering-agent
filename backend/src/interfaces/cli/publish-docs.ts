import "../../polyfills.js";
import fs from "node:fs";
import { applicationByProject, resolveWorkflow } from "../../platform/config/index.js";
import { impactAnalysisFile, subtaskFile } from "../../platform/config/paths.js";
import { publishDetailedSubtasks } from "../../pipeline/core/subtask-docs.js";
import { bootstrap } from "../../runtime.js";
import { assertTrackerReady, trackerForApplication } from "../../connectors/trackers/index.js";

// Pushes an impact analysis and subtask document, written earlier with --skip-subtasks, to the tracker.
const { config, tracker, keys } = bootstrap();
const key = process.argv[2];
if (!key || !keys.keyPattern?.test(key)) {
  console.error(`Usage: npm run publish-docs -- ${keys.keyExample}`);
  process.exit(1);
}
const site = trackerForApplication(config.tracker, applicationByProject(config.applications, key), tracker);
assertTrackerReady(site);

const analysis = fs.readFileSync(impactAnalysisFile(config.paths, key), "utf8");
const subtasks = fs.readFileSync(subtaskFile(config.paths, key), "utf8");
const story = await site.getStory(key);
await publishDetailedSubtasks({
  stories: [story],
  analysis,
  subtasksMarkdown: subtasks,
  workflow: resolveWorkflow(config.workflowConfig),
  updateDescription: site.updateDescription,
  createSubtask: site.createSubtask,
  log: (message) => console.log(message),
});
