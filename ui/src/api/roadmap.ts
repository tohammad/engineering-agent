import { request } from "./client";

export type RoadmapState = "done" | "active" | "needs-info" | "blocked" | "todo";

export interface RoadmapItem {
  key: string;
  summary: string;
  type: string;
  status: string;
  state: RoadmapState;
  rag: "green" | "amber" | "red" | "grey";
  wave: number;
  blockedBy: string[];
  progress: number;
  subtasks: { done: number; total: number };
  start: string;
  end: string;
  actualStart: boolean;
  finished: boolean;
  runningDays?: number;
  onCriticalPath: boolean;
}

export interface Roadmap {
  epic: { key: string; summary: string; status: string };
  generatedAt: string;
  progress: number;
  counts: Record<RoadmapState, number>;
  total: number;
  start?: string;
  eta?: string;
  daysPerStory: number;
  concurrency: number;
  waves: number;
  items: RoadmapItem[];
  attention: Array<{ key: string; why: string }>;
  next: string[];
  criticalPath: string[];
}

export interface RoadmapEpics {
  application: string;
  applications: Array<{ id: string; name: string }>;
  supported: boolean;
  epics: Array<{ key: string; summary: string; status: string }>;
}

export const loadRoadmapEpics = (token: string, app?: string, q = "") => request<RoadmapEpics>(`/api/roadmap/epics?app=${encodeURIComponent(app ?? "")}&q=${encodeURIComponent(q)}`, token);
export const loadRoadmap = (token: string, app: string, epic: string, all = false) => request<Roadmap>(`/api/roadmap?app=${encodeURIComponent(app)}&epic=${encodeURIComponent(epic)}${all ? "&all=1" : ""}`, token);
export const publishRoadmap = (token: string, app: string, epic: string, force = false) => request<{ commentId: string; changed: boolean }>("/api/roadmap/publish", token, { method: "POST", body: JSON.stringify({ application: app, epic, force }) });
