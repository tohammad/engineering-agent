import { ReactNode, useState } from "react";
import { Catalog, FindingSeverity, PrIssue, PrRating, PrReview, Verdict, askSecondOpinion } from "../../api";
import { copyText, cx } from "../../shared/lib";
import { CheckIcon, CopyIcon, InfoIcon, PullRequestIcon, Spinner } from "../../shared/ui/Icons";
import { PostComments } from "./PostComments";
import { AskAboutReview } from "./AskAboutReview";
import { engineName, secondChoices } from "./secondOpinion";
import { ListenButton } from "../voice/ListenButton";
import { useReadable } from "../voice/VoiceProvider";
import { plainForSpeech } from "../voice/text";

const tone = {
  good: { text: "text-emerald-700 dark:text-emerald-400", stroke: "stroke-emerald-500", bar: "bg-emerald-500", chip: "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300" },
  fine: { text: "text-sky-700 dark:text-sky-400", stroke: "stroke-sky-500", bar: "bg-sky-500", chip: "border-sky-200 bg-sky-50 text-sky-800 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-300" },
  warn: { text: "text-amber-700 dark:text-amber-400", stroke: "stroke-amber-500", bar: "bg-amber-500", chip: "border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300" },
  bad: { text: "text-red-700 dark:text-red-400", stroke: "stroke-red-500", bar: "bg-red-500", chip: "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300" },
};

export function ratingTone(score: number) {
  return score >= 85 ? tone.good : score >= 70 ? tone.fine : score >= 55 ? tone.warn : tone.bad;
}

const verdicts: Record<Verdict, { label: string; tone: keyof typeof tone }> = {
  approve: { label: "Approve", tone: "good" },
  approve_with_comments: { label: "Approve with comments", tone: "warn" },
  request_changes: { label: "Request changes", tone: "bad" },
};

export function VerdictChip({ verdict }: { verdict: Verdict }) {
  const { label, tone: name } = verdicts[verdict];
  return <span className={cx("chip font-medium", tone[name].chip)}>{label}</span>;
}

const severities: Record<FindingSeverity, keyof typeof tone | "quiet"> = { blocker: "bad", major: "warn", minor: "fine", nit: "quiet" };

function SeverityChip({ severity }: { severity: FindingSeverity }) {
  const name = severities[severity];
  return <span className={cx("chip shrink-0 px-1.5 py-0 text-[10px] uppercase", name !== "quiet" && tone[name].chip)}>{severity}</span>;
}

/** The score as a ring, the way a reviewer reads it at a glance. */
export function RatingGauge({ score, label, size = 112 }: { score: number; label: string; size?: number }) {
  const radius = 42;
  const circumference = 2 * Math.PI * radius;
  const colors = ratingTone(score);
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} role="img" aria-label={`Rating ${score} out of 100, ${label}`}>
      <svg viewBox="0 0 100 100" className="size-full -rotate-90">
        <circle cx="50" cy="50" r={radius} fill="none" strokeWidth="8" className="stroke-line" />
        <circle cx="50" cy="50" r={radius} fill="none" strokeWidth="8" strokeLinecap="round" className={colors.stroke} strokeDasharray={circumference} strokeDashoffset={circumference * (1 - score / 100)} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className={cx("text-3xl font-semibold leading-none tabular-nums", colors.text)}>{score}</span>
        <span className="mt-1 text-[11px] font-medium text-muted">{label}</span>
      </div>
    </div>
  );
}

function Segments({ value }: { value: number }) {
  const colors = value >= 4 ? tone.good : value === 3 ? tone.warn : tone.bad;
  return (
    <span className="flex gap-0.5" aria-hidden>
      {[1, 2, 3, 4, 5].map((step) => (
        <span key={step} className={cx("h-1.5 w-4 rounded-full", step <= value ? colors.bar : "bg-line")} />
      ))}
    </span>
  );
}

function Block({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <section className="space-y-2">
      <h4 className="section-title">{title}{count !== undefined ? <span className="ms-1.5 font-normal text-faint">{count}</span> : null}</h4>
      {children}
    </section>
  );
}

function List({ items, empty }: { items: string[]; empty: string }) {
  if (items.length === 0) return <p className="text-sm text-muted">{empty}</p>;
  return (
    <ul className="space-y-1.5 text-sm leading-relaxed text-ink">
      {items.map((item, index) => (
        <li key={index} className="flex gap-2"><span className="mt-2 size-1 shrink-0 rounded-full bg-faint" />{item}</li>
      ))}
    </ul>
  );
}

