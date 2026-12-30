import "../../polyfills.js";
import type { RunSummary } from "../chat/bot.js";
import { meRoutes } from "./routes/me.js";
import { qaRoutes } from "./routes/qa.js";
import { workspaceRoutes } from "./routes/workspaces.js";
import { serviceRoutes } from "./routes/services.js";
import { refineRoutes } from "./routes/refine.js";
import { RefineJobs } from "../../pipeline/grooming/refine-jobs.js";
import { QaRuns } from "../../pipeline/testing/qa-run.js";
import { announceTestRun } from "../../pipeline/testing/announce.js";
import { UserAlerts } from "../../platform/usersettings/delivery.js";
import { settingsKey as settingsKeyFromEnv } from "../../platform/usersettings/crypto.js";
import { openUserSettingsStore } from "../../platform/usersettings/store.js";
import { openUserCredentialStore } from "../../platform/usercredentials/store.js";
import { currentActor, isIsolated, runAs, setDefaultActor, type Actor } from "../../platform/usercredentials/actor.js";
import { scopedApplicationId, scopedApplications, withApplicationScope } from "../../platform/auth/application-scope.js";
import { isolatedEnv } from "../../platform/usercredentials/personal.js";
import { ActorResolver } from "../../platform/usercredentials/resolve.js";
import { startWhatsapp } from "./whatsapp-api.js";
import { startTeamsBot } from "./teams-api.js";
import type { ChatHooks } from "./chat-actions.js";
import { notifier } from "../../platform/notify/notifier.js";
import { agentQueue } from "../../platform/work/queue.js";
import { privacy } from "../../platform/privacy/index.js";
import { protectionComment, protectionSignature } from "../../features/privacy/report.js";
import { postComment } from "../../pipeline/grooming/refine.js";
import { privacyRoutes } from "./routes/privacy.js";
import { workRoutes } from "./routes/work.js";
import { quotaMessage } from "../../platform/notify/cards.js";
import { newQuotaAlerts } from "../../platform/notify/quota.js";
import { usageRoutes } from "./routes/usage.js";
import { scenarioRoutes } from "./routes/scenarios.js";
import { prReviewRoutes } from "./routes/pr-reviews.js";
import { runChatRoutes } from "./routes/run-chat.js";
import { commandRoutes } from "./routes/commands.js";
import { timesheetRoutes } from "./routes/timesheet.js";
import { assertVisible, isAdminOnlyRoute, ownerFilter, requireAdmin, visibleTo } from "../../platform/auth/access.js";
import { traceRoutes } from "./routes/traces.js";
import { kafkaRoutes } from "./routes/kafka.js";
import { receiptRoutes } from "./routes/receipts.js";
import { sequenceRoutes } from "./routes/sequences.js";
import { Sequences } from "../../features/sequences/index.js";
import { logBugRoutes } from "./routes/log-bugs.js";
import { testKitRoutes } from "./routes/test-kits.js";
import { probeRunner } from "../../platform/traces/index.js";
import { fileRunChatStore } from "../../features/run-chat/store.js";
import { insightRoutes } from "./routes/insights.js";
import { branchRoutes } from "./routes/branches.js";
import { adhocRoutes } from "./routes/adhoc.js";
import { dataGuideRoutes } from "./routes/data-guide.js";
import { uiAuditRoutes } from "./routes/ui-audit.js";
import { designRoutes } from "./routes/design.js";
import { roadmapRoutes } from "./routes/roadmap.js";
import { epicRunRoutes } from "./routes/epic-runs.js";
import { aboutRoutes } from "./routes/about.js";
import { policyRoutes } from "./routes/policies.js";
import { labelRoutes } from "./routes/labels.js";
import { stageModelRoutes } from "./routes/stage-models.js";
import { Roadmaps } from "../../features/roadmap/index.js";
import { EpicRuns } from "../../features/epic-runs/index.js";
import { UiAuditRuns } from "../../features/ui-audit/index.js";
import { UiVerifyRuns } from "../../features/ui-verify/index.js";
import { uiVerifyRoutes } from "./routes/ui-verify.js";
import { UiAuditJira } from "../../features/ui-audit/jira.js";
import { uiAuditMessage } from "../../features/ui-audit/notice.js";
import { DesignLinks, designFile, designRoot, viewerPage, withStorageShim } from "../../features/design-system/index.js";
import { scmFor } from "../../connectors/scm/index.js";
import { DataGuide } from "../../features/data-guide/index.js";
import { DataGuideJira } from "../../features/data-guide/jira.js";
import { MongoQueryRunner } from "../../features/data-guide/query.js";
import { AdhocRuns } from "../../features/adhoc/index.js";
import { AdhocJira } from "../../features/adhoc/jira.js";
import { adhocMessage } from "../../features/adhoc/notice.js";
import { deploy as deployBranch, resolveEnvironment } from "../../pipeline/delivery/deploy.js";
import { createJenkins } from "../../connectors/jenkins/client.js";
import type { ServerContext } from "./routes/context.js";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { formatAccount, resolveAccount } from "../../platform/config/accounts.js";
import { accountForRun } from "../../platform/config/run-account.js";
import { parseMobileText, parsePrMode } from "../cli/args.js";
import { runOrchestrator, parallelBlockReason, canRunSeparately } from "../../pipeline/core/orchestrator.js";
import { readRunEvents } from "../../platform/run/events.js";
import { activeElsewhere } from "../../platform/run/activity.js";
import { mergeNotes, parseNotesMode } from "../../platform/run/notes.js";
import { RunStop, withRunOutput } from "../../platform/run/output.js";
import { deleteAttachment, maxAttachmentBytes, maxNotesLength, saveAttachment, searchRepositoryFiles } from "../../pipeline/core/run-context.js";
import { bootstrap, openDrafts, openUsage, openHistoryStore, openScenarios, orchestratorDeps, reviewAgent } from "../../runtime.js";
import { parsePullRequestReference } from "../../features/pr-report/reference.js";
import { startPrReview } from "../../features/pr-report/review.js";
import { reportMarkdown } from "../../features/pr-report/report.js";
import { fileReviewStore } from "../../features/pr-report/store.js";
import { assertTrackerReady } from "../../connectors/trackers/index.js";
import { Application, CliOptions, Phase } from "../../types.js";
import { bindStoryKey, listWrittenStories } from "../../pipeline/core/story-doc.js";
import { cancelRequested, clearCancel, clearPause, requestCancel, requestPause } from "../../pipeline/core/control.js";
import { loadState, saveState, statePath } from "../../pipeline/core/state.js";
import { agentCommand, consoleCatalog, listRunStates, optionsForResume, optionsFromRequest, stepChangeFrom } from "./console-api.js";
import { investigateLogs } from "../../connectors/logs/index.js";
import { scanInput, secretsVerdict } from "../../platform/security/enforce.js";
import { describeFindings } from "../../platform/security/secrets.js";
import { securityFor } from "../../platform/security/settings.js";
import { epicRoutes } from "./routes/epics.js";
import { createStoriesFromEpic, EpicRequests } from "../../features/epics/from-epic.js";
import { startPlan } from "../../features/epics/service.js";
import { defaultEpics } from "../../platform/policy/epics.js";
import { referenceRoutes } from "./routes/references.js";
import { cachedReport, startCheck, usageSummary } from "../../platform/usage/service.js";
import { levelLabel, levels, profilesFor, reviewRequestFrom } from "../../features/pr-report/profile.js";
import { startSecondOpinion } from "../../features/pr-report/review.js";
import { resolveSecondAccount } from "../../features/pr-report/second.js";
import { defaultTexts, planComments, postComments, postedItems, selectionFrom } from "../../features/pr-report/post.js";
import { createScmProvider } from "../../connectors/scm/index.js";
import { dimensions } from "../../features/pr-report/report.js";
import { createAuth, type Principal } from "../../platform/auth/index.js";
import { buildReference } from "./reference.js";
import { applicationById } from "../../platform/config/index.js";
import { assertEnvironment, assertLookback } from "../../connectors/logs/cloudwatch.js";
import { logViews, LogView } from "../../connectors/logs/signals.js";
import { Intake } from "../../pipeline/intake/intake.js";
import type { RunOutcome } from "../../pipeline/intake/outcome.js";
import { outcomeOfError, outcomeOfRun } from "../../pipeline/intake/outcome.js";
import { fileStore } from "../../pipeline/intake/store.js";
import { keysFromWebhook, personFromWebhook, webhookAuthorized } from "../../pipeline/intake/webhook.js";
import { parseArgs } from "../cli/args.js";
import { applicationByProject, issueKeyRegExp, resolveWorkflow } from "../../platform/config/index.js";
import { trackerForApplication } from "../../connectors/trackers/index.js";
import { formatFieldValues, groomWithRuntime, refineWithRuntime, storyTemplate } from "../../pipeline/grooming/service.js";
import { formatScore } from "../../pipeline/grooming/refine.js";
import { RefineHistory, standingOf } from "../../pipeline/grooming/refine-history.js";
import { DecisionMemory } from "../../pipeline/grooming/decision-memory.js";
import { planFieldNames } from "../../pipeline/grooming/field-plan.js";
import { attachScreens, captureScreens, ScreenLog } from "../../pipeline/grooming/screens.js";
import { readinessPolicy } from "../../pipeline/grooming/service.js";
import { latestTestRuns, listTestRuns, loadTestRun } from "../../pipeline/testing/store.js";
import { addSchedule, cancelSchedule, loadSchedules, parseRunAt, publicSchedule, Scheduler, scheduleKinds, sortSchedules, type ScheduleKind } from "../../platform/scheduler/schedules.js";
import { groomMarkdown, storyGuide } from "../../pipeline/grooming/groom.js";
import type { IssueKind } from "../../pipeline/grooming/kinds.js";

