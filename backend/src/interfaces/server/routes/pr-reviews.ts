import type http from "node:http";
import { resolveAccount } from "../../../platform/config/accounts.js";
import { reviewAgent } from "../../../runtime.js";
import { parsePullRequestReference } from "../../../features/pr-report/reference.js";
import { startPrReview } from "../../../features/pr-report/review.js";
import { reportMarkdown } from "../../../features/pr-report/report.js";
import { scanInput, secretsVerdict } from "../../../platform/security/enforce.js";
import { describeFindings } from "../../../platform/security/secrets.js";
import { securityFor } from "../../../platform/security/settings.js";
import { levelLabel, levels, profilesFor, reviewRequestFrom } from "../../../features/pr-report/profile.js";
import { startSecondOpinion } from "../../../features/pr-report/review.js";
import { resolveSecondAccount } from "../../../features/pr-report/second.js";
import { defaultTexts, planComments, postComments, postedItems, selectionFrom } from "../../../features/pr-report/post.js";
import { createScmProvider } from "../../../connectors/scm/index.js";
import { dimensions } from "../../../features/pr-report/report.js";
import { askAboutReview, maxQuestionFiles } from "../../../features/pr-report/ask.js";
import { attachmentPath, mediaType } from "../../../pipeline/core/run-context.js";
import fs from "node:fs";
import path from "node:path";
import type { ServerContext } from "./context.js";
import { ownerFilter, visibleTo } from "../../../platform/auth/access.js";

