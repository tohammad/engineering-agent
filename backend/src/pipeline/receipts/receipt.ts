import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import type { LedgerNetwork } from "../../platform/receipts/settings.js";
import type { LedgerPosition } from "../../connectors/ledger/types.js";
import type { Approval, RunState, Story } from "../../types.js";

/** What a run did, as the orchestrator recorded it. Only its fingerprint is ever published. */
export interface Receipt {
  version: 1;
  /** Random, so nobody can guess the contents from the public fingerprint. */
  nonce: string;
  createdAt: string;
  application: string;
  stories: Array<{ key: string; summary: string }>;
  branch: string;
  approvals: Approval[];
  pullRequests: Array<{ repository: string; url: string; headCommit?: string; mergeCommit?: string }>;
  tests?: { verifiedBy: string; suites: Array<{ name: string; status: string; passed?: number; failed?: number }> };
  review?: { level: string; passed: boolean; rounds: number; blockingFindings: number };
  criteria: Array<{ id: string; text: string; status: string }>;
  risk?: string;
  deployments: Array<{ environment: string; result: string; commit?: string }>;
  /** Fingerprints of the run's documents as they were when the receipt was made. */
  documents: Array<{ name: string; sha256: string }>;
}

/** The file kept by the company and given to whoever needs to check the work. */
export interface ReceiptFile {
  receipt: Receipt;
  /** Where the fingerprint was published. Missing until it is. */
  published?: LedgerPosition & { network: LedgerNetwork; topicId: string };
}

export function buildReceipt(input: { state: RunState; stories: Pick<Story, "key" | "summary">[]; application: string; branch: string; headCommits: Record<string, string>; documents: string[] }): Receipt {
  const { state } = input;
  return {
    version: 1,
    nonce: crypto.randomBytes(32).toString("hex"),
    createdAt: new Date().toISOString(),
    application: input.application,
    stories: input.stories.map(({ key, summary }) => ({ key, summary })),
    branch: input.branch,
    approvals: state.approvals ?? [],
    pullRequests: state.pullRequests.flatMap((pr) =>
      pr.url ? [{ repository: pr.repository, url: pr.url, headCommit: input.headCommits[pr.url], mergeCommit: state.merges?.find((merge) => merge.url === pr.url)?.commit }] : []
    ),
    tests: state.integration && { verifiedBy: state.integration.verifiedBy, suites: state.integration.suites.map(({ name, status, passed, failed }) => ({ name, status, passed, failed })) },
    review: state.review && { level: state.review.level, passed: state.review.passed, rounds: state.review.rounds.length, blockingFindings: state.review.rounds.at(-1)?.blocking ?? 0 },
    criteria: (state.evidence?.criteria ?? []).map(({ id, text, status }) => ({ id, text, status })),
    risk: state.evidence?.risk.level,
    deployments: (state.deployments ?? []).map(({ environment, result, commit }) => ({ environment, result, commit })),
    documents: input.documents.filter((file) => fs.existsSync(file)).map((file) => ({ name: path.basename(file), sha256: fileSha256(file) })),
  };
}

export const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");

export const fileSha256 = (file: string) => sha256(fs.readFileSync(file));

/** The text published for a receipt. Reformatting the file does not change it; changing any value does. */
export function fingerprint(receipt: Receipt) {
  return `delivery-receipt:v1:sha256:${sha256(canonicalJson(receipt))}`;
}

/** JSON with every object's keys in order and no spacing, so the same content always gives the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function readReceiptFile(file: string): ReceiptFile {
  return asReceiptFile(JSON.parse(fs.readFileSync(file, "utf8")), file);
}

export function asReceiptFile(content: unknown, name: string): ReceiptFile {
  const parsed = content as ReceiptFile | undefined;
  if (parsed?.receipt?.version !== 1) throw new Error(`${name} is not a delivery receipt.`);
  return parsed;
}

export function writeReceiptFile(file: string, content: ReceiptFile) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600 });
}
