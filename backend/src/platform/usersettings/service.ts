import { defaultAlerts, type PublicAlerts, type UserSettings } from "./types.js";
import { unseal } from "./crypto.js";
import { applyAlertsInput, type AlertsInput } from "./validate.js";
import type { UserSettingsStore } from "./store.js";

/** What the browser may see of a person's settings: the choices, and whether a link is saved (and where it goes), never the link. */
export function publicAlerts(settings: UserSettings | undefined, key: Buffer | null): PublicAlerts {
  const alerts = settings?.alerts ?? defaultAlerts;
  let host: string | undefined;
  if (alerts.teamsWebhookSealed && key) {
    const url = unseal(alerts.teamsWebhookSealed, key);
    try {
      host = url ? new URL(url).hostname : undefined;
    } catch {
      host = undefined;
    }
  }
  return { events: alerts.events, scope: alerts.scope, quotaLevel: alerts.quotaLevel, quietHours: alerts.quietHours, webhook: { saved: Boolean(alerts.teamsWebhookSealed), ...(host ? { host } : {}) } };
}

/** Saves one person's change to their own alerts and returns what they may now see. Only the signed-in person's record is ever touched. */
export async function saveAlerts(store: UserSettingsStore, userId: string, input: AlertsInput, options: { key: Buffer | null; extraHosts?: string[]; now?: Date }): Promise<PublicAlerts> {
  const current = (await store.get(userId)) ?? { userId, updatedAt: "", alerts: defaultAlerts };
  const alerts = applyAlertsInput(current.alerts, input, options);
  // Everything else the person has saved (their test accounts) stays as it was.
  const saved: UserSettings = { ...current, userId, updatedAt: (options.now ?? new Date()).toISOString(), alerts };
  await store.set(saved);
  return publicAlerts(saved, options.key);
}
