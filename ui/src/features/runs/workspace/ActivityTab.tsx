import { useEffect, useMemo, useRef, useState } from "react";
import { Catalog } from "../../../api";
import { RunView, cx, issueUrl, statusMeta } from "../../../shared/lib";
import { FeedItem, Timeline, ToolItem, formatDuration, since } from "./timeline";
import { AlertIcon, ArrowDownIcon, BotIcon, BranchIcon, CheckIcon, ChevronIcon, EyeIcon, FlaskIcon, ListChecksIcon, PauseIcon, PlayIcon, SearchIcon, SparklesIcon, Spinner, TicketIcon, XIcon } from "../../../shared/ui/Icons";
import { Markdown } from "../../../shared/ui/Markdown";
import { ListenButton } from "../../voice/ListenButton";
import { TypingDots, kindStyle } from "./RunParts";
import { SuiteList } from "./TestsTab";
import { AddContextButton } from "./AddContextDialog";

/** A run in a few spoken sentences: where it is, what it is doing, and what the person can do about it. */
export function runSpeech(view: RunView, timeline: Timeline, catalog: Catalog) {
  const phase = view.phases.find((item) => item.state === "active" || item.state === "waiting" || item.state === "failed");
  const label = phase ? catalog.phaseLabels[phase.id] ?? phase.label : "";
  const doing = timeline.running?.title ?? (timeline.lastMessage ? timeline.lastMessage.text.replace(/\s+/g, " ").slice(0, 160) : "");
  const status = statusMeta[view.status].label.toLowerCase();
  const ask = view.status === "awaiting" ? " It is waiting for your approval." : view.status === "stopped" ? " Open it to see why it stopped." : "";
  return `${view.run.storyKey} is ${status}. ${view.done} of ${view.total} steps are done.${label ? ` ${view.status === "completed" ? "Last step" : "Now"}: ${label}.` : ""}${doing ? ` ${doing}.` : ""}${ask}`;
}