/** A box to choose a finding for posting, and a note when it was posted before. */
function Choose({ id, label, picked, posted, repost, onToggle }: { id: string; label: string; picked: boolean; posted: boolean; repost: boolean; onToggle: (id: string) => void }) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <input type="checkbox" className="size-4" checked={picked} disabled={posted && !repost} onChange={() => onToggle(id)} aria-label={`Post ${label}`} />
      {posted ? <span className="chip px-1.5 py-0 text-[10px]" title="This was posted on the pull request earlier.">posted</span> : null}
    </span>
  );
}

/**
 * "Want another view?" A second opinion costs about as many tokens as the review itself, so it is a button and not automatic.
 * It runs in the background while the person keeps reading, says if the pull request has changed, and can be tried again.
 */
function AskSecondOpinion({ review, token, accounts, defaultAccount, onChanged }: { review: PrReview; token: string; accounts: Catalog["accounts"]; defaultAccount?: string; onChanged: () => void }) {
  const { first, others, automatic } = secondChoices(accounts, review.account, defaultAccount);
  const [choice, setChoice] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = review.second?.status === "running";
  const chosen = choice === "auto" ? automatic : others.find((item) => item.id === choice);
  const nobody = choice === "auto" && !automatic;

  async function ask() {
    setBusy(true);
    setError("");
    try {
      await askSecondOpinion(token, { id: review.id, account: choice });
      onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The second opinion could not be started.");
    } finally {
      setBusy(false);
    }
  }

  if (running) {
    return (
      <p className="flex items-center gap-2 rounded-lg border border-line bg-subtle px-4 py-3 text-sm text-muted" role="status">
        <Spinner size={14} />{review.second?.by} is reading the same pull request. You can keep reading this review; the second opinion appears here when it is ready.
      </p>
    );
  }
  return (
    <div className="rounded-lg border border-dashed border-line-strong px-4 py-3 text-sm">
      {review.second?.status === "failed" ? <p role="alert" className="mb-2 flex items-start gap-2 text-amber-800 dark:text-amber-300"><InfoIcon size={15} className="mt-0.5 shrink-0" />The second opinion from {review.second.by} did not work, and this review is unchanged. {review.second.error}</p> : null}
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-ink">Want another view?</span>
        <select className="input w-auto py-1 text-sm" value={choice} onChange={(event) => setChoice(event.target.value)} aria-label="Who gives the second opinion">
          <option value="auto">{automatic ? `${engineName(automatic.engine)} (${automatic.id}), a different agent` : "A different agent (none set up)"}</option>
          {others.map((item) => <option key={item.id} value={item.id}>{engineName(item.engine)} · {item.id}{item.engine === first?.engine ? " (same engine)" : ""}</option>)}
        </select>
        <button type="button" className="btn btn-secondary text-xs" disabled={busy || nobody || !chosen} onClick={() => void ask()}>{busy ? <Spinner size={13} /> : null}{review.second?.status === "failed" ? "Try again" : "Get a second opinion"}</button>
      </div>
      <p className="mt-1.5 text-xs text-muted">{nobody ? `No account on a different engine from ${first?.id ?? "the reviewer"} is set up. Add one in accounts.yaml.` : "It reads the same pull request on its own, without seeing this review, and shows where you agree. It uses about as many tokens as the review did, so it only runs when you ask."}</p>
      {error ? <p role="alert" className="mt-1.5 text-xs text-red-700 dark:text-red-400">{error}</p> : null}
    </div>
  );
}

function Issue({ issue, choose }: { issue: PrIssue; choose?: ReactNode }) {
  return (
    <li className="space-y-1 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {choose}
        <SeverityChip severity={issue.severity} />
        <span className="text-sm font-medium text-ink">{issue.title}</span>
        <span className="chip px-1.5 py-0 text-[10px]">{issue.category}</span>
        {issue.by ? (
          <span className={cx("chip px-1.5 py-0 text-[10px]", issue.by.length > 1 ? tone.good.chip : "")} title={issue.by.length > 1 ? `Both ${issue.by.join(" and ")} reported this${issue.otherSeverity ? `; the other rated it ${issue.otherSeverity}` : ""}.` : `Only ${issue.by[0]} reported this.`}>
            {issue.by.length > 1 ? "both agree" : `only ${issue.by[0]}`}{issue.otherSeverity ? ` · other: ${issue.otherSeverity}` : ""}
          </span>
        ) : null}
      </div>
      {issue.file ? <p className="font-mono text-[11px] text-faint">{issue.file}{issue.line ? `:${issue.line}` : ""}</p> : null}
      {issue.detail ? <p className="text-sm leading-relaxed text-ink">{issue.detail}</p> : null}
      {issue.suggestion ? <p className="text-sm leading-relaxed text-muted"><span className="font-medium text-ink">Suggested: </span>{issue.suggestion}</p> : null}
    </li>
  );
}

