import type { BranchChoice } from "../../shared/ui/BranchFields";
import { useMemo, useRef, useState } from "react";
import { Catalog } from "../../api";
import { EventLoader } from "../../shared/hooks";
import { RunStatus, RunView, cx, issueUrl, relativeTime } from "../../shared/lib";
import { BranchIcon, CollapseIcon, ExpandIcon, ExternalIcon, PauseIcon, PlayIcon, PullRequestIcon, SearchIcon, Spinner, TerminalIcon, TicketIcon, XIcon } from "../../shared/ui/Icons";
import { LogViewer } from "./workspace/LogViewer";
import { PhaseStepper, ProgressBar, StatusBadge } from "./workspace/Progress";
import { RunWorkspace } from "./workspace/RunWorkspace";
import { RunTypeBadge } from "../../shared/runType";

type Filter = "all" | "active" | "awaiting" | "completed" | "stopped";

const filters: Array<{ id: Filter; label: string; match: (status: RunStatus) => boolean }> = [
  { id: "all", label: "All", match: () => true },
  { id: "active", label: "Running", match: (status) => status === "running" || status === "starting" },
  { id: "awaiting", label: "Needs approval", match: (status) => status === "awaiting" },
  { id: "completed", label: "Completed", match: (status) => status === "completed" },
  { id: "stopped", label: "Stopped", match: (status) => status === "stopped" || status === "paused" },
];

export interface Pending {
  id: string;
  kind: "starting" | "plan" | "ended";
}

function pendingText(kind: Pending["kind"], tracker: string) {
  if (kind === "starting") return `Loading the story from ${tracker} and preparing the branch…`;
  if (kind === "plan") return "Plan preview finished. Open it to see the stages and branch.";
  return "Ended before saving progress. Open the output to see why.";
}

interface Props {
  catalog: Catalog;
  views: RunView[];
  pending: Pending[];
  onDismiss: (id: string) => void;
  loaded: boolean;
  selectedId: string;
  onSelect: (id: string) => void;
  log: string;
  onApprove: (view: RunView) => void;
  onPause: (view: RunView) => void;
  onResume: (view: RunView) => void;
  onFix: (view: RunView, branches: BranchChoice) => Promise<void>;
  onNewRun: () => void;
  loadEvents: EventLoader;
  expanded: boolean;
  onToggleExpand: () => void;
}

