import { request } from "./client";
import { saveBlob } from "./policies";

export type LabelGroup = "start" | "run" | "deploy" | "agent";

export interface LabelEntry {
  label: string;
  group: LabelGroup;
  appliesTo: string[];
  does: string;
  adds: string[];
  setBy: "person" | "agent";
  enabled: boolean;
}

export interface Labels {
  application: { id: string; name: string };
  applications: Array<{ id: string; name: string }>;
  generatedAt: string;
  groups: Array<{ id: LabelGroup; title: string; about: string }>;
  labels: LabelEntry[];
  phrases: Array<{ phrase: string; appliesTo: string[]; does: string; enabled: boolean }>;
}

export const loadLabels = (token: string, app?: string) => request<Labels>(`/api/labels${app ? `?app=${encodeURIComponent(app)}` : ""}`, token);

/** The labels as a Markdown file, fetched with the person's sign-in and saved by the browser. */
export async function downloadLabelsMarkdown(token: string, app: string): Promise<void> {
  const response = await fetch(`/api/labels?app=${encodeURIComponent(app)}&format=md`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error(`The labels could not be downloaded (${response.status}).`);
  saveBlob(await response.blob(), `${app}-labels.md`);
}
