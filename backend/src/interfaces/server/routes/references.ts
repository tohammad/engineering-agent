import fs from "node:fs";
import type http from "node:http";
import path from "node:path";

import { applicationById } from "../../../platform/config/index.js";
import type { AgentConfig } from "../../../platform/config/index.js";
import { attachmentPath, saveAttachment } from "../../../pipeline/core/run-context.js";
import { loadDesignSystem } from "../../../pipeline/design/index.js";
import { fetchReference } from "../../../features/references/fetch.js";
import { listReferences, referenceFile, referencesProblem, saveReference } from "../../../features/references/library.js";
import { scanInput } from "../../../platform/security/enforce.js";
import { securityFor } from "../../../platform/security/settings.js";

interface Helpers {
  config: AgentConfig;
  send: (response: http.ServerResponse, status: number, payload: unknown) => void;
  readBody: (request: http.IncomingMessage) => Promise<Record<string, unknown>>;
  failureStatus: (error: unknown) => number;
  actor: (request: http.IncomingMessage) => string;
}

/**
 * The routes under /api/references: what an application keeps for its stories (a design system, a library of reference
 * files), and the ways to put a reference on a story: from the library, from a public link, or saved to the library.
 * Whatever is added becomes an ordinary attachment, so it is read, converted and shown to the agent like an upload.
 */
export async function referenceRoutes(helpers: Helpers, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  if (!url.pathname.startsWith("/api/references")) return false;
  const { config, send, readBody, failureStatus, actor } = helpers;
  try {
    const appFor = (id: unknown) => applicationById(config.applications, String(id ?? ""));
    const attachments = config.paths.outputs.attachments;
    /** What the console needs to show a file that was just added as an attachment. A secret in it is a warning, as for an upload. */
    const asAttachment = (name: string, data: Buffer, extra: Record<string, unknown> = {}) => {
      const saved = saveAttachment(attachments, name, data);
      const security = securityFor(config.applications);
      const findings = security.secrets === "off" ? [] : scanInput({ files: [saved.path] }, security.extraPatterns);
      return { id: saved.id, name: saved.name, size: saved.size, type: saved.type, findings, ...extra };
    };

    if (request.method === "GET" && url.pathname === "/api/references") {
      const app = appFor(url.searchParams.get("app"));
      const design = loadDesignSystem(app);
      send(response, 200, {
        application: app.id,
        design: design ? { name: design.name, files: design.files.map((file) => ({ name: path.basename(file.path), bytes: file.bytes })) } : null,
        references: listReferences(app),
        canSave: Boolean(app.dir),
        ...(referencesProblem(app) ? { warning: referencesProblem(app) } : {}),
      });
      return true;
    }
    // A library file becomes an attachment of the story being written.
    if (request.method === "POST" && url.pathname === "/api/references/attach") {
      const body = await readBody(request);
      const app = appFor(body.app);
      const file = referenceFile(app, String(body.name ?? ""));
      if (!file) throw Object.assign(new Error("That file is not in this application's reference library."), { status: 404 });
      send(response, 201, asAttachment(path.basename(file), fs.readFileSync(file), { fromLibrary: true }));
      return true;
    }
    // A public link becomes an attachment. Links that need a login are refused with what to do instead.
    if (request.method === "POST" && url.pathname === "/api/references/fetch") {
      const body = await readBody(request);
      const link = String(body.url ?? "").trim();
      if (!link) throw new Error("Paste a link.");
      const fetched = await fetchReference(link);
      console.log(`[reference] ${actor(request)} fetched ${fetched.url} (${fetched.data.length} bytes)`);
      send(response, 201, asAttachment(fetched.name, fetched.data, { url: fetched.url }));
      return true;
    }
    // An attachment is kept in the library, so the next story can pick it.
    if (request.method === "POST" && url.pathname === "/api/references/save") {
      const body = await readBody(request);
      const app = appFor(body.app);
      const file = attachmentPath(attachments, String(body.attachmentId ?? ""));
      if (!file) throw Object.assign(new Error("That upload is no longer there. Upload it again."), { status: 404 });
      const item = saveReference(app, path.basename(file), fs.readFileSync(file), { title: String(body.title ?? ""), description: String(body.description ?? "") });
      console.log(`[reference] ${actor(request)} added ${item.name} to the ${app.id} library`);
      send(response, 201, item);
      return true;
    }
    return false;
  } catch (error) {
    send(response, failureStatus(error), { error: error instanceof Error ? error.message : "Bad request" });
    return true;
  }
}
