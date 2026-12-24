import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { reviewAgent } from "../../../runtime.js";
import { addGuidance, describeStatus, discussRun, maxMessageFiles, noteFrom } from "../../../features/run-chat/chat.js";
import type { ApplyKind } from "../../../features/run-chat/store.js";
import { attachmentPath, mediaType } from "../../../pipeline/core/run-context.js";
import { saveState } from "../../../pipeline/core/state.js";
import { scanInput, secretsVerdict } from "../../../platform/security/enforce.js";
import { describeFindings } from "../../../platform/security/secrets.js";
import { securityFor } from "../../../platform/security/settings.js";
import type { ServerContext } from "./context.js";
import { assertVisible } from "../../../platform/auth/access.js";

const kinds: ApplyKind[] = ["guidance", "plan", "development"];

/** Talking a story, task or bug through with the agent: before it is built, while it is built, and after. */
export async function runChatRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const { config, runtime, send, readBody, principalOf, runChat } = ctx;
  if (!runChat || !url.pathname.startsWith("/api/run-chat")) return false;
  const stateOf = (id: string) => {
    const state = runChat.stateFor(id);
    if (!state) throw Object.assign(new Error(`There is no saved run for ${id}.`), { status: 404 });
    // Talking a run through is for whoever started it (and administrators).
    assertVisible(ctx.principalOf(request), state.launch?.startedBy, "run");
    return state;
  };

  if (request.method === "GET" && url.pathname === "/api/run-chat") {
    const id = url.searchParams.get("id") ?? "";
    const state = stateOf(id);
    const planned = state.plannedPhases ?? [];
    send(response, 200, {
      messages: runChat.store.get(state.storyKey).messages,
      status: describeStatus(state),
      waitingForApproval: Boolean(state.pendingGate),
      gate: state.pendingGate ?? null,
      active: runChat.isActive(id),
      // What a change can do here, so the console only offers what will work.
      canRevisePlan: planned.includes("impact_analysis") && !state.merges?.length && !state.deployments?.length,
      canChangeCode: planned.includes("development") && !state.merges?.length && !state.deployments?.length,
      laterStagesRerun: state.completedPhases.some((phase) => ["developer_testing", "integration_testing", "pull_request"].includes(phase)),
    });
    return true;
  }

  if (request.method === "POST" && url.pathname === "/api/run-chat/send") {
    const body = await readBody(request);
    const state = stateOf(String(body.id ?? ""));
    const ids = Array.isArray(body.attachments) ? body.attachments.map(String) : [];
    if (ids.length > maxMessageFiles) throw Object.assign(new Error(`Attach at most ${maxMessageFiles} files.`), { status: 400 });
    const files = ids.map((attachment) => {
      const file = attachmentPath(config.paths.outputs.attachments, attachment);
      if (!file) throw Object.assign(new Error("An attached file is no longer available. Attach it again."), { status: 400 });
      return { name: path.basename(file), type: mediaType(file), size: fs.statSync(file).size, path: file };
    });
    const text = String(body.text ?? "");
    const app = config.applications.find((item) => item.id === state.applicationId);
    const security = securityFor(config.applications, app?.id);
    if (security.secrets !== "off") {
      const findings = scanInput({ texts: [{ where: "the message", text }], files: files.map((file) => file.path) }, security.extraPatterns);
      const verdict = secretsVerdict(findings, security.secrets, body.acknowledgeSecrets === true);
      if (verdict.status !== "clear") {
        const what = describeFindings(findings);
        throw Object.assign(new Error(verdict.status === "blocked" ? `The message or a file looks like it contains ${what}. This application's policy does not allow sending it. Remove it first.` : `The message or a file looks like it contains ${what}. Remove it, or confirm to send it anyway.`), { status: verdict.status === "blocked" ? 422 : 409, payload: { needsConfirmation: verdict.status === "confirm", blocked: verdict.status === "blocked", findings: verdict.findings } });
      }
    }
    // Built before the reply, so a missing credential is a 400.
    const agent = reviewAgent(runtime, state.launch?.account);
    const sent = discussRun({ config, agent, store: runChat.store, filesDir: path.join(config.paths.stateDir, "run-chat-files"), log: (line) => console.log(line) }, state, { text, files, by: principalOf(request).id });
    send(response, 202, { id: sent.id });
    return true;
  }

  // Sends a message on: keeps it as guidance, or sends the run back to the plan or to the development with it.
  if (request.method === "POST" && url.pathname === "/api/run-chat/apply") {
    const body = await readBody(request);
    const id = String(body.id ?? "");
    const state = stateOf(id);
    const kind = String(body.kind ?? "") as ApplyKind;
    if (!kinds.includes(kind)) throw Object.assign(new Error(`Apply as ${kinds.join(", ")}.`), { status: 400 });
    const chat = runChat.store.get(state.storyKey);
    const message = chat.messages.find((item) => item.id === String(body.messageId ?? ""));
    if (!message) throw Object.assign(new Error("There is no such message."), { status: 404 });
    const note = noteFrom(message, kind, body.includeAnswer === true);
    const by = principalOf(request).id;
    const mark = () => {
      const latest = runChat.store.get(state.storyKey);
      const mine = latest.messages.find((item) => item.id === message.id);
      if (mine) (mine.applied ??= []).push({ at: new Date().toISOString(), by, kind });
      runChat.store.save(state.storyKey, latest);
    };
    if (kind === "guidance") {
      if (runChat.isActive(id)) throw Object.assign(new Error("The run is working right now. Pause it first, or send this as a change to the plan or the code, which stops the stage and continues with it."), { status: 409 });
      addGuidance(state, note);
      saveState(config.paths.stateDir, state);
      mark();
      send(response, 200, { applied: kind, resumed: false });
      return true;
    }
    const started = await runChat.restart(id, { notes: note, notesMode: "append", rewindTo: kind === "plan" ? "impact_analysis" : "development", acknowledgeSecrets: body.acknowledgeSecrets === true });
    mark();
    send(response, 202, { applied: kind, resumed: true, ...started });
    return true;
  }
  return false;
}