const runtime = bootstrap();
const { config } = runtime;
// Everything sent to an agent is masked first, and what was masked is counted. Configured before anything can start.
privacy.configure({ stateDir: config.paths.stateDir, settings: config.privacy.settings, binaryAttachments: config.privacy.binaryAttachments });
// A failure in work nobody is waiting on (a timer, a background pass) is logged. It must never take the console down for everyone.
process.on("unhandledRejection", (reason) => console.error(`Unhandled failure (the console keeps running): ${reason instanceof Error ? reason.stack ?? reason.message : String(reason)}`));
process.on("uncaughtException", (error) => console.error(`Uncaught failure (the console keeps running): ${error.stack ?? error.message}`));
const authApplications = config.applications.filter((app) => app.enabled).map((app) => ({ id: app.id, name: app.name }));
const auth = createAuth(config.server.sso, config.server.token, (line) => console.log(line), authApplications);
if (auth.enabled) {
  const providers = [auth.settings.saml ? "Microsoft" : "", auth.settings.google ? "Google" : ""].filter(Boolean).join(" and ");
  const allowed = [...new Set([...auth.settings.allowedDomains, ...(auth.settings.google?.allowedDomains ?? [])].map((item) => `@${item}`).concat(auth.settings.allowedEmails))];
  console.log(`Single sign-on is on (${providers}). Allowed: ${allowed.join(", ") || "nobody"}.${config.server.token && auth.settings.allowToken ? " The API token also works, for scripts." : ""}`);
  for (const warning of auth.settings.warnings) console.log(`SSO warning: ${warning}`);
}
/** Reviews that are being posted to a pull request right now, so a second click cannot post twice. */
const postingReviews = new Set<string>();
/** Who made each request, for the handlers that record it. Set once the request has been authorised. */
const principals = new WeakMap<http.IncomingMessage, Principal>();
// A request that was never authorized is nobody, and can see nothing: failing open here would hand it the administrator's view.
const nobody: Principal = { id: "nobody", name: "Nobody", via: "open", admin: false };
export const principalOf = (request: http.IncomingMessage): Principal => principals.get(request) ?? nobody;
/** Who started each run this server accepted, until its state is saved: a run waiting in the queue has no saved state yet. */
const runOwners = new Map<string, string>();
/**
 * Stops the request unless the caller may see this run. A run belongs to whoever started it; an administrator sees all. A run that
 * several stories share (keys joined with "+") is visible only if every one of them is. A run nobody started from the console is
 * for administrators. It answers "not found", so one person cannot tell that another person's run exists.
 */
