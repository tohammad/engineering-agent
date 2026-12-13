import "../../polyfills.js";
import fs from "node:fs";
import { resolveAccount } from "../../platform/config/accounts.js";
import { planComments, postComments, selectionFrom } from "../../features/pr-report/post.js";
import { startSecondOpinion } from "../../features/pr-report/review.js";
import { parseLevels, profilesFor } from "../../features/pr-report/profile.js";
import { resolveSecondAccount } from "../../features/pr-report/second.js";
import { parsePullRequestReference } from "../../features/pr-report/reference.js";
import { reportMarkdown, verdictLabel } from "../../features/pr-report/report.js";
import { startPrReview } from "../../features/pr-report/review.js";
import { fileReviewStore } from "../../features/pr-report/store.js";
import { createScmProvider } from "../../connectors/scm/index.js";
import { bootstrap, reviewAgent } from "../../runtime.js";

/**
 * npm run pr-review -- <pull request URL | repository#123> [--app=<id>] [--account=<id>] [--profile=<id>] [--set=performance:skip,tests:strict] [--context="..."] [--second=off|auto|<account>] [--post] [--json] [--out=report.md]
 * --profile says what kind of change it is (standard, one-time-script, prototype, hot-path, security-sensitive, or one the application defines).
 * --set changes how much a dimension matters here: skip, relaxed, normal, or strict. --context adds words about the change.
 * --second asks a different agent for a second opinion: off, auto (an account on a different engine, such as Cursor when Claude reviews),
 * or an account id. The application's reviews.second_opinion is used when it is not given.
 * Reads a pull request on Bitbucket, GitHub, GitLab, or CodeCommit and prints a report with a rating.
 */
async function main() {
  const runtime = bootstrap();
  const args = process.argv.slice(2);
  const value = (name: string) => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
  const input = args.find((arg) => !arg.startsWith("--"));
  if (input === "post") return postChosen(runtime, args, value);
  if (input === "second") return askSecond(runtime, args, value);
  if (!input) throw new Error("Usage: npm run pr-review -- <pull request URL | repository#123> [--app=<id>] [--account=<id>] [--profile=<id>] [--set=performance:skip,...] [--context=\"...\"] [--post] [--json] [--out=report.md]");
  const applications = runtime.config.applications.filter((app) => app.enabled);
  const target = parsePullRequestReference(input, applications, value("app"));
  const account = value("account");
  const policy = target.application?.policy?.reviews;
  const profile = value("profile")?.toLowerCase();
  if (profile && !profilesFor(policy).some((item) => item.id === profile)) throw new Error(`There is no review profile "${profile}". Use one of: ${profilesFor(policy).map((item) => item.id).join(", ")}.`);
  const review = { ...(profile ? { profile } : {}), levels: parseLevels(value("set") ?? ""), ...(value("context") ? { context: value("context") } : {}) };
  console.error(`Reviewing ${target.repository} #${target.id} with ${resolveAccount(runtime.config, account).id}…`);
  const primary = resolveAccount(runtime.config, account);
  const second = resolveSecondAccount(runtime.config.accounts, { id: primary.id, engine: primary.engine }, value("second"), target.application?.policy?.reviews.secondOpinion ?? "off");
  if (second.note) console.error(second.note);
  if (second.account) console.error(`Second opinion from ${second.account.id} (${second.account.engine}).`);
  const { done } = startPrReview(
    { applications, workspaceRoot: runtime.config.paths.workspaceRoot, agent: reviewAgent(runtime, account), ...(second.account ? { secondAgent: reviewAgent(runtime, second.account.id) } : {}), store: fileReviewStore(runtime.config.paths.stateDir), log: (line) => console.error(line) },
    target,
    { input, account, post: args.includes("--post"), review }
  );
  const record = await done;
  if (record.status === "failed") throw new Error(record.error ?? "The review failed.");
  const markdown = reportMarkdown(record);
  const out = value("out");
  if (out) fs.writeFileSync(out, markdown);
  console.log(args.includes("--json") ? JSON.stringify(record, null, 2) : markdown);
  if (record.posted) console.error(record.posted.ok ? record.posted.message : `Not posted: ${record.posted.message}`);
  const bar = record.rating?.bar === undefined ? "" : ` ${record.rating.meetsBar ? "Meets" : "Below"} the bar of ${record.rating.bar} for a ${record.profile?.label ?? "change"}.`;
  if (record.opinion) console.error(`Second opinion (${record.opinion.labels.second}): ${record.opinion.summary}${record.rating?.secondOpinion ? ` It rated it ${record.rating.secondOpinion.score}/100.` : ""}`);
  else if (record.second?.status === "failed") console.error(`The second opinion failed: ${record.second.error}`);
  console.error(`${record.rating?.score}/100 ${record.rating?.label}, ${record.rating ? verdictLabel(record.rating.verdict) : ""}.${bar} Saved as ${record.id}.`);
}

