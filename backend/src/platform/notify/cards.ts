import { ringColor, ringPng } from "./ring.js";
import type { NotifyEvent } from "./settings.js";

export interface Message {
  event: NotifyEvent;
  /** A short headline. */
  title: string;
  /** One or two sentences. */
  text: string;
  facts?: Array<{ title: string; value: string }>;
  /** A path in the console, such as #tasks. */
  link?: string;
  /** The run this is about, so a reply (an approval) can name it. */
  runId?: string;
  /** Who started it or asked for it (their signed-in identity), so it can be sent to them. */
  owner?: string;
  /** For a quota message, how serious. */
  level?: "warn" | "critical" | "exhausted";
  /** A score out of 100 to draw as a ring, with the word for it. */
  gauge?: { score: number; label: string };
  /** Quick replies for channels that have buttons, such as WhatsApp. */
  actions?: Array<{ id: string; title: string }>;
  tone: "good" | "attention" | "warning" | "neutral";
}

const colour = { good: "Good", attention: "Attention", warning: "Warning", neutral: "Default" } as const;

/** The Teams message for one thing that happened: an Adaptive Card, with a button to the console when its address is known. */
export function teamsCard(message: Message, product: string, consoleUrl: string) {
  const body: unknown[] = [
    { type: "TextBlock", text: product, size: "Small", isSubtle: true, spacing: "None" },
    { type: "TextBlock", text: message.title, weight: "Bolder", size: "Medium", wrap: true, color: colour[message.tone] },
    { type: "TextBlock", text: message.text.replace(/\n/g, "\n\n"), wrap: true },
  ];
  if (message.gauge) {
    // Cards cannot draw a chart, so the ring is a small PNG inside the card, with the number and the word beside it.
    const colour = ringColor(message.gauge.score);
    body.push({
      type: "ColumnSet",
      spacing: "Medium",
      columns: [
        { type: "Column", width: "auto", items: [{ type: "Image", url: `data:image/png;base64,${ringPng(message.gauge.score).toString("base64")}`, width: "72px", altText: `Rating ${message.gauge.score} out of 100, ${message.gauge.label}` }] },
        { type: "Column", width: "stretch", verticalContentAlignment: "Center", items: [{ type: "TextBlock", text: String(message.gauge.score), size: "ExtraLarge", weight: "Bolder", color: colour.name, spacing: "None" }, { type: "TextBlock", text: message.gauge.label, isSubtle: true, spacing: "None" }] },
      ],
    });
  }
  if (message.facts?.length) body.push({ type: "FactSet", facts: message.facts });
  const actions = consoleUrl && message.link ? [{ type: "Action.OpenUrl", title: "Open in the console", url: `${consoleUrl}/${message.link}` }] : [];
  return {
    type: "message",
    attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: { $schema: "http://adaptivecards.io/schemas/adaptive-card.json", type: "AdaptiveCard", version: "1.4", body, ...(actions.length ? { actions } : {}) } }],
  };
}

export interface RunEnded {
  /** The id the run is known by, which an approval refers to. */
  runId?: string;
  /** Who started the run, as the console recorded it. */
  owner?: string;
  storyKeys: string[];
  status: "completed" | "waiting" | "failed";
  message?: string;
  /** The gate it stopped at, when it is waiting for an approval. */
  pendingGate?: string;
  paused?: boolean;
  application?: string;
  /** The story's title, so the message says what it is about. */
  summary?: string;
  /** What kind of run: a bug investigation ends in a root cause and no code. */
  mode?: string;
  pullRequests?: string[];
  rootCause?: { summary: string; confidence: "high" | "medium" | "low"; suspectFiles: string[]; proposedFix: string };
  /** The review of the change: did it pass, and how many rounds. */
  review?: { passed: boolean; rounds: number };
  tests?: { passed: number; failed: number };
  deployment?: { environment: string; result: string };
  /** The stage that failed. */
  failedPhase?: string;
}

const gateWords: Record<string, string> = { gate_implementation: "the implementation", gate_pr: "the pull request", gate_merge: "the merge", gate_deploy: "the deploy" };
const clip = (text: string, length: number) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);
const fact = (title: string, value: string | undefined) => (value ? [{ title, value }] : []);

/** What the person needs to decide: where the change is (pull requests), whether it was reviewed and tested, and where it went. */
function outcomeFacts(run: RunEnded) {
  return [
    ...fact("Application", run.application),
    ...fact("Pull request", run.pullRequests?.length ? run.pullRequests.join(", ") : undefined),
    ...fact("Review", run.review ? `${run.review.passed ? "passed" : "has open findings"}${run.review.rounds > 1 ? ` after ${run.review.rounds} rounds` : ""}` : undefined),
    ...fact("Tests", run.tests ? `${run.tests.passed} passed, ${run.tests.failed} failed` : undefined),
    ...fact("Deployed", run.deployment ? `${run.deployment.environment}: ${run.deployment.result.toLowerCase()}` : undefined),
  ];
}

