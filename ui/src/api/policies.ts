import { request } from "./client";

export type PolicyBlock =
  | { type: "facts"; rows: Array<[string, string]> }
  | { type: "table"; title?: string; columns: string[]; rows: string[][] }
  | { type: "list"; title?: string; items: string[] }
  | { type: "text"; text: string };

export interface PolicySection {
  id: string;
  title: string;
  about: string;
  source: string;
  blocks: PolicyBlock[];
}

export interface Policies {
  application: { id: string; name: string };
  applications: Array<{ id: string; name: string }>;
  generatedAt: string;
  sections: PolicySection[];
}

export const loadPolicies = (token: string, app?: string) => request<Policies>(`/api/policies${app ? `?app=${encodeURIComponent(app)}` : ""}`, token);

/** The policies as a Markdown file, fetched with the person's sign-in and saved by the browser. */
export async function downloadPoliciesMarkdown(token: string, app: string): Promise<void> {
  const response = await fetch(`/api/policies?app=${encodeURIComponent(app)}&format=md`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  if (!response.ok) throw new Error(`The policies could not be downloaded (${response.status}).`);
  saveBlob(await response.blob(), `${app}-policies.md`);
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