function assertRunAccess(request: http.IncomingMessage, id: string) {
  const me = principalOf(request);
  if (me.admin) return;
  for (const key of new Set([id, ...id.split("+")])) {
    const saved = loadState(config.paths.stateDir, key);
    const owner = runOwners.get(key) ?? runOwners.get(id) ?? saved?.launch?.startedBy;
    if (saved || owner) assertVisible(me, owner, "run");
  }
}
// With single sign-on there is no shared Jira key to check: each person brings their own.
if (!auth.enabled) assertTrackerReady(runtime.tracker);
const history = await openHistoryStore(config.history);
const scenarios = await openScenarios(runtime);
const draftStore = await openDrafts(runtime);
const usageStore = await openUsage(runtime);
// What each signed-in person chose about their own alerts, kept with the other shared records.
const userSettings = await openUserSettingsStore(config.history, config.paths.stateDir);
const userCredentials = await openUserCredentialStore(config.history, config.paths.stateDir);
const settingsKey = settingsKeyFromEnv();
// Who the agent acts as: with single sign-on, each person's own saved keys (and nothing of the installation's), so what a run or a review
// costs and reaches stays with the person who started it. Work nobody signed in to start has no keys until it is given a person's.
const actors = new ActorResolver({ config, store: userCredentials, key: settingsKey });
if (auth.enabled) setDefaultActor({ userId: "system", env: isolatedEnv(config), isolated: true });
async function actorOf(principal: Principal): Promise<Actor | undefined> {
  if (!auth.enabled) return undefined;
  if (principal.via === "sso") return actors.actorFor(principal.id);
  // The bearer token is the operator's own caller (scripts, the mobile trigger), not a person, so it acts with the installation's keys.
  return { userId: principal.id, env: process.env, isolated: false };
}
const qaRuns = new QaRuns({
  stateDir: config.paths.stateDir,
  workspaceRoot: config.paths.workspaceRoot,
  productName: config.product.name,
  log: (line) => console.log(line),
  // The same comment and field the pipeline writes, so the story reads the same whoever ran the tests.
  announce: (record, request) => announceTestRun(record, { tracker: trackerForApplication(config.tracker, request.application, runtime.tracker), stories: [{ key: request.storyKey! }], fieldName: config.intake.fields.tests, consoleUrl: process.env.CONSOLE_URL, link: "#tests", log: (line) => console.log(line) }),
});
const userAlerts = new UserAlerts({ store: userSettings, key: settingsKey, product: config.product.name, consoleUrl: config.notifications.consoleUrl || config.whatsapp.consoleUrl || config.teamsBot.consoleUrl, extraHosts: config.notifications.webhookHosts, heldFile: path.join(config.paths.stateDir, "user-alerts-held.json"), log: (line) => console.error(line) });
await userAlerts.refresh().catch((error) => console.error(`Personal alerts could not be read: ${error instanceof Error ? error.message : String(error)}`));
notifier.addChannel(userAlerts);
setInterval(() => void userAlerts.refresh().then(() => userAlerts.flush()).catch(() => undefined), 30_000).unref();
console.log(`Personal alert settings: ${userSettings.driver}${settingsKey ? "" : " (no SETTINGS_ENCRYPTION_KEY, so personal links cannot be saved)"}.`);
console.log(`Token usage: ${usageStore.driver}.`);
const usageReport = cachedReport(usageStore, config);
// Quota messages: looked at every few minutes, so a limit being reached is heard about without anyone opening the page.
// Held messages (quiet hours) go out as one summary once the quiet hours end.
if (config.notifications.quietHours) {
  const flush = () => void notifier.flushHeld().then((count) => count && console.log(`Sent the quiet-hours summary of ${count} update${count === 1 ? "" : "s"}.`), () => undefined);
  flush();
  setInterval(flush, 60_000).unref();
}
const quotaSeen = new Map<string, number>();
if (notifier.wants("quota")) {
  const watch = async () => {
    try {
      const report = await usageReport(true);
      for (const alert of newQuotaAlerts(report.alerts, quotaSeen, config.notifications.quotaLevel)) await notifier.send(quotaMessage(alert), `quota:${alert.title}:${alert.level}`);
    } catch (error) {
      console.error(`Quota check failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  void watch();
  setInterval(() => void watch(), 5 * 60_000).unref();
}
console.log(`Epic drafts: ${draftStore.driver}.`);
console.log(`Test data catalogue: ${scenarios.store.driver}${scenarios.added ? `, ${scenarios.added} starting scenario${scenarios.added === 1 ? "" : "s"} added from policy.yaml` : ""}.`);

const port = Number(process.env.PORT) || config.server.port;
const inflight = new Set<string>();
/** What stops each run that is going, so a cancel can interrupt the agent session in the middle of a stage. */
const stops = new Map<string, RunStop>();
const reviews = fileReviewStore(config.paths.stateDir);
reviews.failInterrupted();
const logs = new Map<string, string>();
const uiRoot = config.paths.uiDist;

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (request.method === "GET" && url.pathname === "/health") {
    send(response, 200, { ok: true });
    return;
  }

  // With a separate webhook port the chat webhooks are not served here, so the console port can never be the one a tunnel exposes.
  if (!config.server.webhookPort && (await webhooks(request, response, url))) return;

  if (request.method === "POST" && url.pathname === "/hooks/jira") {
    await handleJiraWebhook(request, response, url);
    return;
  }

  // Pages of the design system shown in frames. They cannot send the sign-in header, so the link holds a short-lived signed token in its path.
  if (request.method === "GET" && url.pathname.startsWith("/design-files/")) {
    const [, , token, ...rest] = url.pathname.split("/");
    const appId = designLinks.verify(token ?? "");
    const app = appId ? config.applications.find((item) => item.id === appId && item.enabled) : undefined;
    const root = app ? designRoot(app) : undefined;
    const file = root ? designFile(root, rest.join("/")) : null;
    if (!file) {
      send(response, 404, { error: "Not found" });
      return;
    }
    // ?view=1 opens the page in a tab of its own, inside a bar with Screenshot and Full screen.
    if (url.searchParams.get("view") === "1" && file.type.startsWith("text/html")) {
      const name = rest.at(-1) ?? "design";
      response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      response.end(viewerPage(decodeURIComponent(name).replace(/\.dc\.html$|\.html$/i, ""), encodeURIComponent(decodeURIComponent(name))));
      return;
    }
    // A page of the design system is sandboxed: it may run its own scripts but cannot reach this console, its sign-in or its data. A sandboxed frame has no
    // origin, so a widget that reads its own page again (the widget library does) needs the files to be readable from it. They are only the design files,
    // behind a link that is signed and expires.
    response.writeHead(200, { "access-control-allow-origin": "*", "content-type": file.type, "cache-control": "private, max-age=300", "x-content-type-options": "nosniff", "content-security-policy": "sandbox allow-scripts allow-popups" });
    response.end(file.type.startsWith("text/html") ? withStorageShim(fs.readFileSync(file.file, "utf8")) : fs.readFileSync(file.file));
    return;
  }

  if (await auth.handle(request, response, url)) return;

  if (url.pathname.startsWith("/api/")) {
    if (!authorize(request, response)) return;
    try {
      if (isAdminOnlyRoute(request.method ?? "GET", url.pathname)) requireAdmin(principalOf(request));
      await runAs(await actorOf(principalOf(request)), () => withApplicationScope(principalOf(request).applicationId, () => handleApi(request, response, url)));
    } catch (error) {
      const extra = error && typeof error === "object" && "payload" in error ? (error as { payload: Record<string, unknown> }).payload : {};
      send(response, failureStatus(error), { error: error instanceof Error ? error.message : "Bad request", ...extra });
    }
    return;
  }

  if (request.method === "GET" && serveUi(response, url.pathname)) return;

  if (request.method !== "POST" || url.pathname !== "/trigger") {
    send(response, 404, { error: "Not found" });
    return;
  }

  if (!authorize(request, response)) return;

  await runAs(await actorOf(principalOf(request)), async () => {
  try {
    const body = await readBody(request);
    const text = typeof body.text === "string" ? body.text : "";
    const options = parseMobileText(text || String(body.storyKey ?? ""), runtime.keys);
    if (body.only) options.only = String(body.only);
    if (body.approve === true) options.approve = true;
    if (body.skipSubtasks === true || body.skipJiraTasks === true) options.skipSubtasks = true;
    if (typeof body.account === "string" && body.account) options.account = body.account;
    if (typeof body.pr === "string" && body.pr) options.prMode = parsePrMode(body.pr);
    if (typeof body.branch === "string" && body.branch) options.branch = body.branch;
    if (typeof body.base === "string" && body.base) options.base = body.base;
    if (typeof body.notes === "string" && body.notes.trim()) options.notes = body.notes.trim().slice(0, maxNotesLength);
    if (Array.isArray(body.files)) options.files = body.files.map(String);
    if (typeof body.context === "string" && body.context) {
      const implementing = new Set(options.storyKeys);
      options.contextKeys = body.context
        .split(",")
        .map((item) => item.trim())
        .filter((key) => key && !implementing.has(key));
    }

    const account = resolveAccount(config, options.account);
    console.log(`${options.storyKeys.join(", ")} using agent account ${formatAccount(account)}`);
    options.startedBy = principalOf(request).id;
    const accepted = await acceptRuns(options);
    send(response, 202, {
      accepted: true,
      storyKey: options.storyKey,
      storyKeys: options.storyKeys,
      contextKeys: options.contextKeys,
      prMode: options.prMode,
      only: options.only,
      account: account.id,
      id: accepted.ids[0],
      ids: accepted.ids,
    });
    return;
  } catch (error) {
    send(response, failureStatus(error), { error: error instanceof Error ? error.message : "Bad request" });
  }
  });
});

// What was refined, kept so the console shows the refines the tracker's label started as well as the ones made here.
const refineHistory = new RefineHistory(config.paths.stateDir);
// What has been settled for an epic, so the same question is not asked again for its next story.
const decisionMemory = new DecisionMemory(config.paths.stateDir);
// A picture of each screen a refined story touches, attached to it once per screen.
const screenLog = new ScreenLog(config.paths.stateDir);
const attachScreensFor = async (app: Application, key: string, ids: string[]) => {
  const catalogue = app.policy?.screens;
  const fresh = ids.filter((id) => !screenLog.has(key, id));
  if (!catalogue || fresh.length === 0) return [];
  const shots = await captureScreens({ app, catalogue, ids: fresh, workspaceRoot: config.paths.workspaceRoot, outDir: path.join(config.paths.stateDir, "screens", key), log: (line) => console.log(line) });
  const attached = await attachScreens(trackerForApplication(config.tracker, app, runtime.tracker), key, shots, catalogue, (line) => console.log(line));
  screenLog.add(key, shots.filter((shot) => attached.includes(shot.name)).map((shot) => shot.id));
  return attached;
};
const recordRefine = (source: "label" | "console") => (entry: { app: { id: string }; key: string; result?: import("../../pipeline/grooming/refine.js").Refinement; movedTo?: string; returnTo?: string; returnedTo?: string; epicKey?: string; error?: string }) => {
  const { result } = entry;
  if (result?.outcome === "rewritten") decisionMemory.add(result.decisions.map((item) => ({ applicationId: entry.app.id, epicKey: entry.epicKey, key: entry.key, question: item.question, decision: item.decision, how: "agent" as const })));
  const refinedBy = currentActor();
  refineHistory.add({
    ...(refinedBy?.isolated ? { by: refinedBy.userId } : {}),
    key: entry.key,
    applicationId: entry.app.id,
    summary: result ? (result.outcome === "rewritten" ? result.summary : result.before.summary) : entry.key,
    source,
    standing: result ? standingOf(result) : "failed",
    ...(result ? { outcome: result.outcome, before: result.before.score, after: result.final } : {}),
    toConfirm: result && result.outcome !== "already_ok" ? result.toConfirm : [],
    suggestions: result && result.outcome !== "already_ok" ? result.suggestions : [],
    decisions: result && result.outcome === "rewritten" ? result.decisions : [],
    ...(entry.epicKey ? { epicKey: entry.epicKey } : {}),
    ...(entry.returnTo ? { returnTo: entry.returnTo } : {}),
    ...(entry.returnedTo ? { returnedTo: entry.returnedTo } : {}),
    changes: result ? result.changes : [],
    ...(entry.movedTo ? { movedTo: entry.movedTo } : {}),
    ...(entry.error ? { error: entry.error } : {}),
  });
};

agentQueue.configure({ limit: config.work.maxConcurrent, stateDir: config.paths.stateDir });
const adhoc = new AdhocRuns({
  stateDir: config.paths.stateDir,
  workspaceRoot: config.paths.workspaceRoot,
  applications: () => scopedApplications(config.applications),
  agentFor: () => reviewAgent(runtime),
  security: (app) => securityFor(config.applications, app.id),
  // After a push, the branch is built in the environment the application names for ad hoc changes, by the same Jenkins jobs a story uses.
  deploy: async (app, record, environmentId) => {
    const environment = resolveEnvironment(app, environmentId);
    const settings = app.delivery.deploy.jenkins;
    if (!settings) throw new Error(`Application ${app.id} has no delivery.deploy.jenkins settings.`);
    const results = await deployBranch({
      environment,
      context: { branch: record.branch, key: record.issueKey ?? `adhoc-${record.id}`, environment: environment.id, commit: record.commit },
      changedRepositories: [record.repository],
      jenkins: createJenkins(settings),
      previous: [],
      record: () => {},
      log: (line) => console.log(`Ad hoc ${record.id}: ${line}`)
    });
    if (!results.length) return [`No ${environment.label} job covers ${record.repository}, so nothing was built.`];
    return results.map((item) => `${item.job.replace(/\/$/, "").split("/").pop()} #${item.build}: ${item.result}${item.url ? ` ${item.url}` : ""}`);
  },
  // Alerts go through the same channels as everything else (Teams, personal alerts, WhatsApp), to whoever asked for the change. A change that
  // started in Jira belongs to intake.adhoc.owner, since Jira does not say who the console knows.
  notify: (kind, record) => {
    const owner = record.createdBy.includes("@") ? record.createdBy : config.intake.adhoc.owner || undefined;
    void notifier.send(adhocMessage(kind, record, owner), `adhoc:${record.id}:${kind}`);
  },
  log: (line) => console.log(line)
});
const designLinks = new DesignLinks(config.paths.stateDir);
const uiAudit = new UiAuditRuns({
  stateDir: config.paths.stateDir,
  workspaceRoot: config.paths.workspaceRoot,
  applications: () => scopedApplications(config.applications),
  agentFor: () => reviewAgent(runtime),
  designFolder: (app) => designRoot(app),
  openPullRequest: async (app, input) => {
    const scm = scmFor(app);
    if (!scm.canOpenPullRequests()) throw new Error("The source control tool cannot open pull requests from here.");
    return scm.openPullRequest({ repository: input.repository, title: input.title, description: input.description, source: input.source, destination: input.destination });
  },
  newPullRequestUrl: (app, repository, source, destination) => scmFor(app).newPullRequestUrl(repository, source, destination),
  notify: (kind, record) => {
    const owner = record.createdBy.includes("@") ? record.createdBy : config.intake.uiAudit.owner || undefined;
    void notifier.send(uiAuditMessage(kind, record, owner), `uiaudit:${record.id}:${kind}`);
  },
  log: (line) => console.log(line)
});
const uiVerify = new UiVerifyRuns({
  stateDir: config.paths.stateDir,
  workspaceRoot: config.paths.workspaceRoot,
  applications: () => scopedApplications(config.applications),
  agentFor: () => reviewAgent(runtime),
  fetchStory: async (app, key) => {
    const story = await trackerForApplication(config.tracker, app, runtime.tracker).getStory(key);
    return `${story.summary}\n\n${story.description}`.trim();
  },
  openPullRequest: async (app, input) => {
    const scm = scmFor(app);
    if (!scm.canOpenPullRequests()) throw new Error("The source control tool cannot open pull requests from here.");
    return scm.openPullRequest({ repository: input.repository, title: input.title, description: input.description, source: input.source, destination: input.destination });
  },
  newPullRequestUrl: (app, repository, source, destination) => scmFor(app).newPullRequestUrl(repository, source, destination),
  log: (line) => console.log(line)
});
const uiAuditJira = new UiAuditJira({
  audits: uiAudit,
  trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
  settings: { enabled: config.intake.uiAudit.enabled, label: config.intake.uiAudit.label, approvers: config.intake.uiAudit.approvers, branchField: config.intake.targetBranchField },
  productName: config.product.name,
  consoleUrl: config.notifications.consoleUrl,
  log: (line) => console.log(line)
});
const roadmaps = new Roadmaps({
  stateDir: config.paths.stateDir,
  applications: () => scopedApplications(config.applications),
  trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
  productName: config.product.name,
  consoleUrl: config.notifications.consoleUrl,
  concurrency: () => config.work.maxConcurrent,
  settings: config.intake.roadmap,
  log: (line) => console.log(line)
});
// Epics that carry the roadmap label get their roadmap comment kept up to date.
if (config.intake.roadmap.enabled && isIsolated()) {
  // The sweep reads Jira on nobody's behalf, and with single sign-on there is no shared key to read it with. A roadmap is still kept up to
  // date when someone publishes it from the console.
  console.log("Roadmap sweep: off with single sign-on (there is no shared key). Publishing a roadmap from the console still works.");
} else if (config.intake.roadmap.enabled) {
  // Unattended work must never stop the console: a failure is logged, and the next pass tries again.
  const sweepRoadmaps = () => void roadmaps.sweep().catch((error) => console.log(`Roadmap sweep failed: ${error instanceof Error ? error.message : String(error)}`));
  setInterval(sweepRoadmaps, 5 * 60_000).unref();
  setTimeout(sweepRoadmaps, 20_000).unref();
}
const dataRunner = new MongoQueryRunner();
const dataGuide = new DataGuide({
  stateDir: config.paths.stateDir,
  applications: () => scopedApplications(config.applications),
  agentFor: () => reviewAgent(runtime),
  // The database is read only when the application has a data policy and its connection string is set. Without them the guide answers from the code.
  runnerFor: (app) => (app.policy?.data && process.env[app.policy.data.urlEnv] ? dataRunner : undefined),
  security: (app) => securityFor(config.applications, app.id),
  glossaryFor: (app) => {
    const file = app.policy?.data?.glossary && app.dir ? path.resolve(app.dir, app.policy.data.glossary) : "";
    try {
      return file && file.startsWith(path.resolve(app.dir!) + path.sep) ? fs.readFileSync(file, "utf8") : "";
    } catch {
      return "";
    }
  },
  log: (line) => console.log(line)
});
const dataGuideJira = new DataGuideJira({
  guide: dataGuide,
  trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
  settings: { enabled: config.intake.data.enabled, phrase: config.intake.data.phrase, askers: config.intake.data.askers },
  productName: config.product.name,
  log: (line) => console.log(line)
});
const adhocJira = new AdhocJira({
  adhoc,
  trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
  settings: { enabled: config.intake.adhoc.enabled, label: config.intake.adhoc.label, approvers: config.intake.adhoc.approvers, branchField: config.intake.targetBranchField },
  productName: config.product.name,
  log: (line) => console.log(line)
});
const epicRequests = new EpicRequests(config.paths.stateDir);
const intakeStore = fileStore(config.paths.stateDir);
const intake = config.intake.enabled
  ? new Intake({
      settings: config.intake,
      applications: config.applications.filter((app) => app.enabled),
      trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
      parseOptions: (args) => parseArgs(args, runtime.keys),
      startRun: async (options) => {
        // Runs the webhook started are the person's own: they carry who, so the run, its history and its cost are theirs.
        const actingFor = currentActor();
        const accepted = await acceptRuns({ ...options, ...(actingFor?.isolated ? { startedBy: actingFor.userId } : {}) }, { fromIntake: true });
        return { id: accepted.ids[0], outcome: accepted.outcomes[0] };
      },
      // A story that was going when the server stopped continues as the person who started it: their saved run names them.
      recoverAs: async (key, entry, work) => {
        const owner = stateForResume(config.paths.stateDir, entry.runId ?? key)?.launch?.startedBy;
        return runAs(auth.enabled && owner ? await actorOf({ id: owner, name: owner, via: "sso", admin: false }) : undefined, work);
      },
      attachmentsDir: config.paths.outputs.attachments,
      store: intakeStore,
      // A story an epic run stacked on the one before it starts from that story's branch; its pull request still goes to the Target branch.
      startFrom: (key: string): string | undefined => epicRuns?.startFrom(key),
      log: (line) => console.log(line),
      productName: config.product.name,
      groom: (app, story) => groomWithRuntime(runtime, app, story, { log: (line) => console.log(line) }),
      refine: (app, story) => agentQueue.run({ id: `refine:${story.key}`, kind: "refine", title: `Refine ${story.key}` }, () => refineWithRuntime(runtime, app, story, { log: (line) => console.log(line), settled: decisionMemory.settledFor(app.id, story.epicKey) })),
      recordRefine: recordRefine("label"),
      pendingAnswers: () => refineHistory.latest(100).filter((record) => record.standing === "needs-answers").map((record) => ({ key: record.key, applicationId: record.applicationId, at: record.at, rounds: refineHistory.count(record.key), toConfirm: record.toConfirm })),
      returnStatus: (key) => refineHistory.lastReturnTo(key),
      captureScreens: attachScreensFor,
      adhocSweep: (app) => adhocJira.sweep(app),
      dataSweep: (app) => dataGuideJira.sweep(app),
      uiAuditSweep: (app) => uiAuditJira.sweep(app),
      createStories: async (app, key, guidance) => {
        const outcome = await createStoriesFromEpic(
          {
            app,
            tracker: trackerForApplication(config.tracker, app, runtime.tracker),
            policy: app.policy?.epics ?? defaultEpics,
            store: draftStore,
            security: securityFor(config.applications, app.id),
            workDir: path.join(config.paths.stateDir, "epic-sources"),
            plan: async (input) => (await startPlan(runtime, draftStore, { application: app, file: input.file, name: input.name, guidance: input.guidance, epicKey: input.epicKey, createdBy: "jira", log: (line) => console.log(`[epic plan] ${line}`) })).done,
            publish: config.intake.stories.publish,
            productName: config.product.name,
            log: (line) => console.log(line)
          },
          key,
          guidance
        );
        // The stories are in the tracker: the epic now has something to draw.
        if (outcome.created.length > 0) void roadmaps.publishIfNew(app.id, key).catch((error) => console.log(`Roadmap ${key}: ${error instanceof Error ? error.message : String(error)}`));
        return outcome;
      },
      epicHandledAt: (key) => epicRequests.at(key),
      markEpic: (key) => epicRequests.mark(key),
    })
  : null;

// An epic's stories, handed to the intake one after another, each starting from the branch of the story before it.
const epicRuns: EpicRuns | undefined = intake
  ? new EpicRuns({
      stateDir: config.paths.stateDir,
      applications: () => scopedApplications(config.applications),
      trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
      scmFor: (app) => scmFor(app),
      intake: { receive: (key) => intake.receive(key), stateOf: (key) => (intake.snapshot().queued.includes(key) ? "queued" : intakeStore.get(key)?.state) },
      settings: config.intake,
      // Unattended, it acts as the person who started the epic run, as a schedule does.
      runAsOwner: async (owner, work) => runAs(auth.enabled && owner ? await actorOf({ id: owner, name: owner, via: "sso", admin: false }) : undefined, work),
      runState: (key) => loadState(config.paths.stateDir, key),
      log: (line) => console.log(line),
    })
  : undefined;

/** The run options of a request, refused now if it could not be started. */
function checkRun(body: Record<string, unknown>) {
  const options = bindStoryKey(optionsFromRequest(body, runtime), config.paths);
  refuseOtherApplication(options.storyKeys);
  guardRunInput(body, options);
  return options;
}

// Stories built one after another, each an ordinary run of the person who asked for them.
const asPerson = async <T>(owner: string | undefined, work: () => Promise<T>) => runAs(auth.enabled && owner ? await actorOf({ id: owner, name: owner, via: "sso", admin: false }) : undefined, work);
const sequences = new Sequences({
  stateDir: config.paths.stateDir,
  start: (sequence, key, startFrom) =>
    asPerson(sequence.owner, async () => {
      const options = { ...bindStoryKey(optionsFromRequest({ ...sequence.body, stories: key, startFrom }, runtime), config.paths), source: "scheduled" as const, ...(sequence.owner ? { startedBy: sequence.owner } : {}) };
      await guardUsage({}, options.account);
      const { outcomes } = await acceptRuns(options);
      return { ended: outcomes[0].then((outcome) => (outcome.kind === "failed" ? outcome.error : undefined)) };
    }),
  isActive: (key) => inflight.has(key) || activeElsewhere(config.paths.stateDir, key),
  runOf: (key) => {
    const state = loadState(config.paths.stateDir, key);
    if (!state) return undefined;
    const planned = state.plannedPhases ?? [];
    const outcome = outcomeOfRun(state);
    const stoppedFor = outcome.kind === "waiting" ? outcome.reason : state.error;
    return {
      finished: !stoppedFor && planned.length > 0 && planned.every((phase) => state.completedPhases.includes(phase)),
      ...(stoppedFor ? { stoppedFor } : {}),
      branch: state.branch,
      pullRequests: state.pullRequests.flatMap((pr) => (pr.url ? [pr.url] : [])),
      updatedAt: state.updatedAt,
    };
  },
  merged: (sequence, key, urls) =>
    asPerson(sequence.owner, async () => {
      const app = applicationByProject(config.applications.filter((item) => item.enabled), key);
      const scm = app && scmFor(app);
      if (!scm?.pullRequestStatus) return false;
      const states = await Promise.all(urls.map((url) => scm.pullRequestStatus!(url).then((found) => found.state, () => "")));
      return states.every((state) => state === "MERGED");
    }),
  log: (line) => console.log(line),
});

const scheduler = new Scheduler(
  config.paths.stateDir,
  async (body, schedule) => {
    // It runs as the person who scheduled it, with their keys. A schedule from before owners were kept has no one to act as.
    const owner = schedule.owner;
    const actor = owner ? await actorOf({ id: owner, name: owner, via: "sso", admin: false }) : undefined;
    return runAs(actor, async () => {
      // A scheduled review starts the same review the console would; everything else is a run.
      if (schedule.kind === "review") return [startReviewByRef(String(body.ref ?? ""), owner ?? "schedule", typeof body.applicationId === "string" ? body.applicationId : undefined).id];
      const options = { ...bindStoryKey(optionsFromRequest(body, runtime), config.paths), source: "scheduled" as const, ...(owner ? { startedBy: owner } : {}) };
      await guardUsage({}, options.account);
      return (await acceptRuns(options)).ids;
    });
  },
  (line) => console.log(line)
);

server.listen(port, () => {
  scheduler.begin();
  sequences.begin();
  // A flow that was left recording is picked up again after a restart.
  probeRunner(config).start();
  console.log(`${config.product.name} listening on ${port}`);
  if (intake) {
    const { triggerStatus, pollSeconds, grooming, groomingStatus } = config.intake;
    const when = `${pollSeconds > 0 ? `every ${pollSeconds}s and ` : ""}when Jira calls POST /hooks/jira`;
    console.log(`Intake on: stories in "${triggerStatus}" are picked up ${when}.`);
    if (grooming.enabled) {
      console.log(`Grooming on: each story is checked for readiness before it is built (min score ${grooming.minScore}, at least ${grooming.minCriteria} acceptance criteri${grooming.minCriteria === 1 ? "on" : "a"}).${groomingStatus ? ` It shows as "${groomingStatus}" meanwhile.` : ""}`);
      if (grooming.requestStatus) console.log(`Grooming on request: stories moved to "${grooming.requestStatus}" are checked ${when}, and nothing is built.${grooming.readyStatus ? ` A ready story moves to "${grooming.readyStatus}".` : ""}`);
    } else {
      console.log("Grooming off: set intake.grooming.enabled to check stories before they are built.");
    }
    intake.start();
    epicRuns?.begin();
  }
});

/** Starts a pull request review the way the console does. Used by the chat bots and by scheduled reviews. */
function startReviewByRef(ref: string, by: string, applicationId?: string) {
  const applications = config.applications.filter((app) => app.enabled);
  const target = parsePullRequestReference(ref, applications, applicationId);
  const agent = reviewAgent(runtime);
  const review = reviewRequestFrom({}, target.application?.policy?.reviews);
  console.log(`Pull request review of ${ref} asked for by ${by}.`);
  return startPrReview({ applications, workspaceRoot: config.paths.workspaceRoot, agent, store: reviews, log: (line) => console.log(line) }, target, { input: ref, post: false, review, requestedBy: by });
}

/** WhatsApp, when it is configured: the webhook, the people who may message the agent, and the alerts it sends. */
const chatHooks: ChatHooks = {
  config,
  keyPattern: issueKeyRegExp(config),
  usageReport,
  readRaw,
  send,
  runs: () =>
    listRunStates(config.paths.stateDir).map((state) => {
      const planned = state.plannedPhases ?? [];
      const finished = planned.length > 0 && planned.every((phase) => state.completedPhases.includes(phase));
      const status = inflight.has(state.storyKey) ? "running" : state.pendingGate ? "awaiting" : state.hold === "paused" ? "paused" : state.hold === "cancelled" ? "stopped" : state.error ? "stopped" : finished ? "completed" : "stopped";
      return { id: state.storyKey, keys: state.storyKeys, summary: state.summary, status, ...(state.pendingGate ? { gate: state.pendingGate } : {}), ...(state.activePhase ? { phase: state.activePhase } : {}), updatedAt: state.updatedAt, ...(state.error ? { error: state.error } : {}) } as RunSummary;
    }),
  startStories: async (keys, by) => {
    const body = { stories: keys.join(",") };
    const options = bindStoryKey(optionsFromRequest(body, runtime), config.paths);
    guardRunInput(body, options);
    await guardUsage({}, options.account);
    options.startedBy = by;
    return (await acceptRuns(options)).ids;
  },
  resume: async (id, approve, by) => {
    if (inflight.has(id)) throw Object.assign(new Error(`${id} is already running.`), { status: 409 });
    const state = stateForResume(config.paths.stateDir, id);
    if (!state) throw Object.assign(new Error(`There is no saved run for ${id}.`), { status: 404 });
    if (approve && !state.pendingGate) throw Object.assign(new Error(`${id} is not waiting for an approval.`), { status: 409 });
    clearPause(config.paths.stateDir, state.storyKey);
    const options = { ...optionsForResume(state, runtime.keys), ...(approve ? { approve: true } : {}), startedBy: by };
    return (await acceptRuns(options)).ids;
  },
  pause: (id) => {
    if (agentQueue.cancel(id)) return true;
    if (!inflight.has(id)) return false;
    requestPause(config.paths.stateDir, id);
    return true;
  },
  startReview: (ref, by) => startReviewByRef(ref, by),
  reviewResult: (id) => {
    const record = reviews.get(id);
    if (!record || record.status === "running") return undefined;
    if (record.status === "failed" || !record.rating) return { done: true, text: `The review of ${record?.target.providerLabel ?? "the pull request"} did not finish: ${record?.error ?? "it failed"}.` };
    const top = (record.report?.issues ?? []).filter((item) => item.severity === "blocker" || item.severity === "major").slice(0, 3);
    const consoleUrl = config.whatsapp.consoleUrl || config.teamsBot.consoleUrl;
    return { done: true, text: [`*Review done: ${record.rating.score}/100, ${record.rating.label}*`, record.pr?.title ?? "", ...top.map((item) => `• ${item.severity}: ${item.title}`), consoleUrl ? `${consoleUrl}/#review` : ""].filter(Boolean).join("\n") };
  },
};
const whatsapp = startWhatsapp(chatHooks);
const teamsBot = startTeamsBot(chatHooks);
async function webhooks(request: http.IncomingMessage, response: http.ServerResponse, url: URL) {
  return Boolean((whatsapp && (await whatsapp(request, response, url))) || (teamsBot && (await teamsBot(request, response, url))));
}
if (config.server.webhookPort && (whatsapp || teamsBot)) {
  // Only the chat webhooks, only on this machine's own address: point a tunnel here, and nothing else of the agent is reachable.
  const hookServer = http.createServer(async (request, response) => {
    try {
      if (!(await webhooks(request, response, new URL(request.url ?? "/", "http://127.0.0.1")))) send(response, 404, { error: "Not found" });
    } catch (error) {
      console.error(`Webhook failed: ${error instanceof Error ? error.message : String(error)}`);
      if (!response.headersSent) send(response, 500, { error: "Failed" });
    }
  });
  hookServer.listen(config.server.webhookPort, "127.0.0.1", () => console.log(`Chat webhooks listen on 127.0.0.1:${config.server.webhookPort} only (point the tunnel here, not at ${port}).`));
}
else if (whatsapp || teamsBot) console.warn("The chat webhooks are served on the console port. To expose only them, set server.webhook_port and point your tunnel at that port.");

async function handleJiraWebhook(request: http.IncomingMessage, response: http.ServerResponse, url: URL) {
  if (!intake) {
    send(response, 404, { error: "Intake is off" });
    return;
  }
  if (!webhookAuthorized(config.intake.webhookSecret, request.headers["x-webhook-secret"], url.searchParams.get("secret"))) {
    send(response, 401, { error: "Unauthorized" });
    return;
  }
  try {
    const payload = await readBody(request);
    const keys = keysFromWebhook(payload, issueKeyRegExp(config));
    // Work started by Jira runs as the person the event names, with their own keys. Without single sign-on there is no one to act as.
    const person = personFromWebhook(payload);
    const actor = auth.enabled && person ? await actorOf({ id: person, name: person, via: "sso", admin: false }) : undefined;
    const results = await Promise.all(keys.map(async (key) => {
      if (auth.enabled && !person) {
        console.log(`Intake: ${key}: the Jira event names no one (Jira left out the email), so there is nobody to run it as. Ignored.`);
        return { key, accepted: false, reason: "the event does not say whose story it is, so there is nobody to run it as" };
      }
      try {
        return { key, ...(await runAs(actor, () => intake.receive(key))) };
      } catch (error) {
        console.log(`Intake: ${key}: ${error instanceof Error ? error.message : String(error)}`);
        return { key, accepted: false, reason: error instanceof Error ? error.message : String(error) };
      }
    }));
    send(response, 202, { results });
  } catch (error) {
    send(response, failureStatus(error), { error: error instanceof Error ? error.message : "Bad request" });
  }
}

/**
 * Looks at what a person is about to give the agent (notes, the requirement, attached files) for secrets and personal
 * data. Depending on the application's policy it lets it through, asks the person to confirm (409), or refuses (422).
 */
function guardRunInput(body: Record<string, unknown>, options: CliOptions) {
  const security = securityFor(config.applications, options.applicationId);
  if (security.secrets === "off") return;
  const findings = scanInput(
    { texts: [{ where: "the notes", text: options.notes ?? "" }, { where: "the requirement", text: options.requirement ?? "" }], files: options.attachments ?? [] },
    security.extraPatterns
  );
  const verdict = secretsVerdict(findings, security.secrets, body.acknowledgeSecrets === true);
  if (verdict.status === "clear") {
    if (findings.length) console.log(`Run input for ${options.storyKeys.join(", ")} had ${describeFindings(findings)}; the person confirmed sending it.`);
    return;
  }
  const what = describeFindings(findings);
  const error = new Error(
    verdict.status === "blocked"
      ? `This looks like it contains ${what}. This application's policy does not allow sending it to the agent. Remove it, and rotate it if it was ever real.`
      : `This looks like it contains ${what}. Anything you give the agent is sent to the model provider. Remove it, or confirm to send it anyway.`
  ) as Error & { status: number; payload: Record<string, unknown> };
  error.status = verdict.status === "blocked" ? 422 : 409;
  error.payload = { needsConfirmation: verdict.status === "confirm", blocked: verdict.status === "blocked", findings: verdict.findings };
  throw error;
}

/** With usage.enforce "block", an account that has used up a declared limit is not started on unless the person confirms. */
async function guardUsage(body: Record<string, unknown>, accountId: string | undefined) {
  const check = startCheck(await usageReport(true), resolveAccount(config, accountId).id);
  if (!check.blocked || body.acknowledgeUsage === true) return;
  throw Object.assign(new Error(`${check.reason} Starting now may be refused by the provider. Choose another account, or confirm to start anyway.`), { status: 409, payload: { usage: true, needsConfirmation: true, alerts: check.alerts } });
}

function failureStatus(error: unknown) {
  if (error && typeof error === "object" && "status" in error && typeof (error as { status: unknown }).status === "number") {
    return (error as { status: number }).status;
  }
  return 400;
}

function readBody(request: http.IncomingMessage) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    request.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
    request.on("error", reject);
  });
}

