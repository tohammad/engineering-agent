import { request } from "./client";

export type CredentialService = "jira" | "bitbucket" | "jenkins" | "claude" | "cursor";

export interface CredentialField {
  name: string;
  label: string;
  secret: boolean;
}

/** One service's key as the page may know it: that a value is saved, never the value. */
export interface MyCredential {
  service: CredentialService;
  label: string;
  fields: CredentialField[];
  oneOf: boolean;
  saved: boolean;
  meta: Record<string, string>;
  secretsSaved: Record<string, boolean>;
  updatedAt?: string;
  lastCheck?: { at: string; ok: boolean };
}

export interface MyCredentials {
  user: { id: string; shared: boolean };
  /** False when the server has no encryption key, or the person is not signed in as themselves. */
  canSave: boolean;
  store: string;
  credentials: MyCredential[];
}

export function loadMyCredentials(token: string) {
  return request<MyCredentials>("/api/me/credentials", token);
}

/** A blank field keeps what is saved. */
export function saveMyCredential(token: string, service: CredentialService, fields: Record<string, string>) {
  return request<{ credential: MyCredential }>(`/api/me/credentials/${service}`, token, { method: "PUT", body: JSON.stringify({ fields }) });
}

export function removeMyCredential(token: string, service: CredentialService) {
  return request<{ removed: boolean }>(`/api/me/credentials/${service}`, token, { method: "DELETE" });
}

/** ok is null when the service has no way to check a key without using it for real work. */
export function testMyCredential(token: string, service: CredentialService) {
  return request<{ ok: boolean | null; message: string }>(`/api/me/credentials/${service}/test`, token, { method: "POST", body: JSON.stringify({}) });
}