/** The message for a run that stopped, or none when nobody needs to hear about it (a pause the person asked for). */
export function runEndedMessage(run: RunEnded): Message | undefined {
  const message = runEndedBody(run);
  return message && run.owner ? { ...message, owner: run.owner } : message;
}

function runEndedBody(run: RunEnded): Message | undefined {
  const keys = run.storyKeys.join(", ");
  const about = run.summary ? `${clip(run.summary, 120)}\n` : "";
  if (run.status === "waiting") {
    if (!run.pendingGate) return undefined;
    return {
      event: "needs_approval",
      tone: "attention",
      title: `${keys} needs your approval`,
      text: `${about}The agent stopped before ${gateWords[run.pendingGate] ?? "the next step"} and is waiting for you.`,
      facts: outcomeFacts(run),
      link: "#tasks",
      ...(run.runId ? { runId: run.runId, actions: [{ id: `approve:${run.runId}`, title: "Approve" }, { id: `details:${run.runId}`, title: "Details" }] } : {}),
    };
  }
  if (run.status === "completed") {
    // A bug investigation ends in a root cause, not in code: say what it found and how sure it is.
    if (run.rootCause && !run.pullRequests?.length) {
      const cause = run.rootCause;
      return { event: "completed", tone: cause.confidence === "low" ? "attention" : "good", title: `${keys}: root cause found (${cause.confidence} confidence)`, text: `${about}${clip(cause.summary, 260)}`, facts: [...fact("Likely files", cause.suspectFiles.slice(0, 3).join(", ")), ...fact("Proposed fix", clip(cause.proposedFix, 220)), ...fact("Application", run.application)], link: "#tasks" };
    }
    if (run.rootCause) {
      return { event: "completed", tone: "good", title: `${keys}: bug fixed, pull request ready`, text: `${about}Cause: ${clip(run.rootCause.summary, 220)}`, facts: outcomeFacts(run), link: "#tasks" };
    }
    return { event: "completed", tone: "good", title: `${keys} is done`, text: `${about}The run finished all its steps.`, facts: outcomeFacts(run), link: "#tasks" };
  }
  const where = run.failedPhase ? `Stopped at ${run.failedPhase.replace(/_/g, " ")}. ` : "";
  return { event: "failed", tone: "warning", title: `${keys} failed`, text: `${about}${where}${run.message ?? "The run stopped with an error."}`.slice(0, 400), facts: outcomeFacts(run), link: "#tasks" };
}

export interface ReviewDone {
  id: string;
  /** Who asked for the review. */
  requestedBy?: string;
  status: "done" | "failed";
  repository: string;
  pullRequestId: string;
  title?: string;
  author?: string;
  files?: number;
  additions?: number;
  deletions?: number;
  error?: string;
  rating?: { score: number; label: string; verdict: string; bar?: number; meetsBar?: boolean };
  issues?: Array<{ severity: string; title: string }>;
}

/** A pull request review that finished: the rating against the bar, what was found, and how big the change is. */
export function reviewDoneMessage(review: ReviewDone): Message {
  const name = `${review.repository} #${review.pullRequestId}`;
  if (review.status === "failed" || !review.rating) return { event: "review_done", tone: "warning", title: `Review of ${name} did not finish`, text: clip(review.error ?? "The review failed.", 300), link: "#review" };
  const { rating } = review;
  const issues = review.issues ?? [];
  const count = (severity: string) => issues.filter((item) => item.severity === severity).length;
  const important = issues.filter((item) => item.severity === "blocker" || item.severity === "major");
  const verdict = rating.verdict.replace(/_/g, " ");
  return {
    event: "review_done",
    tone: important.length === 0 && rating.meetsBar !== false ? "good" : count("blocker") > 0 ? "warning" : "attention",
    title: `PR review ${rating.score}/100: ${verdict}`,
    text: `${name}${review.title ? `: ${clip(review.title, 100)}` : ""}${review.author ? `, by ${review.author}` : ""}`,
    facts: [
      { title: "Rating", value: `${rating.score}/100, ${rating.label}${rating.bar !== undefined ? ` (bar ${rating.bar}, ${rating.meetsBar ? "met" : "not met"})` : ""}` },
      { title: "Findings", value: issues.length ? `${count("blocker")} blocker, ${count("major")} major, ${count("minor")} minor` : "none" },
      ...fact("Main ones", important.slice(0, 3).map((item) => clip(item.title, 80)).join("; ")),
      ...fact("Size", review.files !== undefined ? `${review.files} files, +${review.additions ?? 0} -${review.deletions ?? 0}` : undefined),
    ],
    gauge: { score: rating.score, label: rating.label },
    link: "#review",
    ...(review.requestedBy ? { owner: review.requestedBy } : {}),
  };
}

export interface QuotaAlert {
  level: "warn" | "critical" | "exhausted";
  title: string;
  detail: string;
}

export function quotaMessage(alert: QuotaAlert): Message {
  return { level: alert.level, event: "quota", tone: alert.level === "warn" ? "attention" : "warning", title: alert.title, text: alert.detail, link: "#usage" };
}