/** Reads an upload, refusing it when it passes the size limit. */
function readRaw(request: http.IncomingMessage, limit: number) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    // Past the limit the rest is drained and dropped, so the client still receives the error.
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(Buffer.from(chunk));
    });
    request.on("end", () =>
      size > limit ? reject(new Error(`The file is larger than ${limit / 1024 / 1024} MB.`)) : resolve(Buffer.concat(chunks))
    );
    request.on("error", reject);
  });
}

function send(response: http.ServerResponse, status: number, payload: unknown) {
  response.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

/** Lets a request through, or answers it with why not. */
function requestedApplication(request: http.IncomingMessage) {
  const value = String(request.headers["x-agent-application"] ?? "").trim();
  return authApplications.some((app) => app.id === value) ? value : "";
}

function authorize(request: http.IncomingMessage, response: http.ServerResponse) {
  const result = auth.authorize(request);
  if (!("principal" in result)) {
    send(response, result.status, { error: result.error });
    return false;
  }
  // The session is the signed-in person's application. A caller without one (the token, or a session that has not chosen yet) can name it
  // for this request. A session that already chose is not overridden, so a page cannot quietly switch someone else's context.
  const chosen = requestedApplication(request);
  const principal = chosen && !result.principal.applicationId ? { ...result.principal, applicationId: chosen } : result.principal;
  principals.set(request, principal);
  return true;
}

/** Records that a person cancelled the run: it keeps what it did, nothing more runs, and resuming starts it again from the first unfinished stage. */
function markCancelled(id: string) {
  clearCancel(config.paths.stateDir, id);
  for (const key of new Set([id, ...id.split("+")])) {
    const state = loadState(config.paths.stateDir, key);
    if (!state) continue;
    state.hold = "cancelled";
    state.error = undefined;
    state.activePhase = undefined;
    saveState(config.paths.stateDir, state);
  }
  appendLog(id, "\nCancelled by a person. Nothing more will run.\n");
}

function appendLog(id: string, text: string) {
  const next = `${logs.get(id) ?? ""}${text}`;
  logs.set(id, next.length > 200_000 ? next.slice(-200_000) : next);
}

function depsFor(options: CliOptions, log: (line: string) => void) {
  return orchestratorDeps(runtime, options, log, history);
}

/** A sequential batch is saved per story, while the console addresses the whole run as KEY+KEY. */
function stateForResume(stateDir: string, id: string) {
  const direct = loadState(stateDir, id);
  if (direct) return direct;
  if (!id.includes("+")) return null;
  const saved = id.split("+").map((key) => loadState(stateDir, key)).filter((state) => state !== null);
  const pending = saved.find((state) => {
    const unfinished = (state.plannedPhases ?? []).some((phase) => !state.completedPhases.includes(phase));
    return state.hold === "paused" || Boolean(state.error) || unfinished;
  });
  return pending ?? saved.at(-1) ?? null;
}

/** The saved-run keys behind a console run id: the id itself, and each story of a KEY+KEY batch. */
function runKeys(id: string) {
  return [...new Set([id, ...id.split("+")])];
}

/**
 * Continues a saved run from its unfinished stage. Context the person adds (`notes`, appended to the run's notes or replacing them with
 * `notesMode: "replace"`) is saved with the run first, so this resume and every later one carry it.
 */
/** Stops what is going right now, if anything, and continues the run with the context (and the stage to go back to) in the body. */
async function restartSavedRun(id: string, body: Record<string, unknown>) {
  let justStopped = false;
  if (inflight.has(id)) {
    const stop = stops.get(id);
    if (!stop) throw Object.assign(new Error(`${id} is still starting. Try again in a moment.`), { status: 409 });
    requestCancel(config.paths.stateDir, id);
    stop.trigger();
    const deadline = Date.now() + 90_000;
    while (inflight.has(id) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200));
    if (inflight.has(id)) throw Object.assign(new Error(`${id} is still stopping. Try again in a moment.`), { status: 409 });
    for (const key of runKeys(id)) clearCancel(config.paths.stateDir, key);
    justStopped = true;
  }
  return resumeSavedRun(id, body, { justStopped });
}

