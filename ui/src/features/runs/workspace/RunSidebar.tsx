import { useEffect, useState } from "react";
import { costWords, mergeBilling, money, tokenCount, type Billing } from "../../../shared/cost";
import { RunProtection } from "../../privacy/RunProtection";
import { Catalog, EvidenceSummary, RunBrief, SavedRun, StoryCost, cancelRun, deleteRun, loadRootCause, loadStoryCosts, readToken } from "../../../api";
import { RunView, cx, issueUrl } from "../../../shared/lib";
import { Timeline } from "./timeline";
import { formatSize } from "../form/context-types";
import { AtIcon, NoteIcon, PaperclipIcon, PauseIcon, PlayIcon, PullRequestIcon } from "../../../shared/ui/Icons";
import { BranchChoice, BranchFields, branchProblem, noBranchChoice, useBranches } from "../../../shared/ui/BranchFields";
import { Markdown } from "../../../shared/ui/Markdown";
import { ProgressBar } from "./Progress";
import { Meta } from "./RunParts";

/** What the agent used on this run's stories: tokens and estimated cost, by stage. Refreshed while the run is going. */
function RunCost({ catalog, view }: { catalog: Catalog; view: RunView }) {
  const keys = view.run.storyKeys.length ? view.run.storyKeys : [view.run.storyKey];
  const [cost, setCost] = useState<StoryCost | null>(null);
  const id = keys.join(",");
  useEffect(() => {
    let alive = true;
    const load = () => loadStoryCosts(readToken(), keys).then((result) => {
      if (!alive) return;
      const all = Object.values(result.stories);
      setCost(all.length ? { runs: all.reduce((n, item) => n + item.runs, 0), tokens: all.reduce((n, item) => n + item.tokens, 0), costUsd: all.reduce((n, item) => n + item.costUsd, 0), billing: all.reduce<Billing | undefined>((merged, item) => mergeBilling(merged, item.billing), undefined) ?? "unknown", shared: all.some((item) => item.shared), unmetered: all.reduce((n, item) => n + item.unmetered, 0), byStage: Object.values(all.flatMap((item) => item.byStage).reduce<Record<string, StoryCost["byStage"][number]>>((merged, stage) => { const row = (merged[stage.phase] ??= { phase: stage.phase, runs: 0, tokens: 0, costUsd: 0 }); row.runs += stage.runs; row.tokens += stage.tokens; row.costUsd += stage.costUsd; return merged; }, {})).sort((a, b) => b.costUsd - a.costUsd) } : null);
    }, () => undefined);
    void load();
    const timer = view.status === "running" ? window.setInterval(() => void load(), 15_000) : undefined;
    return () => { alive = false; if (timer) window.clearInterval(timer); };
  }, [id, view.status]);
  if (!cost) return null;
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between"><p className="section-title">AI use</p></div>
      <p className={cx("text-[12px] font-semibold tabular-nums", costWords(cost.billing, 0).billed && "text-amber-700 dark:text-amber-400")} title={costWords(cost.billing, cost.costUsd).title}>{costWords(cost.billing, cost.costUsd).billed ? "💳 " : ""}{costWords(cost.billing, cost.costUsd).text}</p>
      <p className="text-[11px] text-muted">{tokenCount(cost.tokens)} tokens over {cost.runs} agent call{cost.runs === 1 ? "" : "s"}.{cost.shared ? " Part of this is a share of a run that covered several stories." : ""}{cost.unmetered ? ` ${cost.unmetered} call${cost.unmetered === 1 ? "" : "s"} on an engine that reports no cost.` : ""}</p>
      <ul className="space-y-0.5 text-[11px]">
        {cost.byStage.map((stage) => <li key={stage.phase} className="flex justify-between gap-2"><span className="truncate text-muted">{catalog.phaseLabels[stage.phase] ?? stage.phase}</span><span className="tabular-nums">{money(stage.costUsd)}</span></li>)}
      </ul>
    </div>
  );
}

