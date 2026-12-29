import type { BranchChoice } from "../../../shared/ui/BranchFields";
import { ReactNode, useEffect, useMemo, useState } from "react";
import { Catalog } from "../../../api";
import { EventLoader, useNow, useRunEvents } from "../../../shared/hooks";
import { RunView, cx } from "../../../shared/lib";
import { buildTimeline, formatDuration, latestTests, since } from "./timeline";
import { ActivityIcon, ChatIcon, ClockIcon, DiffIcon, FlaskIcon, FileIcon, ListChecksIcon, Spinner, TerminalIcon } from "../../../shared/ui/Icons";
import { LogViewer } from "./LogViewer";
import { useReadable } from "../../voice/VoiceProvider";
import { ActivityFeed, NowBanner, StageRail, runSpeech } from "./ActivityTab";
import { ChangesPanel } from "./ChangesTab";
import { PlanPanel } from "./PlanTab";
import { DocumentsPanel } from "./DocumentsTab";
import { ChatPanel } from "./ChatTab";
import { Count, NoTimeline, Stat, TestBadge, TestFigure } from "./RunParts";
import { NewScenariosCard, RootCauseCard, RunSidebar } from "./RunSidebar";
import { TestsPanel } from "./TestsTab";

type Tab = "activity" | "chat" | "tests" | "changes" | "plan" | "documents" | "output";

interface Props {
  catalog: Catalog;
  view: RunView;
  log: string;
  loadEvents: EventLoader;
  onApprove: (view: RunView) => void;
  onPause: (view: RunView) => void;
  onResume: (view: RunView) => void;
  onFix: (view: RunView, branches: BranchChoice) => Promise<void>;
}

