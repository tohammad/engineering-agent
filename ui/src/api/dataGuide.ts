import { request } from "./client";

export interface RanQuery {
  summary: string;
  request: unknown;
  ok: boolean;
  reason?: string;
  result?: unknown;
  hidden?: number;
  cut?: boolean;
  ms?: number;
}

export interface DataAnswer {
  id: string;
  threadId: string;
  applicationId: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  source: "console" | "jira";
  issueKey?: string;
  question: string;
  status: "running" | "done" | "failed";
  stage?: string;
  answer?: string;
  queries: RanQuery[];
  live: boolean;
  error?: string;
}

export interface DataNote {
  id: string;
  applicationId: string;
  text: string;
  by: string;
  at: string;
}

export interface DataGuideInfo {
  applications: Array<{ id: string; name: string; live: boolean; collections: Array<{ name: string; about: string }> }>;
  items: DataAnswer[];
  notes: DataNote[];
}

export const loadDataGuide = (token: string) => request<DataGuideInfo>("/api/data-guide", token);
export const loadDataAnswer = (token: string, id: string) => request<DataAnswer>(`/api/data-guide/${id}`, token);
export const askData = (token: string, body: { application?: string; question: string; threadId?: string }) => request<DataAnswer>("/api/data-guide", token, { method: "POST", body: JSON.stringify(body) });
export const saveDataNote = (token: string, body: { application?: string; text: string }) => request<DataNote>("/api/data-guide/notes", token, { method: "POST", body: JSON.stringify(body) });
export const deleteDataNote = (token: string, id: string) => request<{ deleted: boolean }>("/api/data-guide/notes/delete", token, { method: "POST", body: JSON.stringify({ id }) });