/** Stops a run that is going, or removes one that is not. Each asks once more, because neither can be taken back. */
function RunDanger({ view }: { view: RunView }) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const running = view.status === "running";
  const id = view.run.storyKey;
  const go = async () => {
    setBusy(true);
    setError("");
    try {
      if (running) await cancelRun(readToken(), id);
      else {
        await deleteRun(readToken(), id);
        window.location.hash = "#tasks";
      }
      setAsking(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 rounded-lg border border-red-500/30 p-3">
      <p className="text-[11px] text-muted">
        {running ? "Cancel stops the agent now, even in the middle of a stage. What it finished stays, and you can resume later." : "Delete removes this run from the list. Its pull requests and Jira issues are not touched."}
      </p>
      {asking ? (
        <div className="flex gap-2">
          <button type="button" disabled={busy} className="btn flex-1 border-red-500/50 text-xs text-red-600 dark:text-red-400" onClick={() => void go()}>{running ? "Yes, cancel it" : "Yes, delete it"}</button>
          <button type="button" disabled={busy} className="btn btn-secondary text-xs" onClick={() => setAsking(false)}>Keep it</button>
        </div>
      ) : (
        <button type="button" className="btn w-full border-red-500/40 text-xs text-red-600 dark:text-red-400" onClick={() => setAsking(true)}>{running ? "Cancel this run" : "Delete this run"}</button>
      )}
      {error ? <p role="alert" className="text-[11px] text-red-600 dark:text-red-400">{error}</p> : null}
    </div>
  );
}

export function RunSidebar({ catalog, view, timeline, onApprove, onPause, onResume }: { catalog: Catalog; view: RunView; timeline: Timeline; onApprove: () => void; onPause: () => void; onResume: () => void }) {
  const subtasks = view.run.subtasks.length ? view.run.subtasks.map((item) => ({ key: item.key, title: catalog.tracker.subtaskTitles[item.kind] })) : [];
  const created = timeline.subtasks.filter((item) => !subtasks.some((known) => known.key === item.key));
  return (
    <aside className="min-w-0 space-y-5 border-t border-line px-4 py-4 text-xs lg:border-t-0 sm:px-5">
      <div>
        <div className="mb-2 flex items-baseline justify-between">
          <p className="section-title">Progress</p>
          <span className="font-semibold tabular-nums">{view.done} of {view.total} stages</span>
        </div>
        <ProgressBar view={view} />
      </div>
      <RunProtection storyKey={view.run.storyKey} live={view.status === "running"} />
      {view.status === "awaiting" ? (
        <button type="button" className="btn btn-primary w-full text-xs" onClick={onApprove}><PauseIcon size={12} /> Review and approve</button>
      ) : view.status === "running" ? (
        <button type="button" className="btn w-full text-xs" onClick={onPause}><PauseIcon size={12} /> Pause after this stage</button>
      ) : view.status === "stopped" ? (
        <button type="button" className="btn btn-primary w-full text-xs" onClick={onResume}><PlayIcon size={12} /> Try this step again</button>
      ) : view.status === "paused" ? (
        <button type="button" className="btn btn-primary w-full text-xs" onClick={onResume}><PlayIcon size={12} /> Resume</button>
      ) : null}
      <RunCost catalog={catalog} view={view} />
      <RunDanger view={view} />
      <dl className="space-y-2.5">
        <Meta label="Branch"><span className="font-mono">{view.run.branch}</span>{view.run.base ? <span className="font-mono text-faint"> → {view.run.base}</span> : null}</Meta>
        {timeline.start ? <Meta label="Agent">{timeline.start.engine === "claude" ? "Claude" : "Cursor"}{timeline.start.auth ? <span className="text-faint"> · {timeline.start.auth}</span> : null}</Meta> : null}
        <Meta label="Updated">{new Date(view.run.updatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</Meta>
        {subtasks.length || created.length ? (
          <Meta label={`${catalog.tracker.label} subtasks`}>
            <span className="flex flex-col gap-1">
              {[...subtasks, ...created].map((item) => (
                <a key={item.key} href={issueUrl(catalog, item.key)} target="_blank" rel="noreferrer" className="inline-flex min-w-0 items-center gap-1 hover:text-brand-600 hover:underline">
                  <span className="shrink-0 font-mono font-medium">{item.key}</span><span className="truncate text-faint">· {item.title}</span>
                </a>
              ))}
            </span>
          </Meta>
        ) : null}
        {view.run.pullRequests.length ? (
          <Meta label="Pull requests">
            <span className="flex flex-col gap-1">
              {view.run.pullRequests.map((pr) =>
                pr.url ? (
                  <a key={pr.url} href={pr.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-brand-600 hover:underline"><PullRequestIcon size={12} />{pr.repository}</a>
                ) : (
                  <span key={pr.repository} className="inline-flex items-center gap-1"><PullRequestIcon size={12} />{pr.repository} <span className="text-faint">(not opened yet)</span></span>
                )
              )}
            </span>
          </Meta>
        ) : null}
        {view.run.review ? (
          <Meta label="Review">
            <span className="flex flex-col gap-1">
              <span className={view.run.review.passed ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"}>
                {view.run.review.level} · {view.run.review.passed ? "passed" : "blocked"} · {view.run.review.rounds.length} {view.run.review.rounds.length === 1 ? "round" : "rounds"}
              </span>
              {(view.run.review.rounds.at(-1)?.findings ?? []).slice(0, 6).map((finding, index) => (
                <span key={index} className="text-faint">
                  <span className="font-medium text-muted">{finding.severity}</span> {finding.title}
                  {finding.file ? <span className="font-mono"> · {finding.file}{finding.line ? `:${finding.line}` : ""}</span> : null}
                </span>
              ))}
            </span>
          </Meta>
        ) : null}
        {view.run.merges?.length ? (
          <Meta label="Merged">
            <span className="flex flex-col gap-1">
              {view.run.merges.map((merge) => (
                <a key={merge.url} href={merge.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-brand-600 hover:underline">
                  <PullRequestIcon size={12} />{merge.repository}{merge.commit ? <span className="font-mono text-faint"> {merge.commit.slice(0, 8)}</span> : null}
                </a>
              ))}
            </span>
          </Meta>
        ) : null}
        {view.run.deployments?.length ? (
          <Meta label="Deployments">
            <span className="flex flex-col gap-1">
              {view.run.deployments.map((item) => (
                <span key={`${item.environment}-${item.job}-${item.build}`} className="inline-flex flex-wrap items-center gap-x-1.5">
                  <span className="font-medium">{item.environment}</span>
                  <span className={item.result === "SUCCESS" ? "text-emerald-700 dark:text-emerald-400" : item.result === "RUNNING" ? "text-brand-600" : "text-red-700 dark:text-red-400"}>{item.result.toLowerCase()}</span>
                  {item.url ? <a href={item.url} target="_blank" rel="noreferrer" className="font-mono text-faint hover:text-brand-600 hover:underline">#{item.build}</a> : null}
                </span>
              ))}
            </span>
          </Meta>
        ) : null}
        {view.run.buildFailures?.length ? (
          <Meta label="Build failures">
            <span className="flex flex-col gap-1">
              {view.run.buildFailures.map((item, index) => (
                <span key={index} className="text-faint">
                  <span className="font-medium text-red-700 dark:text-red-400">{item.category}</span> {item.environment}{item.build ? ` #${item.build}` : ""} · {item.action.replace(/_/g, " ")}
                </span>
              ))}
            </span>
          </Meta>
        ) : null}
        {view.run.evidence ? <EvidencePanel evidence={view.run.evidence} /> : null}
        {view.run.receipt ? (
          <Meta label="Delivery receipt">
            <span className="flex flex-col gap-1">
              {view.run.receipt.published ? (
                <a href={`https://hashscan.io/${view.run.receipt.published.network}/topic/${view.run.receipt.published.topicId}`} target="_blank" rel="noreferrer" className="text-emerald-700 hover:underline dark:text-emerald-400">
                  Published on Hedera {view.run.receipt.published.network}, message {view.run.receipt.published.sequenceNumber}
                </a>
              ) : (
                <span className="text-amber-700 dark:text-amber-400" title={view.run.receipt.error}>Not published yet</span>
              )}
              <span className="break-all font-mono text-[11px] text-faint">{view.run.receipt.file}</span>
            </span>
          </Meta>
        ) : null}
        {view.run.integration?.report ? <Meta label="Integration report"><span className="break-all font-mono text-[11px] text-faint">{view.run.integration.report}</span></Meta> : null}
      </dl>
      {view.run.brief ? <BriefSummary brief={view.run.brief} /> : null}
    </aside>
  );
}

/** Test data the agent created that is not in the catalogue yet. QA reviews the code and adds what it accepts. */
export function NewScenariosCard({ scenarios }: { scenarios: NonNullable<SavedRun["newScenarios"]> }) {
  return (
    <section className="border-b border-line bg-amber-50/60 px-4 py-4 sm:px-5 dark:bg-amber-950/20" aria-label="New test data">
      <div className="flex flex-wrap items-center gap-2">
        <p className="section-title">New test data for QA to review</p>
        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-900/50 dark:text-amber-200">{scenarios.length} not in the catalogue yet</span>
      </div>
      <p className="mt-1 text-sm text-muted">The agent created these because no scenario in the catalogue fitted. Review the code in the pull request, then add what you accept to the application's test data catalogue.</p>
      <ul className="mt-3 space-y-2">
        {scenarios.map((item) => (
          <li key={item.id} className="rounded-lg border border-line bg-surface px-3 py-2.5 text-sm">
            <p><span className="font-mono font-semibold">{item.id}</span> <span className="text-muted">· {item.title}</span></p>
            {item.description ? <p className="mt-0.5 text-muted">{item.description}</p> : null}
            {item.contains.length ? <p className="mt-1 text-[13px]"><span className="font-medium">Holds: </span>{item.contains.join("; ")}</p> : null}
            {item.how ? <p className="mt-1 break-words font-mono text-[12px] text-faint">{item.how}</p> : null}
            {item.files.length ? <p className="mt-1 break-all font-mono text-[11px] text-faint">{item.files.join(", ")}</p> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

const confidenceStyle: Record<string, string> = {
  high: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900",
  medium: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900",
  low: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900",
};

/** What a bug investigation found, at the top of the run: the cause, how sure the agent is, the fix, where to look, and the full report. */
export function RootCauseCard({ storyKey, applicationId, branch, cause, onFix }: { storyKey: string; applicationId: string; branch: string; cause: NonNullable<SavedRun["rootCause"]>; onFix?: (branches: BranchChoice) => Promise<void> }) {
  const [report, setReport] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [fixing, setFixing] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [branches, setBranches] = useState(noBranchChoice);
  const repositories = useBranches(applicationId, choosing);
  async function fix() {
    if (!onFix) return;
    setFixing(true);
    setError("");
    try {
      await onFix(branches);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The fix did not start.");
    } finally {
      setFixing(false);
    }
  }
  async function open() {
    if (report !== null) return setReport(null);
    setLoading(true);
    setError("");
    try {
      setReport((await loadRootCause(readToken(), storyKey)).markdown);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The report could not be loaded.");
    } finally {
      setLoading(false);
    }
  }
  return (
    <section className="border-b border-line bg-subtle/50 px-4 py-4 sm:px-5" aria-label="Root cause">
      <div className="flex flex-wrap items-center gap-2">
        <p className="section-title">Root cause</p>
        <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium ring-1", confidenceStyle[cause.confidence] ?? confidenceStyle.low)}>{cause.confidence} confidence</span>
      </div>
      <p className="mt-1.5 text-[15px] leading-relaxed text-ink">{cause.summary}</p>
      {cause.proposedFix ? (
        <p className="mt-2 text-sm text-muted"><span className="font-semibold text-ink">Proposed fix: </span>{cause.proposedFix}</p>
      ) : null}
      {cause.suspectFiles.length ? (
        <div className="mt-2">
          <p className="text-xs font-medium text-muted">Look at</p>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {cause.suspectFiles.map((file) => (
              <li key={file} className="rounded-md bg-surface px-2 py-0.5 font-mono text-[11px] ring-1 ring-line">{file}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {onFix ? <button type="button" className="btn btn-primary text-xs" aria-expanded={choosing} onClick={() => setChoosing(!choosing)} disabled={fixing}>Fix it and open a pull request</button> : null}
        <button type="button" className="btn btn-secondary text-xs" onClick={() => void open()} disabled={loading}>
          {loading ? "Loading" : report !== null ? "Hide the full report" : "Read the full report"}
        </button>
      </div>
      {onFix && choosing ? (
        <div className="mt-3 space-y-3 rounded-xl border border-line bg-surface p-3">
          <BranchFields value={branches} onChange={setBranches} repositories={repositories} branchDefault={branch} />
          <button type="button" className="btn btn-primary text-xs" onClick={() => void fix()} disabled={fixing || Boolean(branchProblem(branches, repositories))}>{fixing ? "Starting" : "Start the fix"}</button>
        </div>
      ) : null}
      {onFix ? <p className="field-hint">The fix starts from this root cause, with a regression test first. To question the cause before that, use Chat.</p> : null}
      {error ? <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {report !== null ? <div className="mt-3 max-h-[70vh] overflow-y-auto rounded-xl border border-line bg-surface p-4"><Markdown text={report} className="text-[13px]" /></div> : null}
    </section>
  );
}

const levelStyle: Record<string, string> = {
  evidenced: "bg-emerald-500",
  claimed: "bg-amber-400",
  failed: "bg-red-500",
  missing: "bg-slate-300 dark:bg-slate-600",
};

const levelText: Record<string, string> = { evidenced: "evidence", claimed: "claimed by the agent", failed: "contradicted", missing: "nothing links it" };

const checkNames = ["implemented", "tested", "reviewed", "deployed"];

/** Each acceptance criterion with what was proven. A dot is green only for evidence the orchestrator or a separate reviewer produced. */
function EvidencePanel({ evidence }: { evidence: EvidenceSummary }) {
  const { summary, risk } = evidence;
  return (
    <Meta label="Evidence">
      <span className="flex flex-col gap-1.5">
        <span>
          <span className={summary.verified === summary.total && summary.total > 0 ? "text-emerald-700 dark:text-emerald-400" : summary.failing ? "text-red-700 dark:text-red-400" : "text-amber-700 dark:text-amber-400"}>
            {summary.verified} of {summary.total} criteria verified
          </span>
          <span className="text-faint"> · risk {risk.level}</span>
        </span>
        {evidence.criteria.map((item) => (
          <span key={item.id} className="flex flex-col gap-0.5" title={risk.reasons.join("\n")}>
            <span className="text-ink">{item.text}</span>
            <span className="flex items-center gap-2 text-faint">
              {checkNames.map((name) => {
                const check = item.checks[name];
                return (
                  <span key={name} className="inline-flex items-center gap-1" title={`${name}: ${levelText[check.level]}${check.detail ? `. ${check.detail}` : ""}`}>
                    <span className={`inline-block h-2 w-2 rounded-full ${levelStyle[check.level]}`} />
                    {name}
                  </span>
                );
              })}
            </span>
          </span>
        ))}
        {evidence.report ? <span className="break-all font-mono text-[11px] text-faint">{evidence.report}</span> : null}
      </span>
    </Meta>
  );
}

function BriefSummary({ brief }: { brief: RunBrief }) {
  const [open, setOpen] = useState(false);
  const long = brief.notes.length > 180 || brief.notes.split("\n").length > 4;
  return (
    <div className="space-y-2.5 border-t border-line pt-4">
      <p className="section-title">Context given</p>
      {brief.notes ? (
        <div>
          <p className="flex items-center gap-1.5 text-faint"><NoteIcon size={11} /> Notes</p>
          <p className={cx("mt-1 break-words whitespace-pre-wrap text-ink", !open && long && "line-clamp-4")}>{brief.notes}</p>
          {long ? <button type="button" className="mt-1 font-medium text-brand-600 hover:underline" onClick={() => setOpen((value) => !value)}>{open ? "Show less" : "Show all"}</button> : null}
        </div>
      ) : null}
      {brief.attachments.length ? (
        <div>
          <p className="flex items-center gap-1.5 text-faint"><PaperclipIcon size={11} /> Attachments</p>
          <ul className="mt-1 space-y-0.5">
            {brief.attachments.map((file) => (
              <li key={file.name} className="flex justify-between gap-2 text-ink"><span className="truncate" title={file.name}>{file.name}</span><span className="shrink-0 text-faint">{formatSize(file.size)}</span></li>
            ))}
          </ul>
        </div>
      ) : null}
      {brief.files.length ? (
        <div>
          <p className="flex items-center gap-1.5 text-faint"><AtIcon size={11} /> Tagged files</p>
          <ul className="mt-1 space-y-0.5 font-mono">
            {brief.files.map((file) => (
              <li key={`${file.repository}/${file.path}`} className="truncate text-ink" title={`${file.repository}/${file.path}`}>
                <span className="text-faint">{file.repository}/</span>{file.path}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