export function RunsPanel({ catalog, views, pending, onDismiss, loaded, selectedId, onSelect, log, onApprove, onPause, onResume, onFix, onNewRun, loadEvents, expanded, onToggleExpand }: Props) {
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const detailRef = useRef<HTMLDivElement>(null);

  const counts = useMemo(() => {
    const count = (match: (status: RunStatus) => boolean) => views.filter((view) => match(view.status)).length;
    return {
      active: count((status) => status === "running") + pending.filter((item) => item.kind === "starting").length,
      awaiting: count((status) => status === "awaiting"),
      completed: count((status) => status === "completed"),
      stopped: count((status) => status === "stopped" || status === "paused") + pending.filter((item) => item.kind === "ended").length,
    };
  }, [views, pending]);

  const visible = views.filter((view) => {
    const rule = filters.find((item) => item.id === filter)!;
    const text = query.trim().toLowerCase();
    const haystack = `${view.run.storyKeys.join(" ")} ${view.run.branch} ${view.run.summary}`.toLowerCase();
    return rule.match(view.status) && (!text || haystack.includes(text));
  });

  const selected = views.find((view) => view.run.storyKey === selectedId) ?? views.find((view) => view.id === selectedId);
  const selectedPending = selected ? undefined : pending.find((item) => item.id === selectedId);
  const shownPending = pending.filter((item) => {
    const status: RunStatus = item.kind === "starting" ? "starting" : item.kind === "plan" ? "completed" : "stopped";
    return filters.find((rule) => rule.id === filter)!.match(status) && (!query.trim() || item.id.toLowerCase().includes(query.trim().toLowerCase()));
  });

  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Running" value={counts.active} tone="text-sky-600 dark:text-sky-400" onClick={() => setFilter("active")} active={filter === "active"} />
        <Stat label="Needs approval" value={counts.awaiting} tone="text-amber-600 dark:text-amber-400" onClick={() => setFilter("awaiting")} active={filter === "awaiting"} />
        <Stat label="Completed" value={counts.completed} tone="text-emerald-600 dark:text-emerald-400" onClick={() => setFilter("completed")} active={filter === "completed"} />
        <Stat label="Stopped" value={counts.stopped} tone="text-red-600 dark:text-red-400" onClick={() => setFilter("stopped")} active={filter === "stopped"} />
      </div>

      {selected || selectedPending ? (
        <div ref={detailRef} className="scroll-mt-20">
          <RunDetail catalog={catalog} view={selected} pending={selectedPending} log={log} loadEvents={loadEvents} expanded={expanded} onToggleExpand={onToggleExpand} onApprove={onApprove} onPause={onPause} onResume={onResume} onFix={onFix} onClose={() => onSelect("")} />
        </div>
      ) : null}

      <section className="card">
        <div className="flex flex-col gap-3 border-b border-line px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            Ticket progress
            <span className="chip px-1.5 py-0">{views.length + pending.length}</span>
          </h2>
          <div className="relative sm:w-64">
            <span className="pointer-events-none absolute inset-y-0 start-3 flex items-center text-faint"><SearchIcon size={14} /></span>
            <input className="input mt-0 py-1.5 ps-8" type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search by key, branch or title" aria-label="Search runs" />
          </div>
        </div>
        <div className="scrollbar-thin flex gap-1 overflow-x-auto border-b border-line px-4 py-2 sm:px-5" role="tablist" aria-label="Filter runs">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={filter === item.id}
              onClick={() => setFilter(item.id)}
              className={cx("shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition", filter === item.id ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink")}
            >
              {item.label}
            </button>
          ))}
        </div>

        <ul className="divide-y divide-line">
          {shownPending.map((item) => (
            <li key={item.id} className={cx("flex items-center gap-1 pe-2 transition hover:bg-subtle/70", selectedId === item.id && "bg-brand-50/60")}>
              <button type="button" onClick={() => onSelect(item.id)} className="flex min-w-0 flex-1 items-center gap-3 py-4 ps-4 text-start sm:ps-5">
                {item.kind === "starting" ? <Spinner size={16} className="shrink-0 text-sky-500" /> : <TerminalIcon size={16} className="shrink-0 text-faint" />}
                <span className="min-w-0 flex-1">
                  <span className="block font-mono text-sm font-semibold">{item.id.split("+").join(", ")}</span>
                  <span className="block text-xs text-muted">{pendingText(item.kind, catalog.tracker.label)}</span>
                </span>
                {item.kind === "starting" ? <StatusBadge status="starting" /> : item.kind === "plan" ? <span className="chip shrink-0">Plan only</span> : <StatusBadge status="stopped" />}
              </button>
              {item.kind !== "starting" ? (
                <button type="button" className="btn btn-ghost shrink-0 px-2" onClick={() => onDismiss(item.id)} aria-label={`Dismiss ${item.id}`}><XIcon size={14} /></button>
              ) : null}
            </li>
          ))}
          {visible.map((view) => (
            <li key={view.run.storyKey}>
              <RunCard
                catalog={catalog}
                view={view}
                selected={selected?.run.storyKey === view.run.storyKey}
                onSelect={() => {
                  onSelect(view.run.storyKey);
                  window.requestAnimationFrame(() => detailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
                }}
                onApprove={() => onApprove(view)}
                onPause={() => onPause(view)}
                onResume={() => onResume(view)}
              />
            </li>
          ))}
        </ul>

        {!loaded ? (
          <div className="flex items-center justify-center gap-2 px-5 py-12 text-sm text-muted"><Spinner size={15} /> Loading runs…</div>
        ) : visible.length === 0 && shownPending.length === 0 ? (
          <EmptyState hasRuns={views.length > 0} filtered={filter !== "all" || Boolean(query)} onReset={() => { setFilter("all"); setQuery(""); }} onNewRun={onNewRun} />
        ) : null}
      </section>
    </div>
  );
}

