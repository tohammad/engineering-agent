import crypto from "node:crypto";
import path from "node:path";

import type { EpicPlan } from "./plan.js";

export type DraftStatus = "planning" | "ready" | "failed" | "published";

/** A plan made from a document, kept in the shared draft store (see store.ts) until someone publishes it. Publishing records every key it creates here, so a retry never repeats one. */
export interface EpicDraft {
  id: string;
  applicationId: string;
  projectKey: string;
  status: DraftStatus;
  source: { name: string };
  guidance: string;
  /** An existing epic the stories were planned for. The person may still choose another when publishing. */
  epicKey?: string;
  plan?: EpicPlan;
  /** The epic as it exists in the tracker, once there is one. */
  epic?: { key: string; created: boolean };
  /** Jira key by story ref, for the stories created so far. */
  created: Record<string, string>;
  error?: string;
  /** Who asked for the plan, and who first published it: a sign-in email, "token" or "console". */
  createdBy?: string;
  publishedBy?: string;
  /** Last sign that the plan is still being made. A plan with none for a few minutes is taken to be abandoned. */
  heartbeatAt?: string;
  createdAt: string;
  updatedAt: string;
  publishedAt?: string;
}

export const draftsDir = (stateDir: string) => path.join(stateDir, "epic-drafts");

export function newDraft(init: Pick<EpicDraft, "applicationId" | "projectKey" | "source" | "guidance" | "epicKey" | "createdBy">, at = new Date().toISOString()): EpicDraft {
  return { ...init, id: crypto.randomBytes(6).toString("hex"), status: "planning", created: {}, createdAt: at, updatedAt: at };
}
