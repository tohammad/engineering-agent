import { request } from "./client";

export type PrivacyCategoryId = "email" | "phone" | "bank-account" | "card" | "national-id" | "tax-id" | "person-name" | "birth-date" | "postal-address" | "ip-address" | "secret";

export interface PrivacyRecord {
  key: string;
  firstAt: string;
  lastAt: string;
  checks: number;
  masked: Partial<Record<PrivacyCategoryId, number>>;
  bySource: Partial<Record<"prompt" | "attachment" | "document", number>>;
  samples: string[];
  unscanned: string[];
  blocked: number;
  postedAt?: string;
}

export interface PrivacyOverview {
  mode: "mask" | "block";
  categories: Array<{ id: PrivacyCategoryId; label: string; on: boolean }>;
  allowEmailDomains: string[];
  binaryAttachments: "warn" | "skip";
  reportInTracker: boolean;
  summary: { days: number; pieces: number; checks: number; masked: Partial<Record<PrivacyCategoryId, number>>; total: number; blocked: number; unscanned: number };
  recent: PrivacyRecord[];
}

export interface PrivacyCase {
  label: string;
  input: string;
  output: string;
  found: Partial<Record<PrivacyCategoryId, number>>;
  total: number;
  limit: boolean;
}

export const loadPrivacy = (token: string) => request<PrivacyOverview>("/api/privacy", token);
export const loadPrivacyRun = (token: string, key: string) => request<PrivacyRecord>(`/api/privacy/run?key=${encodeURIComponent(key)}`, token);
export const runPrivacyCheck = (token: string) => request<{ ranAt: string; cases: PrivacyCase[] }>("/api/privacy/selftest", token);
