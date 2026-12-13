import { request } from "./client";

export interface EpicFlag {
  kind: "cannot_show" | "assumption" | "question";
  text: string;
}

export interface PlannedStory {
  ref: string;
  section: string;
  summary: string;
  description: string;
  dependsOn: string[];
  flags: EpicFlag[];
  readiness?: { score: number; ready: boolean; questions: string[] };
}

export interface EpicDraft {
  id: string;
  applicationId: string;
  projectKey: string;
  status: "planning" | "ready" | "failed" | "published";
  source: { name: string };
  guidance: string;
  epicKey?: string;
  plan?: { epic: { summary: string; description: string }; stories: PlannedStory[]; notes: string[] };
  epic?: { key: string; created: boolean };
  created: Record<string, string>;
  error?: string;
  createdAt: string;
  /** Browse links for the epic and the stories made so far. */
  epicUrl?: string;
  urls?: Record<string, string>;
}

export interface EpicDraftSummary {
  id: string;
  applicationId: string;
  status: EpicDraft["status"];
  source: string;
  epicKey: string;
  stories: number;
  created: number;
  error: string;
  createdAt: string;
}

export interface EpicChoice {
  key: string;
  summary: string;
  status: string;
  url: string;
}

export interface EpicChild {
  key: string;
  summary: string;
  status: string;
  type: string;
  parentKey: string;
  labels: string[];
  url: string;
}

export interface EpicPublishResult {
  epic: { key: string; created: boolean };
  epicUrl: string;
  created: Array<{ ref: string; key: string; summary: string; url: string }>;
  kept: Array<{ ref: string; key: string }>;
  failed: Array<{ ref: string; summary: string; error: string }>;
  linkProblems: string[];
}

export function loadEpics(token: string, app: string, query = "") {
  return request<{ application: string; projectKey: string; supported: boolean; labels: string[]; targetBranch: string; maxStories: number; epics: EpicChoice[] }>(`/api/epics?app=${encodeURIComponent(app)}&q=${encodeURIComponent(query)}`, token);
}

export function createEpic(token: string, body: { app: string; summary: string; description?: string }) {
  return request<{ key: string; summary: string; url: string }>("/api/epics", token, { method: "POST", body: JSON.stringify(body) });
}

export function loadEpicChildren(token: string, app: string, key: string) {
  return request<{ key: string; url: string; children: EpicChild[] }>(`/api/epics/children?app=${encodeURIComponent(app)}&key=${encodeURIComponent(key)}`, token);
}

export function loadEpicDrafts(token: string) {
  return request<{ drafts: EpicDraftSummary[] }>("/api/epics/drafts", token);
}

export function loadEpicDraft(token: string, id: string) {
  return request<EpicDraft>(`/api/epics/drafts/get?id=${encodeURIComponent(id)}`, token);
}

export function planEpic(token: string, body: { app: string; attachmentId?: string; text?: string; name?: string; guidance?: string; epicKey?: string; acknowledgeSecrets?: boolean }) {
  return request<{ id: string; status: string }>("/api/epics/plan", token, { method: "POST", body: JSON.stringify(body) });
}

export function publishEpic(token: string, body: { id: string; epicKey?: string; newEpic?: { summary: string; description?: string }; refs?: string[]; labels?: string[] }) {
  return request<EpicPublishResult>("/api/epics/publish", token, { method: "POST", body: JSON.stringify(body) });
}