const verdictWords: Record<Verdict, string> = { approve: "approve", approve_with_comments: "approve with comments", request_changes: "request changes" };

/** A review in a few spoken sentences: the verdict, the score for this kind of change, the summary, and the findings that matter most. */
function reviewSpeech(review: PrReview) {
  const { report, rating, pr, target } = review;
  if (!report || !rating || !pr) return "";
  const order: FindingSeverity[] = ["blocker", "major", "minor", "nit"];
  const top = [...report.issues].sort((a, b) => order.indexOf(a.severity) - order.indexOf(b.severity)).slice(0, 3);
  const parts = [
    `Review of ${pr.title}, in ${target.repository}.`,
    `Rating ${rating.score} out of 100, ${rating.label}. The verdict is to ${verdictWords[rating.verdict]}.`,
    rating.profile ? `It was reviewed as a ${rating.profile.label.toLowerCase()}${rating.bar === undefined ? "" : rating.meetsBar ? ", and meets the bar for that" : ", and is below the bar for that"}.` : "",
    review.opinion ? `${review.opinion.labels.second} gave a second opinion. ${review.opinion.summary}` : "",
    report.summary,
    report.issues.length ? `${report.issues.length} ${report.issues.length === 1 ? "issue" : "issues"}. ${top.map((issue) => `${issue.severity}: ${issue.title}`).join(". ")}.` : "No issues were found.",
    report.questions.length ? `${report.questions.length} ${report.questions.length === 1 ? "question" : "questions"} for the author.` : "",
  ];
  return plainForSpeech(parts.filter(Boolean).join(" "), 1400);
}

const riskTone = { low: "good", medium: "warn", high: "bad" } as const;
const order: FindingSeverity[] = ["blocker", "major", "minor", "nit"];

