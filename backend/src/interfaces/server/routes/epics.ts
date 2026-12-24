import type http from "node:http";

import { applicationById } from "../../../platform/config/index.js";
import type { AgentConfig } from "../../../platform/config/index.js";
import { attachmentPath } from "../../../pipeline/core/run-context.js";
import { defaultEpics } from "../../../platform/policy/epics.js";
import type { Runtime } from "../../../runtime.js";
import { scanInput, secretsVerdict } from "../../../platform/security/enforce.js";
import { describeFindings } from "../../../platform/security/secrets.js";
import { securityFor } from "../../../platform/security/settings.js";
import { trackerForApplication } from "../../../connectors/trackers/index.js";

import { failStalePlanning } from "../../../features/epics/store.js";
import { labelsFor, publishDraft } from "../../../features/epics/publish.js";
import { startPlan } from "../../../features/epics/service.js";

interface Helpers {
  config: AgentConfig;
  runtime: Runtime;
  send: (response: http.ServerResponse, status: number, payload: unknown) => void;
  readBody: (request: http.IncomingMessage) => Promise<Record<string, unknown>>;
  failureStatus: (error: unknown) => number;
  /** Who made the request: a sign-in email, "token", or "console". */
  actor: (request: http.IncomingMessage) => string;
  /** Whether the caller may see a draft made by this person: their own, or any if they are an administrator. */
  canSee: (request: http.IncomingMessage, owner?: string) => boolean;
  /** Called once the stories of a draft are in the tracker, so the epic's roadmap can be made. */
  afterPublish?: (applicationId: string, epicKey: string) => void;
}

const issueKey = /^[A-Za-z][A-Za-z0-9_]*-\d+$/;