function Stat({ label, value, tone, onClick, active }: { label: string; value: number; tone: string; onClick: () => void; active: boolean }) {
  return (
    <button type="button" onClick={onClick} className={cx("card px-4 py-3 text-start transition hover:border-line-strong", active && "ring-2 ring-brand-500/40")}>
      <span className={cx("block text-2xl font-semibold tabular-nums", value ? tone : "text-faint")}>{value}</span>
      <span className="mt-0.5 block text-xs font-medium text-muted">{label}</span>
    </button>
  );
}

function EmptyState({ hasRuns, filtered, onReset, onNewRun }: { hasRuns: boolean; filtered: boolean; onReset: () => void; onNewRun: () => void }) {
  if (hasRuns && filtered) {
    return (
      <div className="px-5 py-12 text-center">
        <p className="text-sm font-medium">No runs match this filter</p>
        <button type="button" className="btn btn-ghost mt-2 text-xs" onClick={onReset}>Clear filters</button>
      </div>
    );
  }
  return (
    <div className="flex flex-col items-center px-5 py-14 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-brand-50 text-brand-600 ring-1 ring-brand-100"><TicketIcon size={20} /></span>
      <p className="mt-3 text-sm font-semibold">No runs yet</p>
      <p className="mt-1 max-w-xs text-xs text-muted">Start a run with a story key. Each stage — analysis, development, testing and the pull request — shows up here as it completes.</p>
      <button type="button" className="btn btn-secondary mt-4 text-xs lg:hidden" onClick={onNewRun}>Start a run</button>
    </div>
  );
}

