import type http from "node:http";

import { RateLimiter } from "../../../platform/security/ratelimit.js";
import { checkCredential } from "../../../platform/usercredentials/check.js";
import { openCredential, publicCredentials, recordCheck, saveCredential } from "../../../platform/usercredentials/service.js";
import { isCredentialService } from "../../../platform/usercredentials/types.js";
import { publicAlerts, saveAlerts } from "../../../platform/usersettings/service.js";
import { setupStatus } from "../setup-status.js";
import type { ServerContext } from "./context.js";

/**
 * A signed-in person's own settings, and what is set up on the installation. Everyone can read and change only their own
 * alerts (the identity comes from their sign-in, never from the request), and the setup list shows whether things are set, never values.
 */
// Trying a key calls another company's service, so one person can only try so often.
const checks = new RateLimiter(10, 60_000);

export async function meRoutes(ctx: ServerContext, request: http.IncomingMessage, response: http.ServerResponse, url: URL): Promise<boolean> {
  const { config, send, readBody, principalOf, userSettings, userAlerts, settingsKey } = ctx;
  if (request.method === "GET" && url.pathname === "/api/setup/status") {
    const me = principalOf(request);
    const saved = me.via === "sso" ? new Set((await publicCredentials(ctx.userCredentials, me.id)).filter((item) => item.saved).map((item) => item.service)) : undefined;
    send(response, 200, { items: setupStatus(config, process.env, ctx.historyDriver, saved ? { saved } : undefined) });
    return true;
  }
  if (url.pathname.startsWith("/api/me/credentials")) {
    const { userCredentials } = ctx;
    const me = principalOf(request);
    // Keys belong to a person. Without single sign-on everyone is the same "person", so there is nobody to keep a key for.
    const canSave = me.via === "sso" && settingsKey !== null;
    const unavailable = (message: string) => send(response, 409, { error: message });
    if (request.method === "GET" && url.pathname === "/api/me/credentials") {
      send(response, 200, { user: { id: me.id, shared: me.via !== "sso" }, canSave, store: userCredentials.driver, credentials: me.via === "sso" ? await publicCredentials(userCredentials, me.id) : [] });
      return true;
    }
    const service = url.pathname.split("/")[4] ?? "";
    if (!isCredentialService(service)) {
      send(response, 404, { error: "That is not a service you can save a key for." });
      return true;
    }
    if (me.via !== "sso") return unavailable("Keys are kept per person, and this server has no single sign-on, so everyone shares one identity."), true;
    if (request.method === "PUT" && url.pathname === `/api/me/credentials/${service}`) {
      const body = await readBody(request);
      const credential = await saveCredential({ store: userCredentials, key: settingsKey, userId: me.id, service, input: (body.fields ?? {}) as Record<string, unknown> });
      // Names only: never the values.
      ctx.actors.forget(me.id);
      console.log(`${me.id} saved their ${service} key.`);
      send(response, 200, { credential });
      return true;
    }
    if (request.method === "DELETE" && url.pathname === `/api/me/credentials/${service}`) {
      const removed = await userCredentials.remove(me.id, service);
      ctx.actors.forget(me.id);
      if (removed) console.log(`${me.id} removed their ${service} key.`);
      send(response, 200, { removed });
      return true;
    }
    if (request.method === "POST" && url.pathname === `/api/me/credentials/${service}/test`) {
      if (!checks.allow(`${me.id}`)) {
        send(response, 429, { error: "Too many checks. Wait a minute and try again." });
        return true;
      }
      const open = await openCredential(userCredentials, settingsKey, me.id, service);
      if (!open) {
        send(response, 200, { ok: false, message: `No ${service} key is saved yet.` });
        return true;
      }
      const jenkinsBaseUrl = config.applications.map((app) => app.delivery?.deploy?.jenkins?.baseUrl).find(Boolean);
      const result = await checkCredential(open, { jiraBaseUrl: config.tracker.baseUrl ?? "", jiraCloudId: process.env.JIRA_CLOUD_ID, jenkinsBaseUrl });
      if (result.ok !== null) await recordCheck(userCredentials, me.id, service, result.ok);
      send(response, 200, result);
      return true;
    }
    return false;
  }
  if (!url.pathname.startsWith("/api/me/settings")) return false;
  const me = principalOf(request);
  // Without single sign-on everyone is the same "person", so the settings are shared. Said plainly in the page.
  const shared = me.via !== "sso";
  if (request.method === "GET" && url.pathname === "/api/me/settings") {
    send(response, 200, { user: { id: me.id, name: me.name, shared }, alerts: publicAlerts(await userSettings.get(me.id), settingsKey), canSaveLink: settingsKey !== null, store: userSettings.driver, installation: { quietHours: config.notifications.quietHours } });
    return true;
  }
  if (request.method === "PUT" && url.pathname === "/api/me/settings") {
    const body = await readBody(request);
    const alerts = await saveAlerts(userSettings, me.id, (body.alerts ?? {}) as Record<string, unknown>, { key: settingsKey, extraHosts: config.notifications.webhookHosts });
    await userAlerts?.refresh();
    console.log(`Alert settings changed by ${me.id}.`);
    send(response, 200, { alerts });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/me/settings/test") {
    if (!userAlerts) {
      send(response, 200, { ok: false, message: "Personal alerts are not available on this server." });
      return true;
    }
    send(response, 200, await userAlerts.test(me.id));
    return true;
  }
  return false;
}