/** The routes under /api/epics. Returns false for a path that is not one of them. */
export async function epicRoutes(helpers: Helpers, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/epics")) return false;
  const { config, runtime, send, readBody, failureStatus, actor, canSee, afterPublish } = helpers;
  const store = runtime.drafts;
  try {
    if (!store) throw new Error("Epic drafts are not open. Restart the agent server.");
    const appFor = (id: unknown) => applicationById(config.applications, String(id ?? ""));
    const trackerFor = (app: ReturnType<typeof appFor>) => trackerForApplication(config.tracker, app, runtime.tracker);

    // Epics the stories can go in, and this application's rules for creating them.
    if (request.method === "GET" && url.pathname === "/api/epics") {
      const app = appFor(url.searchParams.get("app"));
      const policy = app.policy?.epics ?? defaultEpics;
      const tracker = trackerFor(app);
      const epics = tracker.findEpics ? await tracker.findEpics(app.projects[0], url.searchParams.get("q") ?? "", 40) : [];
      send(response, 200, { application: app.id, projectKey: app.projects[0], supported: Boolean(tracker.findEpics), labels: policy.labels, targetBranch: policy.targetBranch ?? "", maxStories: policy.maxStories, epics: epics.map((epic) => ({ ...epic, url: tracker.browseUrl(epic.key) })) });
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/epics") {
      const body = await readBody(request);
      const app = appFor(body.app);
      const policy = app.policy?.epics ?? defaultEpics;
      const summary = String(body.summary ?? "").trim();
      if (!summary) throw new Error("Give the epic a name.");
      const tracker = trackerFor(app);
      const made = await tracker.createIssue(app.projects[0], summary, String(body.description ?? "").trim() || summary, ["Epic"], { markdown: true, epic: true, labels: labelsFor(policy, Array.isArray(body.labels) ? body.labels.map(String) : []) });
      send(response, 201, { key: made.key, summary, url: tracker.browseUrl(made.key) });
      return true;
    }
    // Everything under an epic, for tracking it and, when a pilot is over, for knowing what to remove.
    if (request.method === "GET" && url.pathname === "/api/epics/children") {
      const app = appFor(url.searchParams.get("app"));
      const key = url.searchParams.get("key") ?? "";
      if (!issueKey.test(key)) throw new Error("Pass the epic key, such as ?key=PROJ-12.");
      const tracker = trackerFor(app);
      if (!tracker.listChildren) throw new Error(`${tracker.label} cannot list what is under an epic.`);
      const children = await tracker.listChildren(key);
      send(response, 200, { key, url: tracker.browseUrl(key), children: children.map((child) => ({ ...child, url: tracker.browseUrl(child.key) })) });
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/epics/drafts") {
      await failStalePlanning(store);
      send(response, 200, {
        drafts: (await store.list(200)).filter((draft) => canSee(request, draft.createdBy)).slice(0, 50).map((draft) => ({ id: draft.id, applicationId: draft.applicationId, status: draft.status, source: draft.source.name, epicKey: draft.epic?.key ?? draft.epicKey ?? "", stories: draft.plan?.stories.length ?? 0, created: Object.keys(draft.created).length, error: draft.error ?? "", createdAt: draft.createdAt })),
      });
      return true;
    }
    if (request.method === "GET" && url.pathname === "/api/epics/drafts/get") {
      await failStalePlanning(store);
      const draft = await store.get(url.searchParams.get("id") ?? "");
      // A draft belongs to whoever planned it; for anyone else it does not exist.
      if (!draft || !canSee(request, draft.createdBy)) throw Object.assign(new Error("There is no such draft."), { status: 404 });
      const app = config.applications.find((item) => item.id === draft.applicationId);
      const tracker = app ? trackerFor(app) : undefined;
      send(response, 200, { ...draft, urls: Object.fromEntries(Object.values(draft.created).map((key) => [key, tracker?.browseUrl(key) ?? ""])), epicUrl: draft.epic && tracker ? tracker.browseUrl(draft.epic.key) : "" });
      return true;
    }
    // Reads the document and plans the stories. It returns at once; the page polls the draft until it is ready.
    if (request.method === "POST" && url.pathname === "/api/epics/plan") {
      const body = await readBody(request);
      const app = appFor(body.app);
      const text = String(body.text ?? "");
      const attachmentId = String(body.attachmentId ?? "").trim();
      const file = attachmentId ? attachmentPath(config.paths.outputs.attachments, attachmentId) : undefined;
      if (attachmentId && !file) throw new Error("That upload is no longer there. Upload the document again.");
      if (!file && !text.trim()) throw new Error("Upload a document or paste the requirement.");
      const epicKey = String(body.epicKey ?? "").trim();
      if (epicKey && !issueKey.test(epicKey)) throw new Error(`"${epicKey}" is not an epic key.`);
      // Anything given to the agent is sent to the model provider, so it is checked for secrets like any other run input.
      const security = securityFor(config.applications, app.id);
      if (security.secrets !== "off") {
        const findings = scanInput({ texts: [{ where: "the requirement", text }, { where: "the guidance", text: String(body.guidance ?? "") }], files: file ? [file] : [] }, security.extraPatterns);
        const verdict = secretsVerdict(findings, security.secrets, body.acknowledgeSecrets === true);
        if (verdict.status !== "clear") {
          const what = describeFindings(findings);
          throw Object.assign(
            new Error(verdict.status === "blocked" ? `This looks like it contains ${what}. This application's policy does not allow sending it to the agent. Remove it, and rotate it if it was ever real.` : `This looks like it contains ${what}. Anything you give the agent is sent to the model provider. Remove it, or confirm to send it anyway.`),
            { status: verdict.status === "blocked" ? 422 : 409, payload: { needsConfirmation: verdict.status === "confirm", blocked: verdict.status === "blocked", findings: verdict.findings } }
          );
        }
      }
      const name = String(body.name ?? "").trim() || (file ? file.split("/").pop()! : "Pasted requirement");
      const { draft } = await startPlan(runtime, store, { application: app, ...(file ? { file } : { text }), name, guidance: String(body.guidance ?? ""), epicKey: epicKey || undefined, createdBy: actor(request), account: String(body.account ?? "").trim() || undefined, log: (line) => console.log(`[epic plan] ${line}`) });
      send(response, 202, { id: draft.id, status: draft.status });
      return true;
    }
    // Creates the epic (if asked) and the chosen stories under it. Safe to run again after a failure.
    if (request.method === "POST" && url.pathname === "/api/epics/publish") {
      const body = await readBody(request);
      const id = String(body.id ?? "");
      // One person at a time, across every server: the claim is in the shared store.
      const owner = `${process.pid}-${Math.random().toString(36).slice(2)}`;
      const existing = await store.get(id);
      if (!existing || !canSee(request, existing.createdBy)) throw Object.assign(new Error("There is no such draft."), { status: 404 });
      if (!(await store.claim(id, owner))) throw Object.assign(new Error("Someone is already publishing this draft."), { status: 409 });
      try {
        // Read after the claim, so what was made by the person before is seen.
        const draft = await store.get(id);
        if (!draft) throw Object.assign(new Error("There is no such draft."), { status: 404 });
        if (draft.status === "planning") throw Object.assign(new Error("The plan is not ready yet."), { status: 409 });
        const app = appFor(draft.applicationId);
        const newEpic = body.newEpic as { summary?: unknown; description?: unknown } | undefined;
        const tracker = trackerFor(app);
        if (!draft.publishedBy) draft.publishedBy = actor(request);
        const result = await publishDraft(
          { tracker, policy: app.policy?.epics ?? defaultEpics, store, log: (line) => console.log(`[epic publish] ${line}`) },
          draft,
          {
            epicKey: String(body.epicKey ?? "").trim() || undefined,
            ...(newEpic ? { newEpic: { summary: String(newEpic.summary ?? ""), description: String(newEpic.description ?? "") } } : {}),
            refs: Array.isArray(body.refs) ? body.refs.map(String) : undefined,
            labels: Array.isArray(body.labels) ? body.labels.map(String) : undefined,
          }
        );
        if (result.created.length > 0) afterPublish?.(app.id, result.epic.key);
        send(response, 200, { ...result, epicUrl: tracker.browseUrl(result.epic.key), created: result.created.map((item) => ({ ...item, url: tracker.browseUrl(item.key) })) });
      } finally {
        await store.release(id, owner);
      }
      return true;
    }
    return false;
  } catch (error) {
    const payload = error && typeof error === "object" && "payload" in error ? (error as { payload: Record<string, unknown> }).payload : {};
    send(response, failureStatus(error), { error: error instanceof Error ? error.message : "Bad request", ...payload });
    return true;
  }
}
