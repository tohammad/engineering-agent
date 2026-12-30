import { request } from "./client";

export interface ReceiptFile {
  receipt: {
    createdAt: string;
    application: string;
    stories: Array<{ key: string; summary: string }>;
    approvals: Array<{ gate: string; by?: string; at: string; inAdvance?: boolean }>;
    pullRequests: Array<{ repository: string; url: string; headCommit?: string; mergeCommit?: string }>;
    tests?: { verifiedBy: string; suites: Array<{ name: string; status: string }> };
    review?: { level: string; passed: boolean; rounds: number };
  };
  published?: { network: string; topicId: string; sequenceNumber: number };
}

export interface ListedReceipt {
  key: string;
  name: string;
  fingerprint: string;
  file: ReceiptFile;
}

export interface Receipts {
  enabled: boolean;
  network: string;
  topicId: string;
  receipts: ListedReceipt[];
}

export interface Verification {
  verified: boolean;
  checks: Array<{ ok: boolean; text: string }>;
}

export function loadReceipts(token: string) {
  return request<Receipts>("/api/receipts", token);
}

/** Checks a receipt against the public ledger, on the topic its issuer is known to use. */
export function verifyReceipt(token: string, file: unknown, topicId: string, network: string) {
  return request<Verification>("/api/receipts/verify", token, { method: "POST", body: JSON.stringify({ file, topicId, network }) });
}
