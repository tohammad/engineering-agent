import type { Message } from "../../platform/notify/cards.js";
import type { UiAuditRecord } from "./index.js";

/** The alert for one moment of an audit. The event kinds are the ones people already choose: waiting for approval, completed, failed. */
export function uiAuditMessage(kind: "ready" | "pushed" | "failed", record: Pick<UiAuditRecord, "scope" | "base" | "branch" | "issueKey" | "error" | "facts" | "pullRequest">, owner?: string): Message {
  const base = { link: "#uiaudit", ...(owner ? { owner } : {}) };
  const facts = [{ title: "Scope", value: record.scope.join(", ").slice(0, 120) }, { title: "From", value: record.base }, ...(record.issueKey ? [{ title: "Jira", value: record.issueKey }] : [])];
  const after = Object.values(record.facts?.findingsAfter ?? {}).reduce((sum, count) => sum + count, 0);
  const before = Object.values(record.facts?.findingsBefore ?? {}).reduce((sum, count) => sum + count, 0);
  if (kind === "ready") return { ...base, event: "needs_approval", tone: "attention", title: "UI audit ready to approve", text: `${before} findings, ${after} left, ${record.facts?.files.length ?? 0} files changed. Nothing is pushed until you approve it.`, facts };
  if (kind === "pushed") return { ...base, event: "completed", tone: "good", title: "UI audit pushed", text: `${record.branch} is pushed${record.pullRequest ? `, with a pull request into ${record.base}` : ""}.`, facts: [...facts, ...(record.pullRequest ? [{ title: "Pull request", value: record.pullRequest.url }] : [])] };
  return { ...base, event: "failed", tone: "warning", title: "UI audit did not finish", text: `${(record.error ?? "It failed.").slice(0, 250)}\nNothing was pushed.`, facts };
}