/** The stages a run can be sent back to by a change request. */
const rewindStages = ["impact_analysis", "development"];

async function resumeSavedRun(id: string, body: Record<string, unknown>, options: { justStopped?: boolean } = {}) {
  const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });
  if (inflight.has(id)) throw conflict(`${id} is already running`);
  // justStopped: this server stopped the run a moment ago, so its last event is not a reason to think another process has it.
  if (!options.justStopped && runKeys(id).some((key) => activeElsewhere(config.paths.stateDir, key))) {
    throw conflict(`${id} is still running in another process (started from a terminal), and this server cannot interrupt it. Pause it, wait for its current stage to finish, then resume it here with the new context.`);
  }
  const state = stateForResume(config.paths.stateDir, id);
  if (!state) throw new Error(`No saved run for ${id}.`);
  // Going back to an earlier stage, such as redoing the plan or the development with new instructions. What was done after it is
  // done again, and the same agent session continues, so it knows what it wrote before.
  const rewindTo = typeof body.rewindTo === "string" ? body.rewindTo.trim() : "";
  if (rewindTo) {
    if (!rewindStages.includes(rewindTo)) throw new Error(`A run can go back to ${rewindStages.join(" or ")}.`);
    const planned = state.plannedPhases ?? [];
    const at = planned.indexOf(rewindTo as Phase);
    if (at < 0) throw new Error(`${id} has no ${rewindTo} stage to go back to.`);
    if (state.merges?.length || state.deployments?.length) throw conflict(`${id} was already merged or deployed, so it cannot go back. Start a new story or ad hoc change for the follow-up.`);
    const dropped = planned.slice(at);
    state.completedPhases = state.completedPhases.filter((phase) => !dropped.includes(phase));
    state.pendingGate = undefined;
    state.error = undefined;
    state.activePhase = undefined;
  }
  // Steps the person ticked or unticked. They replace what the run had, and the stages are planned again when it continues:
  // a step added before finished ones runs next, and a step taken out is left out. Finished steps stay done.
  const steps = stepChangeFrom(body.steps);
  if (steps) {
    if (!state.launch) throw new Error(`${id} was started before its steps could be changed. Start it again to choose them.`);
    const { enable: _enable, skip: _skip, ...profile } = state.launch.profile ?? {};
    state.launch.profile = { ...profile, ...(steps.with.length ? { enable: steps.with } : {}), ...(steps.skip.length ? { skip: steps.skip } : {}) };
  }
  const unfinished = (state.plannedPhases ?? []).filter((phase) => !state.completedPhases.includes(phase));
  if (unfinished.length === 0 && !state.error && state.hold !== "paused" && !steps) throw new Error(`${id} has already finished.`);
  const added = typeof body.notes === "string" ? body.notes.trim() : "";
  if (added) {
    const notes = mergeNotes(state.brief?.notes, added, parseNotesMode(body.notesMode));
    if (notes.length > maxNotesLength) throw new Error(`Notes are limited to ${maxNotesLength.toLocaleString()} characters. These would be ${notes.length.toLocaleString()}. Replace the notes instead of adding to them, or shorten them.`);
    state.brief = { attachments: [], files: [], ...state.brief, notes };
  }
  const runOptions = optionsForResume(state, runtime.keys);
  if (added) guardRunInput(body, runOptions);
  if (added || rewindTo || steps) saveState(config.paths.stateDir, state);
  clearPause(config.paths.stateDir, id);
  clearPause(config.paths.stateDir, state.storyKey);
  if (state.batchKeys && state.batchKeys.length > 1) clearPause(config.paths.stateDir, state.batchKeys.join("+"));
  const accepted = await acceptRuns(runOptions);
  return { accepted: true, id: accepted.ids[0], ids: accepted.ids, command: agentCommand(runOptions), notesChanged: Boolean(added), stepsChanged: Boolean(steps) };
}