export function NowBanner({ view, timeline, now, catalog, onApprove, onPause, onResume }: { view: RunView; timeline: Timeline; now: number; catalog: Catalog; onApprove: () => void; onPause: () => void; onResume: () => void }) {
  const phaseLabel = (id?: string) => (id ? catalog.phaseLabels[id] ?? id : "");
  if (view.status === "running") {
    const running = timeline.running;
    const activePhase = view.phases.find((phase) => phase.state === "active");
    const phaseTiming = activePhase ? timeline.phases[activePhase.id] : undefined;
    const style = running ? kindStyle[running.kind] : null;
    return (
      <div className="relative overflow-hidden border-b border-line bg-gradient-to-r from-sky-50 via-surface to-surface px-4 py-3.5 sm:px-5 dark:from-sky-950/40">
        <div className="absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-sky-100 dark:bg-sky-950">
          <div className="h-full w-1/3 animate-indeterminate rounded-full bg-sky-500" />
        </div>
        <div className="flex items-center gap-3">
          <span className={cx("relative flex size-9 shrink-0 items-center justify-center rounded-xl", style?.tone ?? "bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300")}>
            {style ? style.icon(16) : <SparklesIcon size={16} />}
            <span className="absolute -top-0.5 -right-0.5 flex size-2.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-sky-400 opacity-75" />
              <span className="relative inline-flex size-2.5 rounded-full bg-sky-500" />
            </span>
          </span>
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-sm font-semibold text-ink">
              <span className="truncate">{running ? running.title : "Thinking"}</span>
              {running ? <span className="shrink-0 font-mono text-xs font-normal text-muted tabular-nums">{formatDuration(since(running.at, now))}</span> : <TypingDots />}
            </p>
            <p className="truncate font-mono text-xs text-muted">
              {running?.command ? `$ ${running.command}` : running?.target ?? (timeline.lastMessage ? timeline.lastMessage.text.replace(/\s+/g, " ").slice(0, 160) : "Preparing the next step…")}
            </p>
          </div>
          <div className="hidden shrink-0 text-end sm:block">
            <p className="text-xs font-medium text-ink">{activePhase?.label ?? "Starting"}</p>
            <p className="font-mono text-[11px] text-muted tabular-nums">{phaseTiming ? formatDuration(since(phaseTiming.startedAt, now)) : ""}</p>
          </div>
          <ListenButton text={() => runSpeech(view, timeline, catalog)} label="Listen" />
          <AddContextButton view={view} catalog={catalog} />
          <button type="button" className="btn shrink-0 text-xs" title="The current stage finishes, then the run stops." onClick={onPause}><PauseIcon size={12} /> Pause</button>
        </div>
      </div>
    );
  }
  if (view.status === "awaiting") {
    return (
      <div className="flex flex-col gap-3 border-b border-amber-200 bg-amber-50 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5 dark:border-amber-900 dark:bg-amber-950/40">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-100 text-amber-700 dark:bg-amber-900/60 dark:text-amber-300"><PauseIcon size={16} /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-amber-900 dark:text-amber-200">Waiting for your approval</p>
          <p className="text-xs text-amber-800/80 dark:text-amber-300/80">{phaseLabel(view.run.pendingGate)}. Review the changes and tests, then approve to continue.</p>
        </div>
        <AddContextButton view={view} catalog={catalog} />
        <button type="button" className="btn btn-primary shrink-0 text-xs" onClick={onApprove}>Review and approve</button>
      </div>
    );
  }
  if (view.status === "stopped") {
    const failure = [...timeline.feed].reverse().find((item) => (item.type === "phase" && item.status === "failed") || (item.type === "run_end" && item.status === "failed"));
    const message = failure && "message" in failure ? failure.message : undefined;
    return (
      <div className="flex flex-col gap-3 border-b border-red-200 bg-red-50 px-4 py-3.5 sm:flex-row sm:items-center sm:px-5 dark:border-red-900 dark:bg-red-950/40">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-red-100 text-red-600 dark:bg-red-900/60 dark:text-red-300"><AlertIcon size={16} /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-red-800 dark:text-red-200">Stopped during {view.current}</p>
          <p className="mt-0.5 line-clamp-3 text-xs text-red-700/90 dark:text-red-300/90">{view.run.error || message || "The run ended before this stage finished. Try this stage again; finished stages stay done."}</p>
        </div>
        <AddContextButton view={view} catalog={catalog} />
        <button type="button" className="btn btn-primary shrink-0 text-xs" onClick={onResume}><PlayIcon size={12} /> Try this step again</button>
      </div>
    );
  }
  if (view.status === "paused") {
    return (
      <div className="flex flex-col gap-3 border-b border-line bg-subtle px-4 py-3.5 sm:flex-row sm:items-center sm:px-5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"><PauseIcon size={16} /></span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-ink">Paused</p>
          <p className="text-xs text-muted">Finished stages stay done. Resume continues from {view.current}.</p>
        </div>
        <AddContextButton view={view} catalog={catalog} />
        <button type="button" className="btn btn-primary shrink-0 text-xs" onClick={onResume}><PlayIcon size={12} /> Resume</button>
      </div>
    );
  }
  if (view.status === "completed" && timeline.start) {
    const total = timeline.end ? since(timeline.start.at, new Date(timeline.end.at).getTime()) : 0;
    return (
      <div className="flex items-center gap-3 border-b border-emerald-200 bg-gradient-to-r from-emerald-50 to-surface px-4 py-3.5 sm:px-5 dark:border-emerald-900 dark:from-emerald-950/40">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-emerald-500 text-white"><CheckIcon size={16} strokeWidth={3} /></span>
        <div>
          <p className="text-sm font-semibold text-ink">All stages finished{total ? ` in ${formatDuration(total)}` : ""}</p>
          <p className="text-xs text-muted">{timeline.files.length} {timeline.files.length === 1 ? "file" : "files"} changed · {timeline.testRuns.length} test {timeline.testRuns.length === 1 ? "run" : "runs"} · {timeline.subtasks.length} {catalog.tracker.label} {timeline.subtasks.length === 1 ? "subtask" : "subtasks"}</p>
        </div>
        {/* A step can still be added, such as integration tests, until the change is merged or deployed. */}
        {view.run.merges?.length || view.run.deployments?.length ? null : <AddContextButton view={view} catalog={catalog} className="btn ms-auto shrink-0 text-xs" />}
      </div>
    );
  }
  return null;
}

