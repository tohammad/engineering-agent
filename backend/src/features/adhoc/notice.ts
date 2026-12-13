import type { Message } from "../../platform/notify/cards.js";
import type { AdhocRecord } from "./index.js";

/** What happened to an ad hoc change that someone should hear about. */
export type AdhocNotice = "ready" | "pushed" | "deployed" | "deploy_failed" | "failed";

const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1)}…` : text);

/**
 * The alert for one of those moments. The event kinds are the ones people already choose in their alert settings: a change waiting for approval is
 * "needs approval", a deploy that worked is "completed", and a failure is "failed". owner is who hears about it when they chose to hear only about
 * their own work.
 */
export function adhocMessage(kind: AdhocNotice, record: Pick<AdhocRecord, "repository" | "branch" | "request" | "issueKey" | "error" | "commit" | "deployment" | "diffStat">, owner?: string): Message {
  const where = `${record.repository} · ${record.branch}`;
  const what = clip(record.request.split("\n")[0], 100);
  const base = { link: "#adhoc", ...(owner ? { owner } : {}) };
  const facts = [{ title: "Branch", value: where }, ...(record.issueKey ? [{ title: "Jira", value: record.issueKey }] : [])];
  switch (kind) {
    case "ready":
      return { ...base, event: "needs_approval", tone: "attention", title: "Ad hoc change ready to approve", text: `${what}\nNothing is pushed until you approve it.`, facts: [...facts, ...(record.diffStat ? [{ title: "Changed", value: clip(record.diffStat.split("\n").slice(-1)[0].trim(), 120) }] : [])] };
    case "pushed":
      return { ...base, event: "completed", tone: "good", title: "Ad hoc change pushed", text: `${what}\nPushed to ${record.branch}.`, facts: [...facts, ...(record.commit ? [{ title: "Commit", value: record.commit.slice(0, 10) }] : [])] };
    case "deployed":
      return { ...base, event: "completed", tone: "good", title: `Ad hoc change deployed to ${record.deployment?.environment ?? "the environment"}`, text: `${what}\n${record.branch} is built and running there.`, facts: [...facts, ...(record.deployment?.lines ?? []).slice(0, 3).map((line) => ({ title: "Build", value: clip(line, 120) }))] };
    case "deploy_failed":
      return { ...base, event: "failed", tone: "warning", title: `Deploy of an ad hoc change to ${record.deployment?.environment ?? "the environment"} failed`, text: `${what}\nThe change is on ${record.branch}, but the build did not succeed. ${clip(record.deployment?.error ?? "", 200)}`, facts };
    case "failed":
      return { ...base, event: "failed", tone: "warning", title: "Ad hoc change did not finish", text: `${what}\n${clip(record.error ?? "It failed.", 250)}\nNothing was pushed.`, facts };
  }
}
