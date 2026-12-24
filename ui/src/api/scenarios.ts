import { request } from "./client";

export interface ScenarioItem {
  applicationId: string;
  id: string;
  title: string;
  description: string;
  status: "available" | "needed" | "proposed" | "retired";
  tags: string[];
  contains: string[];
  how: string;
  files: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  approvedAt?: string;
  approvedBy?: string;
  usageCount: number;
  lastUsedAt?: string;
  version: number;
}

export function loadScenarios(token: string, application: string) {
  return request<{ driver: string; application: string; scenarios: ScenarioItem[] }>(`/api/scenarios?app=${encodeURIComponent(application)}`, token);
}

export function addScenario(token: string, body: { app: string; id: string; title: string; description: string; status: "available" | "needed"; how: string; tags: string; contains: string }) {
  return request<ScenarioItem>("/api/scenarios", token, { method: "POST", body: JSON.stringify(body) });
}

export function updateScenario(token: string, body: { app: string; id: string; version: number; status?: ScenarioItem["status"]; title?: string; description?: string; how?: string; tags?: string; contains?: string }) {
  return request<ScenarioItem>("/api/scenarios/update", token, { method: "POST", body: JSON.stringify(body) });
}