/** Reviewing pull requests: start, list, second opinion, and posting chosen comments. */
export async function prReviewRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const { config, runtime, send, readBody, principalOf, reviews, postingReviews } = ctx;
  const me = principalOf(request);
  // A review belongs to whoever asked for it. Someone else's answers "no such review", so its existence is not given away.
  const own = <T extends { requestedBy?: string } | undefined>(record: T): T | undefined => (record && visibleTo(me, record.requestedBy) ? record : undefined);
  if (request.method === "POST" && url.pathname === "/api/pr-reviews") {
    const body = await readBody(request);
    const applications = config.applications.filter((app) => app.enabled);
    const input = String(body.ref ?? "").trim();
    const target = parsePullRequestReference(input, applications, String(body.applicationId ?? "").trim() || undefined);
    const account = String(body.account ?? "").trim() || undefined;
    // Built before the reply, so a missing credential is a 400 rather than a failure after the 202.
    const agent = reviewAgent(runtime, account);
    // A second opinion from a different agent, when the application's setting or this request asks for one. Built here, so a
    // missing credential is a 400 and not a failure after the 202.
    const primaryAccount = resolveAccount(config, account);
    const second = resolveSecondAccount(config.accounts, { id: primaryAccount.id, engine: primaryAccount.engine }, typeof body.secondOpinion === "string" ? body.secondOpinion : undefined, target.application?.policy?.reviews.secondOpinion ?? "off");
    const secondAgent = second.account ? reviewAgent(runtime, second.account.id) : undefined;
    // The kind of change, checked before the reply so a mistake is a 400 and not a failed review.
    const review = reviewRequestFrom(body, target.application?.policy?.reviews);
    const started = startPrReview(
      { applications, workspaceRoot: config.paths.workspaceRoot, agent, ...(secondAgent ? { secondAgent } : {}), store: reviews, log: (line) => console.log(line) },
      target,
      { input, account, post: body.post === true, review, requestedBy: principalOf(request).id }
    );
    send(response, 202, { id: started.id });
    return true;
  }
  // The kinds of change a review can be done as, for the form: the built-in ones, this application's own, and its rules.
  if (request.method === "GET" && url.pathname === "/api/pr-reviews/profiles") {
    const app = config.applications.find((item) => item.id === url.searchParams.get("app"));
    const policy = app?.policy?.reviews;
    send(response, 200, {
      default: policy?.default ?? "standard",
      profiles: profilesFor(policy),
      rules: policy?.rules ?? [],
      dimensions: dimensions.map(({ id, label, meaning }) => ({ id, label, meaning })),
      levels: levels.map((id) => ({ id, label: levelLabel[id] })),
      // Who can give a second opinion, and what this application does by default.
      secondOpinion: { default: policy?.secondOpinion ?? "off", accounts: config.accounts.map((item) => ({ id: item.id, engine: item.engine, email: item.email })), defaultAccount: config.defaultAccountId },
    });
    return true;
  }
  // A second opinion from a different agent on a review that is already done. It uses tokens, so it only happens when asked.
  if (request.method === "POST" && url.pathname === "/api/pr-reviews/second-opinion") {
    const body = await readBody(request);
    const record = own(reviews.get(String(body.id ?? "")));
    if (!record || record.status !== "done") throw Object.assign(new Error("There is no finished review with that id."), { status: 404 });
    const primary = config.accounts.find((item) => item.id === record.account) ?? { id: record.account ?? "", engine: record.engine ?? "" };
    const choice = typeof body.account === "string" && body.account.trim() ? body.account.trim() : "auto";
    const second = resolveSecondAccount(config.accounts, { id: primary.id, engine: primary.engine }, choice, "auto");
    if (!second.account) throw Object.assign(new Error(second.note ?? "There is no account to give a second opinion."), { status: 400 });
    // Built before the reply, so a missing credential is a 400.
    const secondAgent = reviewAgent(runtime, second.account.id);
    startSecondOpinion({ applications: config.applications.filter((app) => app.enabled), workspaceRoot: config.paths.workspaceRoot, secondAgent, store: reviews, log: (line) => console.log(`${line} (asked by ${principalOf(request).id})`) }, record);
    send(response, 202, { started: true, by: record.second?.by, ...(second.note ? { note: second.note } : {}) });
    return true;
  }
  // A question about a finished review, with files (screenshots, designs) the reviewer attached through /api/attachments.
  if (request.method === "POST" && url.pathname === "/api/pr-reviews/ask") {
    const body = await readBody(request);
    const record = own(reviews.get(String(body.id ?? "")));
    if (!record || record.status !== "done") throw Object.assign(new Error("There is no finished review with that id."), { status: 404 });
    const ids = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
    if (ids.length > maxQuestionFiles) throw Object.assign(new Error(`Attach at most ${maxQuestionFiles} files.`), { status: 400 });
    const files = ids.map((attachment) => {
      const file = attachmentPath(config.paths.outputs.attachments, attachment);
      if (!file) throw Object.assign(new Error("An attached file is no longer available. Attach it again."), { status: 400 });
      return { name: path.basename(file), type: mediaType(file), size: fs.statSync(file).size, path: file };
    });
    const question = String(body.question ?? "");
    // What is typed here goes to the agent, so it is checked for secrets like any other prompt.
    const security = securityFor(config.applications, record.target.application);
    if (security.secrets !== "off") {
      const findings = scanInput({ texts: [{ where: "the question", text: question }], files: files.map((file) => file.path) }, security.extraPatterns);
      const verdict = secretsVerdict(findings, security.secrets, body.acknowledgeSecrets === true);
      if (verdict.status !== "clear") {
        const what = describeFindings(findings);
        throw Object.assign(new Error(verdict.status === "blocked" ? `The question or a file looks like it contains ${what}. This application's policy does not allow sending it. Remove it first.` : `The question or a file looks like it contains ${what}. Remove it, or confirm to send it anyway.`), { status: verdict.status === "blocked" ? 422 : 409, payload: { needsConfirmation: verdict.status === "confirm", blocked: verdict.status === "blocked", findings: verdict.findings } });
      }
    }
    // Built before the reply, so a missing credential is a 400.
    const agent = reviewAgent(runtime, record.account);
    const asked = askAboutReview(
      { applications: config.applications.filter((app) => app.enabled), workspaceRoot: config.paths.workspaceRoot, agent, store: reviews, filesDir: path.join(config.paths.stateDir, "pr-review-files"), log: (line) => console.log(line) },
      record,
      { question, files, by: principalOf(request).id }
    );
    send(response, 202, { id: asked.id });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/pr-reviews") {
    send(response, 200, {
      reviews: reviews.list(50, ownerFilter(me)).map(({ report, rating, thread, ...rest }) => ({
        ...rest,
        rating: rating ? { score: rating.score, label: rating.label, verdict: rating.verdict, bar: rating.bar, meetsBar: rating.meetsBar } : undefined,
        issues: report ? { total: report.issues.length, blocker: report.issues.filter((item) => item.severity === "blocker").length, major: report.issues.filter((item) => item.severity === "major").length } : undefined,
      })),
    });
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/pr-reviews/item") {
    const record = own(reviews.get(url.searchParams.get("id") ?? ""));
    if (!record) {
      send(response, 404, { error: "No such review" });
      return true;
    }
    // defaults: the words of each finding as they would be posted, for the console to show and let a person reword.
    send(response, 200, { ...record, markdown: reportMarkdown(record), commentDefaults: defaultTexts(record), postedItems: postedItems(record) });
    return true;
  }
  // What choosing some findings would post, and nothing is posted: the console shows it before anyone confirms.
  if (request.method === "POST" && url.pathname === "/api/pr-reviews/post-preview") {
    const body = await readBody(request);
    const record = own(reviews.get(String(body.id ?? "")));
    if (!record || record.status !== "done") throw Object.assign(new Error("There is no finished review with that id."), { status: 404 });
    send(response, 200, { comments: planComments(record, selectionFrom(body)) });
    return true;
  }
  // Posts only the findings that were chosen, as comments on the pull request, and records who did it.
  if (request.method === "POST" && url.pathname === "/api/pr-reviews/post") {
    const body = await readBody(request);
    const id = String(body.id ?? "");
    const record = own(reviews.get(id));
    if (!record || record.status !== "done") throw Object.assign(new Error("There is no finished review with that id."), { status: 404 });
    if (postingReviews.has(id)) throw Object.assign(new Error("A post for this review is already going."), { status: 409 });
    const selection = selectionFrom(body);
    const planned = planComments(record, selection);
    // What is about to be written on a shared pull request is checked for secrets like anything else that leaves here.
    const security = securityFor(config.applications, record.target.application);
    if (security.secrets !== "off") {
      const findings = scanInput({ texts: planned.map((comment) => ({ where: "the comment", text: comment.markdown })) }, security.extraPatterns);
      const verdict = secretsVerdict(findings, security.secrets, body.acknowledgeSecrets === true);
      if (verdict.status !== "clear") {
        const what = describeFindings(findings);
        throw Object.assign(new Error(verdict.status === "blocked" ? `The comment looks like it contains ${what}. This application's policy does not allow posting it. Edit it out first.` : `The comment looks like it contains ${what}. Everyone who can see the pull request would see it. Edit it out, or confirm to post it anyway.`), { status: verdict.status === "blocked" ? 422 : 409, payload: { needsConfirmation: verdict.status === "confirm", blocked: verdict.status === "blocked", findings: verdict.findings } });
      }
    }
    const applications = config.applications.filter((app) => app.enabled);
    const target = parsePullRequestReference(record.target.url, applications, record.target.application);
    postingReviews.add(id);
    try {
      const post = await postComments({ scm: createScmProvider(target.settings), store: reviews, by: principalOf(request).id, log: (line) => console.log(line) }, record, selection);
      send(response, post.ok ? 200 : 502, { post, postedItems: postedItems(record), posts: record.posts });
    } finally {
      postingReviews.delete(id);
    }
    return true;
  }
  return false;
}