/**
 * npm run pr-review -- second <review-id> [--account=auto|<account>]
 * Asks a different agent (by default one on another engine, such as Cursor when Claude reviewed) to read a review's pull
 * request too, and shows where the two agree. It costs tokens, so it only runs when asked.
 */
async function askSecond(runtime: ReturnType<typeof bootstrap>, args: string[], value: (name: string) => string | undefined) {
  const id = args.filter((arg) => !arg.startsWith("--"))[1];
  if (!id) throw new Error("Usage: npm run pr-review -- second <review-id> [--account=auto|<account>]");
  const store = fileReviewStore(runtime.config.paths.stateDir);
  const record = store.get(id);
  if (!record || record.status !== "done") throw new Error(`There is no finished review ${id}.`);
  const primary = runtime.config.accounts.find((item) => item.id === record.account) ?? { id: record.account ?? "", engine: record.engine ?? "" };
  const second = resolveSecondAccount(runtime.config.accounts, { id: primary.id, engine: primary.engine }, value("account") || "auto", "auto");
  if (!second.account) throw new Error(second.note ?? "There is no account to give a second opinion.");
  if (second.note) console.error(second.note);
  console.error(`Asking ${second.account.id} (${second.account.engine}) for a second opinion on ${record.target.repository} #${record.target.id}…`);
  const { done } = startSecondOpinion({ applications: runtime.config.applications.filter((app) => app.enabled), workspaceRoot: runtime.config.paths.workspaceRoot, secondAgent: reviewAgent(runtime, second.account.id), store, log: (line) => console.error(line) }, record);
  const finished = await done;
  if (finished.second?.status !== "done" || !finished.opinion) throw new Error(`The second opinion failed: ${finished.second?.error ?? "unknown error"}`);
  console.log(`${finished.opinion.summary}\n${finished.rating?.secondOpinion ? `${finished.opinion.labels.second} rated it ${finished.rating.secondOpinion.score}/100 (${finished.rating.secondOpinion.label}); the headline rating is still ${finished.opinion.labels.first}'s ${finished.rating.score}/100.` : ""}`);
}

/**
 * npm run pr-review -- post <review-id> [--issues=1,3] [--questions=2] [--summary] [--note="..."] [--separate] [--yes]
 * Posts only the findings you choose from a finished review (numbers as shown in the report, starting at 1). Without --yes it
 * only prints what would be posted.
 */
async function postChosen(runtime: ReturnType<typeof bootstrap>, args: string[], value: (name: string) => string | undefined) {
  const id = args.filter((arg) => !arg.startsWith("--"))[1];
  if (!id) throw new Error('Usage: npm run pr-review -- post <review-id> [--issues=1,3] [--questions=2] [--summary] [--note="..."] [--separate] [--yes]');
  const store = fileReviewStore(runtime.config.paths.stateDir);
  const record = store.get(id);
  if (!record || record.status !== "done") throw new Error(`There is no finished review ${id}.`);
  const numbersOf = (name: string) => (value(name) ?? "").split(",").map((item) => item.trim()).filter(Boolean).map((item) => {
    const n = Number(item);
    if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} takes numbers from 1, such as ${name === "issues" ? "--issues=1,3" : "--questions=2"}.`);
    return n - 1;
  });
  const selection = selectionFrom({ issues: numbersOf("issues"), questions: numbersOf("questions"), summary: args.includes("--summary"), note: value("note") ?? "", mode: args.includes("--separate") ? "separate" : "single" });
  const planned = planComments(record, selection);
  planned.forEach((comment, index) => console.log(`--- Comment ${index + 1} of ${planned.length}${comment.anchor ? ` (on ${comment.anchor.path}:${comment.anchor.line})` : ""}\n${comment.markdown}\n`));
  if (!args.includes("--yes")) {
    console.error(`Nothing was posted. To post ${planned.length === 1 ? "this comment" : `these ${planned.length} comments`} on ${record.target.url}, run it again with --yes.`);
    return;
  }
  const applications = runtime.config.applications.filter((app) => app.enabled);
  const target = parsePullRequestReference(record.target.url, applications, record.target.application);
  const post = await postComments({ scm: createScmProvider(target.settings), store, by: "cli" }, record, selection);
  console.error(post.message);
  if (!post.ok || post.failed) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