/**
 * Says on each story of a run what the data protection did for it: how many sensitive items were masked before reaching the AI, by kind, and what could
 * not be checked. Posted when the run ends, again only if there is something new to say, and only with counts. See platform/privacy.
 */
async function postProtection(unit: CliOptions) {
  if (!config.privacy.reportInTracker || unit.tracker === "off") return;
  if (resolveWorkflow(config.workflowConfig, unit.only, unit.skip, { enables: unit.enable }).tracker_comments === false) return;
  const record = privacy.get(unit.storyKey);
  if (!record) return;
  const signature = protectionSignature(record);
  if (record.postedSignature === signature) return;
  const comment = protectionComment(record, config.product.name, config.notifications.consoleUrl);
  for (const key of unit.storyKeys) {
    let app;
    try {
      app = applicationByProject(config.applications.filter((item) => item.enabled), key);
    } catch {
      continue;
    }
    await postComment(trackerForApplication(config.tracker, app, runtime.tracker), key, comment).catch((error) => console.error(`Could not post the data protection report on ${key}:`, error instanceof Error ? error.message : String(error)));
  }
  privacy.markPosted(unit.storyKey, signature);
}

/** Starts one run, or one run per story when they were asked to run at the same time. */
async function acceptRuns(input: CliOptions, source: { fromIntake?: boolean } = {}) {
  input.account = accountForRun(config, input);
  const options: CliOptions = { ...input, source: input.source ?? (source.fromIntake ? "intake" : "console") };
  const asked = options.order === "parallel" && options.prMode === "separate" && options.storyKeys.length > 1;
  // Several keys started together are separate tasks, each with its own progress and its own turn in the queue, whenever that is safe (reading
  // and planning, or an application with a worktree per run). Otherwise they stay one run that goes through them in turn.
  const parallel = asked || (await canRunSeparately(options, depsFor(options, () => {})));
  const units = parallel
    ? options.storyKeys.map((key) => ({ ...options, storyKey: key, storyKeys: [key], order: "sequence" as const, branch: undefined, batchKeys: [key] }))
    : [options];
  const ids = units.map((unit) => unit.storyKeys.join("+"));
  const busy = ids.filter((id) => inflight.has(id));
  if (busy.length) {
    const error = new Error(`${busy.join(", ")} is already running`) as Error & { status?: number };
    error.status = 409;
    throw error;
  }
  if (asked) {
    const reason = await parallelBlockReason(options, depsFor(options, () => {}));
    if (reason) throw new Error(reason);
  }
  // Built before the caller replies, so a missing API key is a 400 rather than a failure after the 202.
  const outcomes: Array<Promise<RunOutcome>> = [];
  const ready = units.map((unit, index) => ({ unit, id: ids[index], deps: depsFor(unit, (line) => appendLog(ids[index], `${line}\n`)) }));
  for (const item of ready) {
    if (item.unit.startedBy) runOwners.set(item.id, item.unit.startedBy.trim().toLowerCase());
    inflight.add(item.id);
    stops.set(item.id, new RunStop());
    logs.set(item.id, "");
    appendLog(item.id, `${agentCommand(item.unit)}\n`);
    // The run waits for a free agent slot when several are going, and says so in its log; it starts by itself when one frees.
    outcomes.push(
      agentQueue
        .run(
          { id: item.id, kind: "run", title: item.unit.storyKeys.join(", "), ...(item.unit.startedBy ? { owner: item.unit.startedBy } : {}) },
          () => {
            appendLog(item.id, "A slot is free: starting.\n");
            return withRunOutput(
              (text) => appendLog(item.id, text),
              () => runOrchestrator(item.unit, item.deps),
              stops.get(item.id)
            );
          },
          (position) => appendLog(item.id, `Waiting for a free agent slot (${position} ahead in the queue). It starts by itself.\n`)
        )
        .then(
          (result) => outcomeOfRun(result.state),
          (error) => {
            const message = error instanceof Error ? error.message : String(error);
            appendLog(item.id, `\n${message}\n`);
            console.error(item.id, message);
            return outcomeOfError(error);
          }
        )
        .then(async (outcome) => {
          await postProtection(item.unit).catch((error) => console.error(`Data protection report for ${item.id}:`, error instanceof Error ? error.message : String(error)));
          return outcome;
        })
        .finally(() => {
          // A run a person cancelled ends as cancelled, whether it stopped at a stage or its session was interrupted.
          if (stops.get(item.id)?.stopped || cancelRequested(config.paths.stateDir, item.id)) markCancelled(item.id);
          stops.delete(item.id);
          inflight.delete(item.id);
        })
    );
  }
  // A story in the AI flow follows a run an operator started or resumed, so Jira shows it in progress and then done.
  if (intake && !source.fromIntake) units.forEach((unit, index) => void intake.follow(unit.storyKeys, outcomes[index]).catch((error) => console.error("Intake:", error)));
  return { ids, outcomes };
}

