import "../../polyfills.js";
import fs from "node:fs";
import { applicationByProject } from "../../platform/config/index.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";
import { prepareComment } from "../../features/comments/index.js";
import { securityFor } from "../../platform/security/settings.js";
import { bootstrap } from "../../runtime.js";

const usage = "Usage: npm run comment -- <KEY> --file=comment.md [--edit=<comment-id>] [--post]";

/**
 * npm run comment -- <KEY> --file=comment.md [--edit=<comment-id>] [--post]
 * Posts a markdown file as a comment on an issue, from the tracker account whose token is in .env.
 * Without --post it only shows the account and the comment.
 */
async function main() {
  const args = process.argv.slice(2);
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const key = args.find((arg) => !arg.startsWith("--"));
  const file = value("file");
  const commentId = value("edit");
  if (!key || !/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(key) || !file) throw new Error(usage);
  if (commentId !== undefined && !/^\d+$/.test(commentId)) throw new Error("--edit needs the number of the comment.");
  const runtime = bootstrap();
  const app = applicationByProject(runtime.config.applications.filter((item) => item.enabled), key);
  if (!app) throw new Error(`No enabled application owns ${key}.`);
  const body = prepareComment(fs.readFileSync(file, "utf8"), securityFor(runtime.config.applications, app.id).extraPatterns);
  const tracker = trackerForApplication(runtime.config.tracker, app, runtime.tracker);
  if (!tracker.upsertRichComment || !tracker.currentUser) throw new Error(`${tracker.label} cannot post a comment from here.`);
  const [user, story] = await Promise.all([tracker.currentUser(), tracker.getStory(key)]);
  console.log(`Issue: ${key} ${story.summary}\nPosting as: ${user.name} (${user.id})`);
  if (!args.includes("--post")) {
    console.log(`\n${body}\n\nNothing was posted. Add --post to post it.`);
    return;
  }
  const id = await tracker.upsertRichComment(key, body, commentId);
  console.log(`${commentId ? "Updated" : "Posted"}: ${tracker.browseUrl(key)}?focusedCommentId=${id}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
