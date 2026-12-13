import { request } from "./client";

export type AlertEvent = "needs_approval" | "completed" | "failed" | "quota" | "review_done";

export interface QuietHoursSetting {
  from: string;
  to: string;
  timeZone: string;
  urgent: AlertEvent[];
}

export interface MyAlerts {
  events: AlertEvent[];
  scope: "mine" | "all";
  quotaLevel: "warn" | "critical" | "exhausted";
  quietHours: QuietHoursSetting | null;
  /** Whether a personal Teams link is saved, and the host it goes to. The link itself is never sent here. */
  webhook: { saved: boolean; host?: string };
}

export interface MySettings {
  user: { id: string; name: string; shared: boolean };
  alerts: MyAlerts;
  canSaveLink: boolean;
  store: string;
  installation: { quietHours: QuietHoursSetting | null };
}

export interface SetupItem {
  id: string;
  name: string;
  state: "ready" | "missing" | "off";
  detail: string;
}

export function loadMySettings(token: string) {
  return request<MySettings>("/api/me/settings", token);
}

/** `teamsWebhookUrl`: a link to save, null to remove the saved one, left out to keep it. */
export function saveMySettings(token: string, alerts: Partial<Omit<MyAlerts, "webhook">> & { teamsWebhookUrl?: string | null }) {
  return request<{ alerts: MyAlerts }>("/api/me/settings", token, { method: "PUT", body: JSON.stringify({ alerts }) });
}

export function testMyAlerts(token: string) {
  return request<{ ok: boolean; message: string }>("/api/me/settings/test", token, { method: "POST", body: JSON.stringify({}) });
}

export function loadSetupStatus(token: string) {
  return request<{ items: SetupItem[] }>("/api/setup/status", token);
}
