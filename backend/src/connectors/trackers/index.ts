import { requireEnv } from "../../platform/config/env.js";
import type { TrackerSettings } from "../../platform/config/index.js";
import type { Application } from "../../types.js";
import { createJiraTracker } from "./jira/client.js";
import { IssueTracker } from "./types.js";
import { actorEnv, isIsolated, missingKey } from "../../platform/usercredentials/actor.js";

export type { IssueTracker } from "./types.js";

export function createTracker(settings: TrackerSettings, env: NodeJS.ProcessEnv = actorEnv()): IssueTracker {
  switch (settings.type) {
    case "jira":
      return createJiraTracker(settings, env);
  }
}

/**
 * The tracker for one application. A site or token override builds a new client.
 * Otherwise the shared tracker is reused.
 */
export function trackerForApplication<T extends Pick<IssueTracker, "browseUrl">>(
  settings: TrackerSettings,
  app: Pick<Application, "tracker"> | undefined,
  fallback: T,
  env: NodeJS.ProcessEnv = actorEnv()
): T | IssueTracker {
  const override = app?.tracker;
  const baseUrl = override?.baseUrl || settings.baseUrl;
  const email = namedEnv(env, override?.emailEnv) ?? env.JIRA_EMAIL;
  const token = namedEnv(env, override?.tokenEnv) ?? env.JIRA_API_TOKEN;
  // Each person uses their own key. The shared client was built from the installation's own environment, so it is never handed out:
  // without a key of their own there is nothing to act with, and that is said plainly.
  if (isIsolated()) {
    if (!email || !token) throw missingKey("Jira");
    return createTracker({ ...settings, baseUrl }, { ...env, JIRA_EMAIL: email, JIRA_API_TOKEN: token });
  }
  const sameSite = baseUrl === settings.baseUrl;
  const sameCredentials = email === env.JIRA_EMAIL && token === env.JIRA_API_TOKEN;
  if (sameSite && sameCredentials) return fallback;
  return createTracker({ ...settings, baseUrl }, { ...env, JIRA_EMAIL: email, JIRA_API_TOKEN: token });
}

function namedEnv(env: NodeJS.ProcessEnv, name?: string) {
  const value = name ? env[name]?.trim() : "";
  return value ? value : undefined;
}

/** Fails early with the missing variable names, before a run starts. */
export function assertTrackerReady(tracker: IssueTracker, env: NodeJS.ProcessEnv = actorEnv()) {
  requireEnv(tracker.requiredEnv, env);
}

/** Browse link for an issue, without credentials. Used by documents and the console. */
export function browseUrl(settings: TrackerSettings, key: string) {
  switch (settings.type) {
    case "jira":
      return `${settings.baseUrl}/browse/${key}`;
  }
}
