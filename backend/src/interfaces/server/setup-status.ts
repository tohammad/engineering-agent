import type { AgentConfig } from "../../platform/config/index.js";

export interface SetupItem {
  id: string;
  name: string;
  state: "ready" | "missing" | "off";
  /** What to do or what it is. Never a value. */
  detail: string;
}

/**
 * What is set up on this installation, for the Settings page: only whether each thing is set, never what it is set to. Secrets are
 * kept in backend/.env (or the host's secret store) by whoever runs the agent, not in a page anyone signed in could change.
 */
export function setupStatus(config: AgentConfig, env: NodeJS.ProcessEnv = process.env, driver = "file", personal?: { saved: ReadonlySet<string> }): SetupItem[] {
  const set = (name: string) => Boolean((env[name] ?? "").trim());
  // `offText` marks something that is optional and simply not turned on, as opposed to something that is needed and missing.
  const item = (id: string, name: string, ready: boolean, readyText: string, missingText: string, offText?: string): SetupItem => ({ id, name, state: ready ? "ready" : offText ? "off" : "missing", detail: ready ? readyText : offText ?? missingText });
  // With single sign-on each person uses their own keys, so what is ready is what that person saved, not what backend/.env holds.
  const mine = (service: string, name: string, why: string, optional = false) =>
    item(`my-${service}`, name, personal!.saved.has(service), "Your key is saved.", `Add your own key under Your keys. ${why}`, optional ? "Not saved (optional)." : undefined);
  const trackerItems: SetupItem[] = personal
    ? [
        item("tracker", `${config.tracker.label} address`, Boolean(config.tracker.baseUrl), "The address is set.", "Set the tracker address in agent.yaml."),
        mine("jira", `Your ${config.tracker.label} key`, "Without it you cannot start runs or read stories."),
        mine("bitbucket", "Your Bitbucket key", "Without it the agent cannot open pull requests or read reviews for you."),
        item("my-agent", "Your Claude or Cursor key", personal.saved.has("claude") || personal.saved.has("cursor"), "Your key is saved.", "Add your own Claude or Cursor key under Your keys. Without one you cannot start agent work."),
        mine("jenkins", "Your Jenkins key", "Needed only to deploy from a run.", true),
      ]
    : [item("tracker", `${config.tracker.label} (stories and bugs)`, Boolean(config.tracker.baseUrl) && set("JIRA_API_TOKEN"), "Address and token are set.", "Set the tracker address in agent.yaml and its token in backend/.env.")];
  return [
    ...trackerItems,
    item("sso", "Sign in with Microsoft", config.server.sso.enabled, "On: people sign in with their work account.", "", "Off: the console uses a shared token or is open, so everyone shares one set of settings. Turn on single sign-on for personal settings."),
    item("history", "Shared records database", driver !== "file", `Settings, usage and drafts are kept in ${driver}.`, "", "Using files on this machine (fine for one server). Set the run history database in agent.yaml to share them across servers."),
    item("secrets", "Key for saved personal links", set("SETTINGS_ENCRYPTION_KEY"), "Set: personal alert links can be saved encrypted.", "Not set: personal alert links cannot be saved. Add SETTINGS_ENCRYPTION_KEY (openssl rand -hex 32) to backend/.env."),
    item("teams-channel", "Teams channel alerts (shared)", Boolean(config.notifications.teamsWebhookUrl), "A shared Teams link is set.", "", "No shared Teams link (optional). Each person can add their own under My alerts."),
    item("whatsapp", "WhatsApp", config.whatsapp.enabled, `On for ${config.whatsapp.people.length} listed ${config.whatsapp.people.length === 1 ? "person" : "people"}.`, "", "Off or not set up (optional)."),
    item("teams-bot", "Teams chat bot", config.teamsBot.enabled, `On for ${config.teamsBot.people.length} listed ${config.teamsBot.people.length === 1 ? "person" : "people"}.`, "", "Off or not set up (optional)."),
    item("webhooks", "Chat webhooks port", config.server.webhookPort > 0, `Served on 127.0.0.1:${config.server.webhookPort} only, apart from the console.`, "Not separated from the console port. Set server.webhook_port before using a tunnel."),
  ];
}
