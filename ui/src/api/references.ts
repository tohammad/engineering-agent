import { request } from "./client";
import type { UploadedFile } from "./runs";

export interface LibraryItem {
  name: string;
  title: string;
  description: string;
  bytes: number;
  type: string;
}

export interface ReferencesInfo {
  application: string;
  /** The application's design system, applied to UI work on every run. */
  design: { name: string; files: Array<{ name: string; bytes: number }> } | null;
  references: LibraryItem[];
  /** Whether a file can be kept in the library from the console. */
  canSave: boolean;
  /** Something wrong with the library's index file. The files are still there. */
  warning?: string;
}

export function loadReferences(token: string, app: string) {
  return request<ReferencesInfo>(`/api/references?app=${encodeURIComponent(app)}`, token);
}

/** The file becomes an ordinary attachment of the story, like an upload. */
export function attachReference(token: string, app: string, name: string) {
  return request<UploadedFile & { fromLibrary?: boolean }>("/api/references/attach", token, { method: "POST", body: JSON.stringify({ app, name }) });
}

export function fetchReferenceLink(token: string, url: string) {
  return request<UploadedFile & { url?: string }>("/api/references/fetch", token, { method: "POST", body: JSON.stringify({ url }) });
}

export function keepInLibrary(token: string, body: { app: string; attachmentId: string; title?: string; description?: string }) {
  return request<LibraryItem>("/api/references/save", token, { method: "POST", body: JSON.stringify(body) });
}