/** token may be empty: with single sign-on, or an open server, the browser needs none. Giving onChanged turns posting on. */
export function ReportView({ review, token = "", onChanged, accounts, defaultAccount }: { review: PrReview; token?: string; onChanged?: () => void; accounts?: Catalog["accounts"]; defaultAccount?: string }) {
  const [copied, setCopied] = useState(false);
  /** What the reviewer ticked for posting: issue:<n> and question:<n>, by the position in the report, not in the sorted list. */
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [repost, setRepost] = useState(false);
  const { report, rating, pr, target } = review;
  // What "read it aloud" says about this review: the verdict first, then what matters most.
  const speech = report && rating && pr ? reviewSpeech(review) : null;
  useReadable(speech);
  if (!report || !rating || !pr) return null;
  const issues = report.issues.map((issue, index) => ({ issue, index })).sort((a, b) => order.indexOf(a.issue.severity) - order.indexOf(b.issue.severity));
  const canPost = Boolean(onChanged) && review.status === "done";
  const posted = new Set(review.postedItems ?? []);
  const toggle = (id: string) => setPicked((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    return next;
  });

  async function copy() {
    if (review.markdown && (await copyText(review.markdown))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([review.markdown ?? ""], { type: "text/markdown" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `review-${target.repository}-${target.id}.md`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <article className="space-y-6">
      <header className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <RatingGauge score={rating.score} label={rating.label} />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <VerdictChip verdict={rating.verdict} />
            {rating.cap ? <span className="chip border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300" title="Blocking and major issues keep the score down whatever the other scores are.">Held down by {rating.cap}</span> : null}
            <span className="chip">{pr.state}</span>
          </div>
          <h3 className="text-lg font-semibold leading-snug text-ink">{pr.title}</h3>
          <p className="text-sm text-muted">
            <span className="font-medium text-ink">{target.repository}</span> #{target.id} by {pr.author || "unknown"} · <span className="font-mono text-xs">{pr.source} → {pr.destination}</span>
          </p>
          <p className="text-xs text-muted">{pr.files} {pr.files === 1 ? "file" : "files"} · <span className="text-emerald-700 dark:text-emerald-400">+{pr.additions}</span> <span className="text-red-700 dark:text-red-400">−{pr.deletions}</span> · {pr.comments} {pr.comments === 1 ? "comment" : "comments"}</p>
          <div className="flex flex-wrap gap-2 pt-1">
            <a className="btn btn-ghost px-2 py-1 text-xs" href={target.url} target="_blank" rel="noreferrer"><PullRequestIcon size={13} /> Open on {target.providerLabel}</a>
            <ListenButton text={() => speech ?? ""} label="Listen to the review" />
            <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => void copy()}>{copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}{copied ? "Copied" : "Copy as Markdown"}</button>
            <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={download}>Download .md</button>
          </div>
        </div>
      </header>

      {review.posted ? (
        <p className={cx("flex items-start gap-2 rounded-lg px-3 py-2 text-sm ring-1 ring-inset", review.posted.ok ? "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900" : "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900")}>
          <InfoIcon size={15} className="mt-0.5 shrink-0" />
          {review.posted.ok ? review.posted.message : `The report was not posted: ${review.posted.message}`}
        </p>
      ) : null}

      {!review.opinion && onChanged && accounts && review.status === "done" ? <AskSecondOpinion review={review} token={token} accounts={accounts} defaultAccount={defaultAccount} onChanged={onChanged} /> : null}

      {review.opinion ? (
        <div className={cx("rounded-lg border px-4 py-3 text-sm", review.opinion.comparison.verdicts.same ? "border-line bg-subtle" : "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/30")}>
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">Second opinion: {review.opinion.labels.second}</span>
            {rating.secondOpinion ? <span className="chip">{rating.secondOpinion.score}/100 · {rating.secondOpinion.label}</span> : null}
            {rating.secondOpinion ? <VerdictChip verdict={rating.secondOpinion.verdict} /> : null}
            {!review.opinion.comparison.verdicts.same ? <span className={cx("chip", tone.warn.chip)}>{rating.secondOpinion?.stricter ? `${review.opinion.labels.second} is stricter` : `${review.opinion.labels.second} is milder`}</span> : <span className={cx("chip", tone.good.chip)}>same verdict</span>}
          </p>
          <p className="mt-1 text-muted">{review.opinion.summary}</p>
          <p className="mt-1 text-xs text-faint">The headline rating is {review.opinion.labels.first}'s own. Each finding below says who reported it. {review.opinion.labels.second} read the same pull request without seeing {review.opinion.labels.first}'s answer.</p>
        </div>
      ) : null}

      {rating.profile ? (
        <div className="rounded-lg border border-line bg-subtle px-4 py-3 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">Reviewed as: {rating.profile.label}</span>
            <span className="chip">{rating.profile.source === "rule" ? "chosen by this application's rules" : rating.profile.source === "requested" ? "chosen by the reviewer" : "the application's default"}</span>
            {rating.bar !== undefined ? <span className={cx("chip", rating.meetsBar ? tone.good.chip : tone.warn.chip)}>{rating.meetsBar ? "Meets" : "Below"} the bar for this kind of change ({rating.bar})</span> : null}
          </p>
          <p className="mt-1 text-muted">{rating.profile.context}</p>
          {rating.profile.customised.length ? <p className="mt-1 text-xs text-faint">Changed from the profile: {rating.profile.customised.join(", ")}.</p> : null}
        </div>
      ) : null}

      <Block title="How the score is made">
        <ul className="divide-y divide-line rounded-lg border border-line">
          {rating.dimensions.map((row) => (
            <li key={row.id} className={cx("grid gap-x-4 gap-y-1 px-4 py-2.5 sm:grid-cols-[10.5rem_8.5rem_minmax(0,1fr)] sm:items-center", row.skipped && "opacity-60")}>
              <span className="text-sm font-medium text-ink">{row.label}<span className="ms-1.5 text-[11px] font-normal text-faint">{row.skipped ? "not assessed" : `${Math.round(row.weight * 100)}%${row.level === "strict" ? " · strict" : row.level === "relaxed" ? " · relaxed" : ""}`}</span></span>
              {row.skipped ? <span className="text-xs text-faint">not assessed</span> : <span className="flex items-center gap-2 whitespace-nowrap"><Segments value={row.score} /><span className="text-xs tabular-nums text-muted">{row.score}/5</span></span>}
              <span className="min-w-0 text-sm text-muted">{row.note || "—"}</span>
            </li>
          ))}
        </ul>
        {rating.notCounted?.length ? (
          <div className="mt-2 text-xs text-muted">
            <p className="font-medium text-ink">Left out of the score</p>
            <ul className="mt-0.5 list-disc ps-5">{rating.notCounted.map((item, index) => <li key={index}>{item.title}: {item.reason}.</li>)}</ul>
          </div>
        ) : null}
      </Block>

      <Block title="Summary"><p className="text-sm leading-relaxed text-ink">{report.summary}</p></Block>
      <Block title="What it changes"><List items={report.functionality} empty="The report names no behaviour change." /></Block>

      <Block title="Impact" count={report.impact.areas.length}>
        {report.impact.areas.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">
            {report.impact.areas.map((area, index) => (
              <li key={index} className="flex items-start gap-3 px-4 py-2.5">
                <span className={cx("chip mt-0.5 shrink-0 px-1.5 py-0 text-[10px] uppercase", tone[riskTone[area.risk]].chip)}>{area.risk}</span>
                <span className="text-sm leading-relaxed"><span className="font-medium text-ink">{area.name}</span><span className="text-muted"> · {area.detail}</span></span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-muted">No other area is affected.</p>}
        {report.impact.breakingChanges.length ? <div className="space-y-1.5 pt-1"><p className={cx("text-xs font-semibold", tone.bad.text)}>Breaking changes</p><List items={report.impact.breakingChanges} empty="" /></div> : null}
        {report.impact.migrationsOrConfig.length ? <div className="space-y-1.5 pt-1"><p className="text-xs font-semibold text-ink">Migrations and configuration</p><List items={report.impact.migrationsOrConfig} empty="" /></div> : null}
      </Block>

      <Block title="Issues" count={issues.length}>
        {issues.length ? (
          <ul className="divide-y divide-line rounded-lg border border-line">{issues.map(({ issue, index }) => <Issue key={index} issue={issue} choose={canPost ? <Choose id={`issue:${index}`} label={issue.title} picked={picked.has(`issue:${index}`)} posted={posted.has(`issue:${index}`)} repost={repost} onToggle={toggle} /> : undefined} />)}</ul>
        ) : <p className="text-sm text-muted">No issues found.</p>}
      </Block>

      <Block title="Tests">
        <p className="text-sm leading-relaxed text-ink">{report.tests.assessment || "Not assessed."}</p>
        {report.tests.gaps.length ? <div className="space-y-1.5 pt-1"><p className="text-xs font-semibold text-ink">Not covered</p><List items={report.tests.gaps} empty="" /></div> : null}
      </Block>

      {report.risks.length ? <Block title="Risks after release"><List items={report.risks} empty="" /></Block> : null}
      {report.questions.length ? (
        <Block title="Questions for the author">
          {canPost ? (
            <ul className="space-y-1.5">
              {report.questions.map((question, index) => (
                <li key={index} className="flex items-start gap-2.5 text-sm leading-relaxed">
                  <span className="mt-0.5"><Choose id={`question:${index}`} label={question} picked={picked.has(`question:${index}`)} posted={posted.has(`question:${index}`)} repost={repost} onToggle={toggle} /></span>
                  <span>{question}</span>
                </li>
              ))}
            </ul>
          ) : <List items={report.questions} empty="" />}
        </Block>
      ) : null}
      {report.reviewFocus.length ? <Block title="Where to look first"><List items={report.reviewFocus} empty="" /></Block> : null}

      {canPost ? <PostComments token={token} review={review} picked={picked} repost={repost} onRepost={setRepost} onChanged={() => onChanged?.()} onClear={() => setPicked(new Set())} /> : null}

      {canPost ? <AskAboutReview token={token} review={review} onChanged={() => onChanged?.()} /> : null}

      {pr.omitted.length ? (
        <p className="rounded-lg bg-subtle px-3 py-2 text-xs leading-relaxed text-muted">
          Not read in full: {pr.omitted.map((file) => <span key={file.path} className="me-2 inline-block"><span className="font-mono">{file.path}</span> ({file.reason})</span>)}
        </p>
      ) : null}
    </article>
  );
}

export type { PrRating };