export function RunWorkspace({ catalog, view, log, loadEvents, onApprove, onPause, onResume, onFix }: Props) {
  const live = view.status === "running";
  const { events, loaded } = useRunEvents(loadEvents, view.run.storyKey, live);
  const [attemptSeq, setAttemptSeq] = useState<number | undefined>();
  const timeline = useMemo(() => buildTimeline(events, attemptSeq), [events, attemptSeq]);
  const now = useNow(live);
  const [tab, setTab] = useState<Tab>("activity");
  const [stage, setStage] = useState<string>("");
  const hasEvents = events.length > 0;
  // What "read it aloud" says about this run.
  useReadable(runSpeech(view, timeline, catalog));

  useEffect(() => setAttemptSeq(undefined), [view.run.storyKey]);
  // Runs recorded before the timeline existed only have their output.
  useEffect(() => {
    if (loaded && !hasEvents) setTab("output");
  }, [loaded, hasEvents]);

  const unit = latestTests(timeline.testRuns, "unit");
  const integration = latestTests(timeline.testRuns, "integration");
  const lines = timeline.files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
  const doneItems = timeline.plan.filter((item) => item.status === "completed").length;

  const tabs: Array<{ id: Tab; label: string; icon: ReactNode; badge?: ReactNode }> = [
    { id: "activity", label: "Activity", icon: <ActivityIcon size={14} />, badge: live ? <span className="size-1.5 animate-pulse-soft rounded-full bg-sky-500" /> : undefined },
    { id: "chat", label: "Chat", icon: <ChatIcon size={14} />, badge: view.status === "awaiting" ? <span className="size-1.5 rounded-full bg-amber-500" title="Waiting for your approval" /> : undefined },
    {
      id: "tests",
      label: "Tests",
      icon: <FlaskIcon size={14} />,
      badge: timeline.testRuns.length ? <TestBadge failed={unit.failed + integration.failed} passed={unit.passed + integration.passed} errored={unit.errored || integration.errored} /> : undefined,
    },
    { id: "changes", label: "Changes", icon: <DiffIcon size={14} />, badge: timeline.files.length ? <Count>{timeline.files.length}</Count> : undefined },
    { id: "plan", label: "Plan", icon: <ListChecksIcon size={14} />, badge: timeline.plan.length ? <Count>{doneItems}/{timeline.plan.length}</Count> : undefined },
    { id: "documents", label: "Documents", icon: <FileIcon size={14} /> },
    { id: "output", label: "Output", icon: <TerminalIcon size={14} /> },
  ];

  return (
    <div>
      <NowBanner view={view} timeline={timeline} now={now} catalog={catalog} onApprove={() => onApprove(view)} onPause={() => onPause(view)} onResume={() => onResume(view)} />
      <StageRail view={view} timeline={timeline} now={now} selected={stage} onSelect={(id) => { setStage(stage === id ? "" : id); setTab("activity"); }} />

      {view.run.rootCause ? <RootCauseCard key={view.run.storyKey} storyKey={view.run.storyKey} applicationId={view.run.applicationId} branch={view.run.branch} cause={view.run.rootCause} onFix={view.run.mode === "investigate-bug" && view.status === "completed" ? (branches) => onFix(view, branches) : undefined} /> : null}
      {view.run.newScenarios?.length ? <NewScenariosCard scenarios={view.run.newScenarios} /> : null}

      <div className="grid grid-cols-2 gap-px border-y border-line bg-line sm:grid-cols-5">
        <Stat label="Elapsed" icon={<ClockIcon size={13} />} value={timeline.start ? formatDuration(since(timeline.start.at, timeline.end ? new Date(timeline.end.at).getTime() : now)) : "—"} />
        <Stat
          label="Files changed"
          icon={<DiffIcon size={13} />}
          value={timeline.files.length || "—"}
          extra={timeline.files.length ? <span className="font-mono text-[11px]"><span className="text-emerald-600 dark:text-emerald-400">+{lines.added}</span> <span className="text-red-600 dark:text-red-400">−{lines.removed}</span></span> : undefined}
          onClick={() => setTab("changes")}
        />
        <Stat label="Unit tests" icon={<FlaskIcon size={13} />} value={unit.last ? <TestFigure passed={unit.passed} failed={unit.failed} errored={unit.errored} /> : "—"} onClick={() => setTab("tests")} />
        <Stat
          label="Integration"
          icon={<FlaskIcon size={13} />}
          value={integration.last ? <TestFigure passed={integration.passed} failed={integration.failed} errored={integration.errored} /> : view.run.integration ? <TestFigure passed={view.run.integration.suites.reduce((sum, suite) => sum + suite.passed, 0)} failed={view.run.integration.suites.reduce((sum, suite) => sum + (suite.status === "pre-existing" ? 0 : suite.failed), 0)} /> : "—"}
          onClick={() => setTab("tests")}
        />
        <Stat label="Actions" icon={<TerminalIcon size={13} />} value={timeline.tools.length || "—"} extra={timeline.tools.length ? <span className="text-[11px] text-faint">{timeline.counts.reads} read · {timeline.counts.commands} run</span> : undefined} className="col-span-2 sm:col-span-1" />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0 lg:border-e lg:border-line">
          <div className="scrollbar-thin flex items-center gap-1 overflow-x-auto border-b border-line px-3 py-2 sm:px-4" role="tablist" aria-label="Run views">
            {tabs.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id)}
                className={cx(
                  "flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition",
                  tab === item.id ? "bg-ink text-surface" : "text-muted hover:bg-subtle hover:text-ink"
                )}
              >
                {item.icon}
                {item.label}
                {item.badge}
              </button>
            ))}
            {timeline.attempts.length > 1 ? (
              <label className="ms-auto flex shrink-0 items-center gap-1.5 ps-2 text-[11px] text-muted">
                Attempt
                <select
                  className="rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] text-ink"
                  value={attemptSeq ?? timeline.attempts.at(-1)!.seq}
                  onChange={(event) => setAttemptSeq(Number(event.target.value) === timeline.attempts.at(-1)!.seq ? undefined : Number(event.target.value))}
                >
                  {timeline.attempts.map((item, index) => (
                    <option key={item.seq} value={item.seq}>{index + 1} · {new Date(item.at).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          <div className="min-h-[22rem]">
            {!loaded && tab !== "output" && tab !== "documents" && tab !== "chat" ? (
              <div className="flex items-center justify-center gap-2 py-20 text-sm text-muted"><Spinner size={15} /> Loading the timeline…</div>
            ) : tab === "activity" ? (
              hasEvents ? <ActivityFeed catalog={catalog} timeline={timeline} live={live} now={now} stage={stage} onClearStage={() => setStage("")} /> : <NoTimeline onOutput={() => setTab("output")} />
            ) : tab === "chat" ? (
              <ChatPanel view={view} onApprove={onApprove} />
            ) : tab === "tests" ? (
              <TestsPanel timeline={timeline} view={view} live={live} />
            ) : tab === "changes" ? (
              <ChangesPanel timeline={timeline} />
            ) : tab === "plan" ? (
              <PlanPanel timeline={timeline} />
            ) : tab === "documents" ? (
              <DocumentsPanel storyKey={view.run.storyKey} live={live} />
            ) : (
              <div className="p-3 sm:p-4"><LogViewer log={log} live={live} rounded heightClass="h-[28rem] md:h-[34rem]" /></div>
            )}
          </div>
        </div>

        <RunSidebar catalog={catalog} view={view} onApprove={() => onApprove(view)} onPause={() => onPause(view)} onResume={() => onResume(view)} timeline={timeline} />
      </div>
    </div>
  );
}

// ---- Header pieces ----