/** What the route modules are given. The functions it names are declared below. */
// Refine story from the console. Always available, because the person asks for it; the label path is switched by intake.refine.
const refineJobs = new RefineJobs({
  applicationFor: (key) => {
    try {
      return applicationByProject(config.applications.filter((app) => app.enabled), key);
    } catch {
      return undefined;
    }
  },
  trackerFor: (app) => trackerForApplication(config.tracker, app, runtime.tracker),
  refine: (app, story) => agentQueue.run({ id: `refine:${story.key}`, kind: "refine", title: `Refine ${story.key}` }, () => refineWithRuntime(runtime, app, story, { log: (line) => console.log(line), settled: decisionMemory.settledFor(app.id, story.epicKey) })),
  remember: ({ app, key, epicKey, answers }) => decisionMemory.add(answers.filter((item) => item.answer.trim()).map((item) => ({ applicationId: app.id, epicKey, key, question: item.question, decision: item.answer, how: "author" as const }))),
  productName: config.product.name,
  label: config.intake.refine.label,
  passedLabel: config.intake.refine.passedLabel,
  autoAnswer: config.intake.refine.autoAnswer,
  fieldNames: (app) => (config.intake.fillFields && app.policy?.fields ? [...planFieldNames(app.policy.fields), config.intake.targetBranchField].filter(Boolean) : []),
  fieldPlanFor: (app) => (config.intake.fillFields ? app.policy?.fields : undefined),
  record: recordRefine("console"),
  captureScreens: attachScreensFor,
  assess: (app, kind, text) => ({ score: formatScore(text, readinessPolicy(runtime, app), kind), fieldValues: formatFieldValues(runtime, app, kind, text) }),
  ...(config.intake.refine.needsInfo && config.intake.needsInfoStatus ? { needsInfoStatus: config.intake.needsInfoStatus } : {}),
  log: (line) => console.log(line),
});
const runChats = fileRunChatStore(config.paths.stateDir);
runChats.failInterrupted();
const context: ServerContext = { runChat: { store: runChats, stateFor: (id) => stateForResume(config.paths.stateDir, id), isActive: (id) => inflight.has(id) || runKeys(id).some((key) => activeElsewhere(config.paths.stateDir, key)), restart: async (id, body) => { const accepted = await restartSavedRun(id, body); return { id: accepted.id, command: accepted.command }; } }, roadmaps, epicRuns, sequences, checkRun, uiAudit, uiVerify, designLinks, dataGuide, adhoc, config, runtime, reviews, postingReviews, scenarios, usageReport, usageStore, usageEvents: (from) => usageStore.since(from), principalOf, send, readBody, failureStatus, userSettings, userCredentials, actors, qaRuns, refineJobs, refineHistory, userAlerts, settingsKey, historyDriver: config.history.driver === "off" ? "file" : config.history.driver };