export function StageRail({ view, timeline, now, selected, onSelect }: { view: RunView; timeline: Timeline; now: number; selected: string; onSelect: (id: string) => void }) {
  return (
    <ol className="scrollbar-thin flex items-stretch gap-1.5 overflow-x-auto px-4 py-3 sm:px-5" aria-label="Stages">
      {view.phases.map((phase, index) => {
        const timing = timeline.phases[phase.id];
        const duration = timing?.durationMs ?? (phase.state === "active" && timing ? since(timing.startedAt, now) : undefined);
        const gate = phase.id.startsWith("gate_");
        return (
          <li key={phase.id} className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => onSelect(phase.id)}
              title={`Show ${phase.label} in the activity`}
              className={cx(
                "flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start transition",
                selected === phase.id ? "border-brand-500 ring-2 ring-brand-500/20" : "border-line hover:border-line-strong",
                phase.state === "active" && "border-sky-300 bg-sky-50 dark:border-sky-800 dark:bg-sky-950/40",
                phase.state === "waiting" && "border-amber-300 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40",
                phase.state === "failed" && "border-red-300 bg-red-50 dark:border-red-800 dark:bg-red-950/40"
              )}
            >
              <span
                className={cx(
                  "flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
                  phase.state === "done" && "bg-emerald-500 text-white",
                  phase.state === "active" && "bg-sky-500 text-white",
                  phase.state === "waiting" && "bg-amber-500 text-white",
                  phase.state === "failed" && "bg-red-500 text-white",
                  phase.state === "pending" && "border border-line-strong text-faint"
                )}
              >
                {phase.state === "done" ? <CheckIcon size={11} strokeWidth={3} /> : phase.state === "active" ? <Spinner size={11} /> : phase.state === "waiting" ? <PauseIcon size={9} /> : phase.state === "failed" ? <XIcon size={11} strokeWidth={3} /> : gate ? <PauseIcon size={9} /> : index + 1}
              </span>
              <span className="min-w-0">
                <span className={cx("block text-xs font-medium whitespace-nowrap", phase.state === "pending" ? "text-muted" : "text-ink")}>{phase.label}</span>
                <span className="block font-mono text-[10px] text-faint tabular-nums">{duration !== undefined ? formatDuration(duration) : phase.state === "waiting" ? "waiting" : "—"}</span>
              </span>
            </button>
            {index < view.phases.length - 1 ? <span className={cx("h-px w-3 shrink-0", phase.state === "done" ? "bg-emerald-400" : "bg-line-strong")} /> : null}
          </li>
        );
      })}
    </ol>
  );
}

// ---- Activity ----

type Row = FeedItem | { type: "explore"; seq: number; items: ToolItem[] };

/** Consecutive finished reads and searches fold into one "Explored" row, the way a person skims code. */
function groupRows(feed: FeedItem[]): Row[] {
  const rows: Row[] = [];
  for (const item of feed) {
    const quiet = item.type === "tool" && (item.kind === "read" || item.kind === "search") && item.status !== "running";
    const previous = rows.at(-1);
    if (quiet && previous?.type === "explore") previous.items.push(item as ToolItem);
    else if (quiet && previous?.type === "tool" && (previous.kind === "read" || previous.kind === "search") && previous.status !== "running") {
      rows[rows.length - 1] = { type: "explore", seq: previous.seq, items: [previous, item as ToolItem] };
    } else rows.push(item);
  }
  return rows;
}

