import { request } from "./client";

export interface Finding {
  rule: string;
  severity: "error" | "warn" | "info";
  file: string;
  line: number;
  selector: string;
  property: string;
  value: string;
  message: string;
  suggestion?: string;
}

export interface Gate {
  id: "scope" | "library" | "functional" | "breaking" | "size";
  title: string;
  proves: string;
  enabled: boolean;
  passed: boolean;
  checked: number;
  violations: Array<{ file: string; reason: string }>;
}

export interface CheckRun {
  id: string;
  label: string;
  ok: boolean;
  exitCode: number | null;
  seconds: number;
  timedOut?: boolean;
  tail: string;
}

export interface AuditFacts {
  id: string;
  applicationName: string;
  repository: string;
  base: string;
  branch: string;
  scope: string[];
  mode: "report" | "fix";
  guardrails: { markup: boolean; noLibraryChanges: boolean; noFunctionalChanges: boolean; noBreakingChanges: boolean };
  filesScanned: number;
  findingsBefore: Record<string, number>;
  findingsAfter: Record<string, number>;
  scripted: number;
  open: Finding[];
  files: Array<{ path: string; status: "M" | "A" | "D" | "R"; added: number; removed: number }>;
  reverted: Array<{ path: string; reasons: string[] }>;
  gates: Gate[];
  baseline: CheckRun[];
  after: CheckRun[];
  pictures: Array<{ id: string; name: string; before?: string; after?: string }>;
  designName: string;
  agentSaid?: string;
}

export type AuditStatus = "running" | "ready" | "report" | "pushed" | "nothing" | "failed" | "discarded";

export interface UiAuditRecord {
  id: string;
  applicationId: string;
  repository: string;
  base: string;
  branch: string;
  scope: string[];
  mode: "report" | "fix";
  guardrails: { markup: boolean; noLibraryChanges: boolean; noFunctionalChanges: boolean; noBreakingChanges: boolean };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  issueKey?: string;
  status: AuditStatus;
  stage?: string;
  log: string[];
  facts?: AuditFacts;
  commit?: string;
  pullRequest?: { url: string; existing?: boolean; manual?: boolean };
  error?: string;
}

export interface UiAuditInfo {
  applications: Array<{ id: string; name: string; repository: string; uiRoot: string; baseBranches: string[]; scopes: Array<{ name: string; paths: string[] }>; allowRelax: boolean; maxFiles: number; hasChecks: string[]; hasPictures: boolean; fixRounds: number; tests: string[]; designSystem: string }>;
  items: UiAuditRecord[];
}

export const loadUiAudits = (token: string) => request<UiAuditInfo>("/api/ui-audit", token);
export const loadUiAudit = (token: string, id: string) => request<UiAuditRecord>(`/api/ui-audit/${id}`, token);
export const loadUiAuditBases = (token: string, app: string) => request<{ branches: string[]; patterns: string[] }>(`/api/ui-audit/bases?app=${encodeURIComponent(app)}`, token);
export const loadUiAuditReport = (token: string, id: string) => request<{ markdown: string }>(`/api/ui-audit/${id}/report`, token);
export const loadUiAuditDiff = (token: string, id: string) => request<{ diff: string }>(`/api/ui-audit/${id}/diff`, token);
export const startUiAudit = (token: string, body: { application: string; base: string; scope: string[]; mode: "report" | "fix"; markup: boolean; relax: string[]; issueKey?: string }) => request<UiAuditRecord>("/api/ui-audit", token, { method: "POST", body: JSON.stringify(body) });
export const approveUiAudit = (token: string, id: string) => request<UiAuditRecord>(`/api/ui-audit/${id}/approve`, token, { method: "POST", body: "{}" });
export const discardUiAudit = (token: string, id: string) => request<UiAuditRecord>(`/api/ui-audit/${id}/discard`, token, { method: "POST", body: "{}" });

/** A picture of an audit, loaded with the sign-in and made into a link the page can show. The caller revokes it. */
export async function loadUiAuditPicture(token: string, id: string, which: "before" | "after", screen: string): Promise<string | null> {
  const response = await fetch(`/api/ui-audit/${id}/picture/${which}/${screen}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
  return response.ok ? URL.createObjectURL(await response.blob()) : null;
}