async function handleApi(request: http.IncomingMessage, response: http.ServerResponse, url: URL) {
  // Everything this request does sees only the application the person signed in to (all of them when there is no session application).
  const scoped = { ...config, applications: scopedApplications(config.applications) };
  const scopedContext: ServerContext = { ...context, config: scoped };
  // What was found for a run (its report, documents, evidence and test results) belongs to the run's owner.
  if (request.method === "GET" && ["/api/root-cause", "/api/documents", "/api/evidence", "/api/test-results", "/api/test-results/item"].includes(url.pathname)) {
    const runKey = (url.searchParams.get("key") ?? "").trim();
    if (runKey && /^[A-Za-z0-9_+-]+$/.test(runKey)) assertRunAccess(request, runKey);
  }
  if (request.method === "GET" && url.pathname === "/api/config") {
    send(response, 200, consoleCatalog({ ...runtime, config: scoped }));
    return;
  }
  // The command line and the config files, so a person can run the agent by hand or change a setting before a run.
  if (request.method === "GET" && url.pathname === "/api/reference") {
    send(response, 200, buildReference(config));
    return;
  }
  // Checks typed text for secrets while it is being written, so the warning comes before the run does.
  if (request.method === "POST" && url.pathname === "/api/security/scan") {
    const body = await readBody(request);
    const security = securityFor(scoped.applications, typeof body.application === "string" && body.application ? body.application : undefined);
    const findings = security.secrets === "off" ? [] : scanInput({ texts: [{ where: "the notes", text: String(body.text ?? "").slice(0, 200_000) }] }, security.extraPatterns);
    send(response, 200, { mode: security.secrets, findings });
    return;
  }
  for (const route of [meRoutes, qaRoutes, workspaceRoutes, serviceRoutes, commandRoutes, kafkaRoutes, receiptRoutes, sequenceRoutes, logBugRoutes, branchRoutes, testKitRoutes, timesheetRoutes, traceRoutes, refineRoutes, usageRoutes, scenarioRoutes, prReviewRoutes, runChatRoutes, insightRoutes, adhocRoutes, workRoutes, dataGuideRoutes, privacyRoutes, uiAuditRoutes, uiVerifyRoutes, designRoutes, roadmapRoutes, epicRunRoutes, aboutRoutes, policyRoutes, labelRoutes, stageModelRoutes]) if (await route(scopedContext, request, response, url)) return;
  if (await referenceRoutes({ config: scoped, send, readBody, failureStatus, actor: (item) => principalOf(item).id }, request, response, url)) return;
  if (await epicRoutes({ config: scoped, runtime, send, readBody, failureStatus, actor: (item) => principalOf(item).id, canSee: (item, owner) => visibleTo(principalOf(item), owner), afterPublish: (applicationId, epicKey) => void roadmaps.publishIfNew(applicationId, epicKey).catch((error) => console.log(`Roadmap ${epicKey}: ${error instanceof Error ? error.message : String(error)}`)) }, request, response, url)) return;
  if (request.method === "GET" && url.pathname === "/api/me") {
    const me = principalOf(request);
    send(response, 200, { id: me.id, name: me.name, via: me.via, admin: me.admin, sso: auth.enabled, applicationId: me.applicationId ?? "" });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/intake") {
    const { triggerStatus, pollSeconds, maxParallel } = config.intake;
    send(response, 200, { enabled: Boolean(intake), triggerStatus, pollSeconds, maxParallel, ...(intake?.snapshot() ?? { queued: [], running: 0, handled: [] }) });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/stories") {
    send(response, 200, {
      stories: listWrittenStories(config.paths).map((story) => ({
        id: story.id,
        summary: story.summary,
        applicationId: story.applicationId,
        projectKey: story.projectKey,
        publishedKey: story.publishedKey ?? "",
        updatedAt: story.updatedAt,
      })),
    });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/runs") {
    const me = principalOf(request);
    const runs = listRunStates(config.paths.stateDir).filter((run) => visibleTo(me, run.owner));
    // A run started from a terminal is not in this server's memory, but it is going: without it here the console would call it stuck.
    const elsewhere = runs.filter((run) => run.activePhase && !inflight.has(run.storyKey) && activeElsewhere(config.paths.stateDir, run.storyKey)).map((run) => run.storyKey);
    send(response, 200, { runs, active: [...inflight, ...elsewhere].filter((key) => runs.some((run) => run.storyKey === key) || visibleTo(me, runOwners.get(key))) });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/history") {
    const key = url.searchParams.get("key") ?? "";
    if (key && !/^[A-Za-z0-9_+-]+$/.test(key)) throw new Error("Pass the run key, such as ?key=PROJ-123.");
    const limit = Number(url.searchParams.get("limit")) || 50;
    send(response, 200, {
      driver: history?.driver ?? "off",
      runs: history ? await history.list({ runKey: key || undefined, limit, owner: ownerFilter(principalOf(request)) }) : [],
    });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/runs/events") {
    // key is the saved run's key: a story key, or keys joined with "+" for one shared pull request.
    const key = url.searchParams.get("key") ?? "";
    if (!/^[A-Za-z0-9_+-]+$/.test(key)) throw new Error("Pass the run key, such as ?key=PROJ-123.");
    assertRunAccess(request, key);
    send(response, 200, readRunEvents(config.paths.stateDir, key, Number(url.searchParams.get("after")) || 0));
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/runs/log") {
    const logId = url.searchParams.get("id") ?? "";
    if (logId) assertRunAccess(request, logId);
    send(response, 200, { log: logs.get(logId) ?? "" });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/attachments") {
    const header = request.headers["x-file-name"];
    const name = decodeURIComponent(String(Array.isArray(header) ? header[0] : header ?? "")).trim();
    if (!name) throw new Error("Send the file name in the X-File-Name header.");
    const saved = saveAttachment(config.paths.outputs.attachments, name, await readRaw(request, maxAttachmentBytes));
    // A warning, not a refusal: the person may remove the file, and the run is checked again when it starts.
    const security = securityFor(scoped.applications);
    const findings = security.secrets === "off" ? [] : scanInput({ files: [saved.path] }, security.extraPatterns);
    send(response, 201, { id: saved.id, name: saved.name, size: saved.size, type: saved.type, findings });
    return;
  }
  if (request.method === "DELETE" && url.pathname === "/api/attachments") {
    send(response, 200, { deleted: deleteAttachment(config.paths.outputs.attachments, url.searchParams.get("id") ?? "") });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/logs") {
    const applicationId = url.searchParams.get("app")?.trim() ?? "";
    if (!applicationId) throw new Error("Choose an application.");
    const view = url.searchParams.get("view")?.trim() || "all";
    if (!(logViews as readonly string[]).includes(view)) throw new Error(`Unknown view "${view}". Use ${logViews.join(", ")}.`);
    const minutes = assertLookback(Number(url.searchParams.get("minutes")) || 60);
    const environment = assertEnvironment(url.searchParams.get("env")?.trim() || "dev");
    const groups = (url.searchParams.get("groups") ?? "").split(",").map((item) => item.trim()).filter(Boolean);
    const text = (url.searchParams.get("q") ?? "").trim().slice(0, 8000);
    const services = [...new Set([...(url.searchParams.get("services") ?? "").split(","), ...(url.searchParams.get("service") ?? "").split(",")].map((item) => item.trim()).filter(Boolean))].slice(0, 12);
    const codes = [...new Set((url.searchParams.get("codes") ?? url.searchParams.get("code") ?? "").split(/[,\s]+/).map((item) => item.trim()).filter(Boolean))].slice(0, 8);
    send(response, 200, await investigateLogs(config, applicationId, { environment, view: view as LogView, text, minutes, groups, services, codes }));
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/files") {
    const app = scoped.applications.find((item) => item.id === url.searchParams.get("app")) ?? scoped.applications.find((item) => item.enabled);
    if (!app) throw new Error("No application is enabled.");
    const limit = Math.min(Number(url.searchParams.get("limit")) || 30, 100);
    send(response, 200, { application: app.id, ...searchRepositoryFiles(app, config.paths.workspaceRoot, url.searchParams.get("q") ?? "", limit) });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/preview") {
    const options = bindStoryKey(optionsFromRequest(await readBody(request), runtime), config.paths);
    send(response, 200, { command: agentCommand(options), storyKeys: options.storyKeys, contextKeys: options.contextKeys });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/runs/pause") {
    const id = String((await readBody(request)).id ?? "").trim();
    if (!id) throw new Error("Pass the run id.");
    assertRunAccess(request, id);
    // A run still waiting for a slot has nothing to pause: it is taken out of the line, and can be started again.
    if (agentQueue.cancel(id)) return send(response, 202, { paused: true, id, queued: true });
    if (!inflight.has(id)) {
      // Started from a terminal: that process reads the flag before its next stage.
      if (!runKeys(id).some((key) => activeElsewhere(config.paths.stateDir, key))) throw new Error(`${id} is not running. A paused or failed run can be resumed instead.`);
      requestPause(config.paths.stateDir, id);
      send(response, 202, { paused: true, id, external: true });
      return;
    }
    requestPause(config.paths.stateDir, id);
    send(response, 202, { paused: true, id });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/runs/cancel") {
    const id = String((await readBody(request)).id ?? "").trim();
    if (!id) throw new Error("Pass the run id.");
    assertRunAccess(request, id);
    if (agentQueue.cancel(id)) return send(response, 202, { cancelled: true, id, queued: true });
    const stop = stops.get(id);
    if (!inflight.has(id) || !stop) {
      // Started from a terminal: the server cannot interrupt its session, but that process reads the flag before its next stage.
      if (!inflight.has(id) && runKeys(id).some((key) => activeElsewhere(config.paths.stateDir, key))) {
        requestCancel(config.paths.stateDir, id);
        send(response, 202, { cancelled: true, id, external: true });
        return;
      }
      throw new Error(`${id} is not running. Delete it instead to remove it.`);
    }
    requestCancel(config.paths.stateDir, id);
    stop.trigger();
    send(response, 202, { cancelled: true, id });
    return;
  }
  if (request.method === "DELETE" && url.pathname === "/api/runs") {
    const id = String(url.searchParams.get("id") ?? "").trim();
    if (!id) throw new Error("Pass the run id.");
    assertRunAccess(request, id);
    if (inflight.has(id)) throw Object.assign(new Error(`${id} is still running. Cancel it first, then delete it.`), { status: 409 });
    const keys = [...new Set([id, ...id.split("+")])];
    if (!keys.some((key) => loadState(config.paths.stateDir, key))) throw Object.assign(new Error(`There is no saved run for ${id}.`), { status: 404 });
    for (const key of keys) fs.rmSync(statePath(config.paths.stateDir, key), { force: true });
    clearPause(config.paths.stateDir, id);
    clearCancel(config.paths.stateDir, id);
    logs.delete(id);
    send(response, 200, { deleted: true, id });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/runs/resume") {
    const body = await readBody(request);
    const id = String(body.id ?? "").trim();
    if (!id) throw new Error("Pass the run id.");
    assertRunAccess(request, id);
    send(response, 202, await resumeSavedRun(id, body));
    return;
  }
  // Stops what is going right now (the agent session is interrupted in the middle of its stage) and continues the same run with the
  // context the person adds, from the stage that was interrupted. Finished stages stay done. A run that is not going is just resumed.
  if (request.method === "POST" && url.pathname === "/api/runs/restart") {
    const body = await readBody(request);
    const id = String(body.id ?? "").trim();
    if (!id) throw new Error("Pass the run id.");
    assertRunAccess(request, id);
    send(response, 202, await restartSavedRun(id, body));
    return;
  }
  // Runs to start later. The body is the same request POST /api/runs takes, plus "at" (an ISO time).
  if (request.method === "GET" && url.pathname === "/api/schedules") {
    const me = principalOf(request);
    // Cut to the person's own before the limit, so other people's schedules cannot push theirs out of the page.
    send(response, 200, { schedules: sortSchedules(loadSchedules(config.paths.stateDir).filter((item) => visibleTo(me, item.owner))).slice(0, 100).map(publicSchedule), now: new Date().toISOString() });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/schedules") {
    const { at, kind: askedKind, ...asked } = await readBody(request);
    const runAt = parseRunAt(at);
    const kind = String(askedKind ?? "story") as ScheduleKind;
    if (!scheduleKinds.includes(kind)) throw new Error(`Schedule a story, a bug to investigate or resolve, or a pull request to review. "${kind}" is not one of those.`);
    // Checked now, so a mistake shows when it is scheduled and not when it was due.
    if (kind === "review") {
      const ref = String(asked.ref ?? "").trim();
      const target = parsePullRequestReference(ref, scoped.applications.filter((app) => app.enabled), typeof asked.applicationId === "string" && asked.applicationId ? asked.applicationId : undefined);
      reviewAgent(runtime);
      const schedule = addSchedule(config.paths.stateDir, { owner: principalOf(request).id, runAt, kind, body: { ref, ...(typeof asked.applicationId === "string" && asked.applicationId ? { applicationId: asked.applicationId } : {}) }, keys: [`${target.repository}#${target.id}`] });
      console.log(`Scheduled a review of ${target.repository}#${target.id} for ${runAt}.`);
      send(response, 201, publicSchedule(schedule));
      return;
    }
    // A bug is a story key with a different kind of run: investigate to find the cause, or resolve to find it and fix it.
    const body = kind === "investigate" ? { ...asked, only: "investigate-bug" } : kind === "resolve" ? { ...asked, only: "resolve-bug" } : asked;
    const options = bindStoryKey(optionsFromRequest(body, runtime), config.paths);
    if (options.writeStory || options.fromStory) throw new Error("Only stories and bugs that already exist in the tracker can be scheduled.");
    guardRunInput(body, options);
    const schedule = addSchedule(config.paths.stateDir, { owner: principalOf(request).id, runAt, kind, body, keys: options.storyKeys });
    console.log(`Scheduled ${kind === "story" ? "" : `${kind} of `}${options.storyKeys.join(", ")} for ${runAt}.`);
    send(response, 201, publicSchedule(schedule));
    return;
  }
  if (request.method === "DELETE" && url.pathname === "/api/schedules") {
    const scheduleId = url.searchParams.get("id") ?? "";
    const found = loadSchedules(config.paths.stateDir).find((item) => item.id === scheduleId);
    if (found) assertVisible(principalOf(request), found.owner, "scheduled run");
    const cancelled = cancelSchedule(config.paths.stateDir, scheduleId);
    if (!cancelled) {
      send(response, 404, { error: "No such scheduled run" });
      return;
    }
    send(response, 200, publicSchedule(cancelled));
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/runs") {
    const body = await readBody(request);
    const options = bindStoryKey(optionsFromRequest(body, runtime), config.paths);
    refuseOtherApplication(options.storyKeys);
    options.account = accountForRun(config, options);
    guardRunInput(body, options);
    await guardUsage(body, options.account);
    options.startedBy = principalOf(request).id;
    console.log(`${options.storyKeys.join(", ")} started by ${options.startedBy}.`);
    const accepted = await acceptRuns(options);
    send(response, 202, {
      accepted: true,
      id: accepted.ids[0],
      ids: accepted.ids,
      command: agentCommand(options),
      storyKeys: options.storyKeys,
      account: resolveAccount(config, options.account).id,
    });
    return;
  }
  send(response, 404, { error: "Not found" });
}

/** A story of another application cannot be started from a session signed in to one: sign out and choose that application. */
function refuseOtherApplication(keys: string[]) {
  const chosen = scopedApplicationId();
  if (!chosen) return;
  for (const key of keys) {
    let owner: { id: string; name: string } | undefined;
    try {
      owner = applicationByProject(config.applications.filter((app) => app.enabled), key);
    } catch {
      continue;
    }
    if (owner && owner.id !== chosen) {
      const current = config.applications.find((app) => app.id === chosen)?.name ?? chosen;
      throw Object.assign(new Error(`${key} belongs to ${owner.name}, and you are signed in to ${current}. Sign out and choose ${owner.name} to work on it.`), { status: 403 });
    }
  }
}

function serveUi(response: http.ServerResponse, pathname: string) {
  if (!fs.existsSync(uiRoot)) return false;
  const relative = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const requested = path.resolve(uiRoot, relative);
  const file = isInside(requested) && fs.existsSync(requested) && fs.statSync(requested).isFile() ? requested : path.join(uiRoot, "index.html");
  if (!isInside(file) || !fs.existsSync(file)) return false;
  const types: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".svg": "image/svg+xml",
  };
  response.writeHead(200, { "Content-Type": types[path.extname(file)] ?? "application/octet-stream" });
  fs.createReadStream(file).pipe(response);
  return true;
}

function isInside(file: string) {
  const relative = path.relative(uiRoot, file);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