function RunCard({ catalog, view, selected, onSelect, onApprove, onPause, onResume }: { catalog: Catalog; view: RunView; selected: boolean; onSelect: () => void; onApprove: () => void; onPause: () => void; onResume: () => void }) {
  const { run } = view;
  return (
    <div className={cx("group relative px-4 py-4 transition sm:px-5", selected ? "bg-brand-50/60" : "hover:bg-subtle/70")}>
      {selected ? <span className="absolute inset-y-0 start-0 w-0.5 bg-brand-500" /> : null}
      <div className="flex items-start justify-between gap-3">
        <button type="button" onClick={onSelect} className="min-w-0 flex-1 text-start after:absolute after:inset-0 after:content-['']" aria-label={`Show progress for ${run.storyKeys.join(", ")}`}>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-mono text-sm font-semibold text-ink">{run.storyKeys.join(" + ")}</span>
            <RunTypeBadge run={run} />
            {catalog.applications.length > 1 && run.applicationId ? (
              <span className="chip px-1.5 py-0 text-[10px]">{catalog.applications.find((app) => app.id === run.applicationId)?.name ?? run.applicationId}</span>
            ) : null}
          </span>
          <span className="mt-0.5 block truncate text-sm text-muted">{run.summary || "Story title appears once the next run starts."}</span>
        </button>
        <StatusBadge status={view.status} />
      </div>

      <div className="mt-3.5">
        <PhaseStepper view={view} />
      </div>
      <div className="mt-3 flex items-center gap-3">
        <div className="flex-1"><ProgressBar view={view} /></div>
        <span className="shrink-0 text-xs font-medium text-muted tabular-nums">{view.done}/{view.total}</span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted">
        <span className={cx("font-medium", view.status === "awaiting" && "text-amber-700 dark:text-amber-400", view.status === "running" && "text-sky-700 dark:text-sky-400", view.status === "stopped" && "text-red-600 dark:text-red-400")}>
          {view.status === "stopped" ? (view.run.hold === "cancelled" ? `Cancelled before ${view.current}` : `Stopped during ${view.current}`) : view.status === "paused" ? `Paused before ${view.current}` : view.current}
        </span>
        <span className="flex min-w-0 items-center gap-1"><BranchIcon size={12} className="shrink-0" /><span className="truncate font-mono">{run.branch}</span>{run.base ? <span className="hidden truncate font-mono text-faint sm:inline">→ {run.base}</span> : null}</span>
        <span title={new Date(run.updatedAt).toLocaleString()}>{relativeTime(run.updatedAt)}</span>
      </div>

      {view.status === "awaiting" || view.status === "running" || view.status === "paused" || view.status === "stopped" || run.pullRequests.some((pr) => pr.url) ? (
        <div className="relative z-10 mt-3 flex flex-wrap items-center gap-2">
          {view.status === "awaiting" ? (
            <button type="button" className="btn btn-primary px-3 py-1.5 text-xs" onClick={onApprove}><PauseIcon size={12} /> Review and approve</button>
          ) : null}
          {view.status === "running" ? (
            <button type="button" className="btn px-3 py-1.5 text-xs" onClick={onPause}><PauseIcon size={12} /> Pause</button>
          ) : null}
          {view.status === "paused" ? (
            <button type="button" className="btn btn-primary px-3 py-1.5 text-xs" onClick={onResume}><PlayIcon size={12} /> Resume</button>
          ) : null}
          {view.status === "stopped" ? (
            <button type="button" className="btn btn-primary px-3 py-1.5 text-xs" onClick={onResume}><PlayIcon size={12} /> Try this step again</button>
          ) : null}
          {run.pullRequests.filter((pr) => pr.url).map((pr) => (
            <a key={pr.url} href={pr.url} target="_blank" rel="noreferrer" className="btn btn-secondary px-2.5 py-1 text-xs"><PullRequestIcon size={12} /> {pr.repository}</a>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function RunDetail({ catalog, view, pending, log, loadEvents, expanded, onToggleExpand, onApprove, onPause, onResume, onFix, onClose }: {
  catalog: Catalog;
  view?: RunView;
  pending?: Pending;
  log: string;
  loadEvents: EventLoader;
  expanded: boolean;
  onToggleExpand?: () => void;
  onApprove: (view: RunView) => void;
  onPause: (view: RunView) => void;
  onResume: (view: RunView) => void;
  onFix: (view: RunView, branches: BranchChoice) => Promise<void>;
  onClose: () => void;
}) {
  const keys = view ? view.run.storyKeys : (pending?.id ?? "").split("+");
  return (
    <section className="card overflow-hidden" aria-label={`Run details for ${keys.join(", ")}`}>
      <div className="flex items-start justify-between gap-3 border-b border-line px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {keys.map((key) => (
              <a key={key} href={issueUrl(catalog, key)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-base font-semibold text-ink hover:text-brand-600 hover:underline">
                {key}<ExternalIcon size={12} className="text-faint" />
              </a>
            ))}
            {view ? <StatusBadge status={view.status} /> : pending?.kind === "plan" ? <span className="chip">Plan only</span> : <StatusBadge status={pending?.kind === "ended" ? "stopped" : "starting"} />}
          </div>
          <p className="mt-1 text-sm text-muted">{view?.run.summary || (pending ? pendingText(pending.kind, catalog.tracker.label) : "")}</p>
        </div>
        <div className="-mt-1 -me-2 flex shrink-0">
          {onToggleExpand ? (
            <button type="button" className="btn btn-ghost hidden px-2 lg:inline-flex" onClick={onToggleExpand} aria-pressed={expanded} title={expanded ? "Show the run form again" : "Use the full width"}>
            {expanded ? <CollapseIcon size={15} /> : <ExpandIcon size={15} />}
          </button>
          ) : null}
          <button type="button" className="btn btn-ghost px-2" onClick={onClose} aria-label="Close run details"><XIcon size={16} /></button>
        </div>
      </div>

      {view ? (
        <RunWorkspace catalog={catalog} view={view} log={log} loadEvents={loadEvents} onApprove={onApprove} onPause={onPause} onResume={onResume} onFix={onFix} />
      ) : (
        <div className="grid md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
          <div className="border-b border-line px-4 py-4 sm:px-5 md:border-e md:border-b-0">
            {pending?.kind === "starting" ? (
              <div className="flex items-center gap-2 text-sm text-muted"><Spinner size={15} /> Preparing the run…</div>
            ) : (
              <p className="text-sm text-muted">{pending?.kind === "plan" ? "A plan-only run makes no changes. The planned stages are listed in the output." : "No progress was saved. The output shows the error."}</p>
            )}
          </div>
          <LogViewer log={log} live={pending?.kind === "starting"} />
        </div>
      )}
    </section>
  );
}