export function ActivityFeed({ catalog, timeline, live, now, stage, onClearStage }: { catalog: Catalog; timeline: Timeline; live: boolean; now: number; stage: string; onClearStage: () => void }) {
  const [follow, setFollow] = useState(true);
  const scroller = useRef<HTMLDivElement>(null);
  const feed = stage ? timeline.feed.filter((item) => ("phase" in item && item.phase === stage)) : timeline.feed;
  const rows = useMemo(() => groupRows(feed), [feed]);

  useEffect(() => {
    if (follow && live && scroller.current) scroller.current.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [rows.length, follow, live]);

  return (
    <div className="relative">
      {stage ? (
        <div className="flex items-center justify-between gap-2 border-b border-line bg-subtle/60 px-4 py-1.5 text-xs text-muted">
          <span>Showing <span className="font-medium text-ink">{catalog.phaseLabels[stage] ?? stage}</span></span>
          <button type="button" className="font-medium text-brand-600 hover:underline" onClick={onClearStage}>Show all stages</button>
        </div>
      ) : null}
      <div
        ref={scroller}
        onWheel={(event) => { if (event.deltaY < 0) setFollow(false); }}
        className="scrollbar-thin max-h-[36rem] overflow-y-auto px-3 py-3 sm:px-4"
        aria-live="polite"
      >
        {rows.length === 0 ? (
          <p className="py-16 text-center text-sm text-muted">{live ? "Waiting for the agent's first step…" : "Nothing was recorded for this stage."}</p>
        ) : (
          <ol className="space-y-1">
            {rows.map((row) => (
              <li key={`${row.type}-${row.seq}`}><FeedRow catalog={catalog} row={row} now={now} /></li>
            ))}
            {live && !timeline.running ? (
              <li className="flex items-center gap-2 py-2 ps-1 text-xs text-muted"><span className="flex size-6 items-center justify-center"><TypingDots /></span>Thinking…</li>
            ) : null}
          </ol>
        )}
      </div>
      {live && !follow ? (
        <button type="button" onClick={() => setFollow(true)} className="btn btn-secondary absolute end-4 bottom-3 px-2.5 py-1 text-xs shadow-md">
          <ArrowDownIcon size={12} /> Follow live
        </button>
      ) : null}
    </div>
  );
}

function FeedRow({ catalog, row, now }: { catalog: Catalog; row: Row; now: number }) {
  switch (row.type) {
    case "explore":
      return <ExploreRow items={row.items} />;
    case "tool":
      return <ToolRow item={row} now={now} />;
    case "phase":
      return (
        <div className="flex items-center gap-2 pt-3 pb-1 first:pt-0">
          <span className={cx("flex size-5 items-center justify-center rounded-full", row.status === "done" ? "bg-emerald-500 text-white" : row.status === "failed" ? "bg-red-500 text-white" : "bg-sky-500 text-white")}>
            {row.status === "done" ? <CheckIcon size={11} strokeWidth={3} /> : row.status === "failed" ? <XIcon size={11} strokeWidth={3} /> : <Spinner size={11} />}
          </span>
          <span className="text-xs font-semibold tracking-wide text-ink uppercase">{catalog.phaseLabels[row.phase] ?? row.phase}</span>
          <span className="h-px flex-1 bg-line" />
          <span className="font-mono text-[11px] text-faint tabular-nums">{row.durationMs !== undefined ? formatDuration(row.durationMs) : formatDuration(since(row.at, now))}</span>
        </div>
      );
    case "message":
      return <MessageRow text={row.text} />;
    case "log":
      return (
        <p className={cx("flex items-start gap-2 py-0.5 ps-1 text-xs", row.level === "info" ? "text-muted" : "text-amber-700 dark:text-amber-400")}>
          <span className={cx("mt-1.5 size-1.5 shrink-0 rounded-full", row.level === "info" ? "bg-line-strong" : "bg-amber-500")} />
          <span className="min-w-0 break-words">{row.text}</span>
        </p>
      );
    case "subtask":
      return (
        <a href={issueUrl(catalog, row.key)} target="_blank" rel="noreferrer" className="group flex items-center gap-2 rounded-lg px-1 py-1 text-xs hover:bg-subtle">
          <span className="flex size-6 items-center justify-center rounded-lg bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300"><TicketIcon size={12} /></span>
          <span className="hidden shrink-0 text-muted sm:inline">Created {catalog.tracker.label} subtask</span>
          <span className="shrink-0 font-mono font-semibold text-ink group-hover:text-brand-600">{row.key}</span>
          <span className="min-w-0 truncate text-faint">{row.title}</span>
        </a>
      );
    case "report":
      return <ReportRow catalog={catalog} row={row} />;
    case "integration":
      return (
        <div className={cx("my-1 rounded-lg border px-3 py-2.5", row.passed ? "border-emerald-200 bg-emerald-50/60 dark:border-emerald-900 dark:bg-emerald-950/30" : "border-red-200 bg-red-50/60 dark:border-red-900 dark:bg-red-950/30")}>
          <p className="flex items-center gap-2 text-xs font-semibold text-ink">
            <FlaskIcon size={13} /> Integration suites, run {row.attempt}: {row.passed ? "passed" : "failing"}
            <span className="font-normal text-faint">{row.verifiedBy === "agent" ? "reported by the agent" : "run by the orchestrator"}</span>
          </p>
          <SuiteList suites={row.suites} />
        </div>
      );
    case "gate":
      return (
        <div className="my-1 flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <PauseIcon size={13} className="mt-0.5 shrink-0" /> {row.message}
        </div>
      );
    case "run_start":
      return (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-subtle px-3 py-2 text-xs text-muted">
          <SparklesIcon size={13} className="text-brand-600" />
          <span className="font-medium text-ink">Run started{row.attempt > 1 ? ` · attempt ${row.attempt}` : ""}</span>
          <span>{row.engine === "claude" ? "Claude" : "Cursor"}{row.auth ? ` · ${row.auth}` : ""}</span>
          <span className="flex items-center gap-1 font-mono"><BranchIcon size={11} />{row.branch} → {row.base}</span>
        </div>
      );
    case "run_end":
      return (
        <div className={cx("mt-2 flex items-start gap-2 rounded-lg px-3 py-2 text-xs", row.status === "completed" ? "bg-emerald-50 text-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300" : row.status === "waiting" ? "bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" : "bg-red-50 text-red-800 dark:bg-red-950/40 dark:text-red-300")}>
          {row.status === "completed" ? <CheckIcon size={13} className="mt-0.5 shrink-0" /> : row.status === "waiting" ? <PauseIcon size={13} className="mt-0.5 shrink-0" /> : <AlertIcon size={13} className="mt-0.5 shrink-0" />}
          <span className="min-w-0 break-words">{row.status === "completed" ? "Run complete." : row.message ?? (row.status === "waiting" ? "Paused for approval." : "The run stopped.")}</span>
        </div>
      );
  }
}

function ToolRow({ item, now }: { item: ToolItem; now: number }) {
  const [open, setOpen] = useState(false);
  const style = kindStyle[item.kind];
  const expandable = Boolean(item.command || item.output);
  const body = (
    <>
      <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-lg", style.tone)}>{style.icon(12)}</span>
      <span className="min-w-0 flex-1 truncate text-xs">
        <span className="font-medium text-ink">{item.title}</span>
        {item.target ? <span className="ms-1.5 font-mono text-faint">{item.target}</span> : null}
        {item.command && !item.target ? <span className="ms-1.5 font-mono text-faint">{item.command}</span> : null}
      </span>
      {item.added || item.removed ? (
        <span className="shrink-0 font-mono text-[11px]">
          {item.added ? <span className="text-emerald-600 dark:text-emerald-400">+{item.added}</span> : null}
          {item.removed ? <span className="ms-1 text-red-600 dark:text-red-400">−{item.removed}</span> : null}
        </span>
      ) : null}
      {item.test ? <TestChip test={item.test} errored={item.status === "failed" && !item.test.failed} /> : null}
      <span className="flex w-14 shrink-0 items-center justify-end gap-1 font-mono text-[11px] text-faint tabular-nums">
        {item.status === "running" ? (
          <><Spinner size={11} className="text-sky-500" />{formatDuration(since(item.at, now))}</>
        ) : item.status === "failed" ? (
          <><XIcon size={11} className="text-red-500" />{item.durationMs !== undefined ? formatDuration(item.durationMs) : ""}</>
        ) : (
          <>{item.durationMs !== undefined && item.durationMs >= 1000 ? formatDuration(item.durationMs) : ""}<CheckIcon size={11} className="text-emerald-500" /></>
        )}
      </span>
      {expandable ? <ChevronIcon size={13} className={cx("shrink-0 text-faint transition", open && "rotate-180")} /> : null}
    </>
  );
  return (
    <div className={cx("rounded-lg transition", item.status === "running" && "bg-sky-50/70 ring-1 ring-sky-200 dark:bg-sky-950/30 dark:ring-sky-900", item.status === "failed" && item.kind !== "read" && "bg-red-50/50 dark:bg-red-950/20")}>
      {expandable ? (
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-start hover:bg-subtle/80">{body}</button>
      ) : (
        <div className="flex items-center gap-2 px-1 py-1">{body}</div>
      )}
      {open ? (
        <pre className="scrollbar-thin mx-1 mb-1.5 ms-9 max-h-64 overflow-auto rounded-lg bg-[#0d1117] px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-300">
          {item.command ? <span className="text-emerald-400">$ {item.command}{"\n"}</span> : null}
          {item.output ?? (item.status === "running" ? "Running…" : "No output was captured.")}
        </pre>
      ) : null}
    </div>
  );
}

function TestChip({ test, errored }: { test: NonNullable<ToolItem["test"]>; errored: boolean }) {
  const tone = test.failed
    ? "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"
    : errored
      ? "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-900"
      : "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900";
  return (
    <span className={cx("shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ring-1 ring-inset", tone)} title={errored ? "Exited with an error, for example a suite that could not load" : undefined}>
      {test.failed ? `${test.failed} failed · ` : ""}{test.passed} passed{errored ? " · errors" : ""}
    </span>
  );
}

function ExploreRow({ items }: { items: ToolItem[] }) {
  const [open, setOpen] = useState(false);
  const reads = items.filter((item) => item.kind === "read").length;
  const searches = items.length - reads;
  const label = [reads ? `${reads} ${reads === 1 ? "file" : "files"}` : "", searches ? `${searches} ${searches === 1 ? "search" : "searches"}` : ""].filter(Boolean).join(", ");
  return (
    <div>
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-start text-xs hover:bg-subtle/80">
        <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-lg", kindStyle.read.tone)}><EyeIcon size={12} /></span>
        <span className="font-medium text-ink">Explored the code</span>
        <span className="text-faint">{label}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-faint">{items.map((item) => item.target?.split("/").pop()).filter(Boolean).slice(0, 4).join(", ")}</span>
        <ChevronIcon size={13} className={cx("shrink-0 text-faint transition", open && "rotate-180")} />
      </button>
      {open ? (
        <ul className="mb-1 ms-9 space-y-0.5 border-s border-line ps-3">
          {items.map((item) => (
            <li key={item.id} className="flex items-center gap-2 text-[11px]">
              {item.kind === "read" ? <EyeIcon size={11} className="shrink-0 text-faint" /> : <SearchIcon size={11} className="shrink-0 text-faint" />}
              <span className="truncate font-mono text-muted">{item.kind === "read" ? item.target : item.title.replace(/^Searching for /, "")}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function MessageRow({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 700 || text.split("\n").length > 14;
  return (
    <div className="flex gap-2 py-1">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-lg bg-brand-50 text-brand-600 ring-1 ring-brand-100"><BotIcon size={12} /></span>
      <div className="min-w-0 flex-1 rounded-xl rounded-tl-sm border border-line bg-surface px-3 py-2 shadow-xs">
        <div className={cx("relative", long && !open && "max-h-56 overflow-hidden")}>
          <Markdown text={text} className="text-[13px]" />
          {long && !open ? <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-surface" /> : null}
        </div>
        {long ? (
          <button type="button" onClick={() => setOpen((value) => !value)} className="mt-1 text-xs font-medium text-brand-600 hover:underline">{open ? "Show less" : "Show more"}</button>
        ) : null}
      </div>
    </div>
  );
}

function ReportRow({ catalog, row }: { catalog: Catalog; row: Extract<FeedItem, { type: "report" }> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="my-1.5 rounded-xl border border-line bg-subtle/50">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-start">
        <ListChecksIcon size={13} className="text-brand-600" />
        <span className="text-xs font-semibold text-ink">{row.phase ? `${catalog.phaseLabels[row.phase] ?? row.phase} report` : "Stage report"}</span>
        <span className="min-w-0 flex-1 truncate text-xs text-muted">{row.summary}</span>
        <span className="hidden shrink-0 gap-1 sm:flex">
          {row.filesChanged.length ? <span className="chip px-1.5 py-0 text-[10px]">{row.filesChanged.length} files</span> : null}
          {row.testsExecuted.length ? <span className="chip px-1.5 py-0 text-[10px]">{row.testsExecuted.length} test commands</span> : null}
        </span>
        <ChevronIcon size={13} className={cx("shrink-0 text-faint transition", open && "rotate-180")} />
      </button>
      {open ? (
        <div className="space-y-3 border-t border-line px-3 py-3 text-xs">
          {row.summary ? <Markdown text={row.summary} className="text-[13px]" /> : null}
          {row.testResults ? (
            <div>
              <p className="section-title mb-1">Test results</p>
              <Markdown text={row.testResults} className="text-[13px]" />
            </div>
          ) : null}
          {row.filesChanged.length ? (
            <div>
              <p className="section-title mb-1">Files changed</p>
              <ul className="space-y-0.5 font-mono text-muted">{row.filesChanged.map((file) => <li key={file}>{file}</li>)}</ul>
            </div>
          ) : null}
          {row.risks.length ? (
            <div>
              <p className="section-title mb-1">Remaining risks</p>
              <ul className="list-disc space-y-0.5 ps-4 text-muted">{row.risks.map((risk) => <li key={risk}>{risk}</li>)}</ul>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
