import { RunStatus, RunView, StepState, cx, statusMeta } from "../../../shared/lib";
import { AlertIcon, CheckIcon, PauseIcon, Spinner } from "../../../shared/ui/Icons";

export function StatusBadge({ status }: { status: RunStatus }) {
  const meta = statusMeta[status];
  return (
    <span className={cx("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset", meta.tone)}>
      <span className={cx("size-1.5 rounded-full", meta.dot)} />
      {meta.label}
    </span>
  );
}

const barTone: Record<RunStatus, string> = {
  starting: "bg-sky-500",
  running: "bg-sky-500",
  awaiting: "bg-amber-500",
  stopped: "bg-red-500",
  completed: "bg-emerald-500",
  paused: "bg-slate-400",
};

export function ProgressBar({ view }: { view: RunView }) {
  return (
    <div
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={view.total}
      aria-valuenow={view.done}
      aria-label={`${view.done} of ${view.total} stages complete`}
    >
      <div className={cx("h-full rounded-full transition-[width] duration-700", barTone[view.status])} style={{ width: `${Math.max(view.percent, view.status === "running" ? 4 : 0)}%` }} />
    </div>
  );
}

function StepDot({ state, index, size = "sm" }: { state: StepState; index: number; size?: "sm" | "md" }) {
  const box = size === "md" ? "size-7" : "size-5";
  const icon = size === "md" ? 14 : 11;
  const base = cx("flex shrink-0 items-center justify-center rounded-full", box);
  switch (state) {
    case "done":
      return <span className={cx(base, "bg-emerald-500 text-white")}><CheckIcon size={icon} strokeWidth={3} /></span>;
    case "active":
      return <span className={cx(base, "bg-sky-100 text-sky-600 ring-2 ring-sky-500 dark:bg-sky-950")}><Spinner size={icon} /></span>;
    case "waiting":
      return <span className={cx(base, "bg-amber-100 text-amber-700 ring-2 ring-amber-500 dark:bg-amber-950 dark:text-amber-300")}><PauseIcon size={icon - 2} /></span>;
    case "failed":
      return <span className={cx(base, "bg-red-100 text-red-600 ring-2 ring-red-500 dark:bg-red-950 dark:text-red-300")}><AlertIcon size={icon - 1} /></span>;
    default:
      return <span className={cx(base, "border-2 border-line-strong bg-surface text-[10px] font-semibold text-faint")}>{size === "md" ? index + 1 : ""}</span>;
  }
}

const stateText: Record<StepState, string> = {
  done: "Done",
  active: "In progress",
  waiting: "Waiting for your approval",
  failed: "Stopped here",
  pending: "Not started",
};

/** Compact horizontal stepper used on run cards. */
export function PhaseStepper({ view }: { view: RunView }) {
  return (
    <ol className="flex items-center" aria-label="Stages">
      {view.phases.map((phase, index) => (
        <li key={phase.id} className={cx("flex items-center", index < view.phases.length - 1 && "flex-1")} title={`${phase.label} — ${stateText[phase.state]}`}>
          <StepDot state={phase.state} index={index} />
          <span className="sr-only">{phase.label}: {stateText[phase.state]}</span>
          {index < view.phases.length - 1 ? (
            <span className={cx("mx-0.5 h-0.5 min-w-0.5 flex-1 rounded-full sm:mx-1 sm:min-w-2", phase.state === "done" ? "bg-emerald-500" : "bg-line")} />
          ) : null}
        </li>
      ))}
    </ol>
  );
}

/** Vertical timeline used in the run detail panel. */
export function PhaseTimeline({ view }: { view: RunView }) {
  return (
    <ol className="space-y-0">
      {view.phases.map((phase, index) => (
        <li key={phase.id} className="relative flex gap-3 pb-4 last:pb-0">
          {index < view.phases.length - 1 ? (
            <span className={cx("absolute top-8 bottom-1 start-3.5 w-0.5 -translate-x-1/2 rounded-full", phase.state === "done" ? "bg-emerald-500/60" : "bg-line")} />
          ) : null}
          <StepDot state={phase.state} index={index} size="md" />
          <div className="min-w-0 pt-0.5">
            <p className={cx("text-sm font-medium", phase.state === "pending" ? "text-muted" : "text-ink")}>{phase.label}</p>
            <p
              className={cx(
                "text-xs",
                phase.state === "active" && "text-sky-600 dark:text-sky-400",
                phase.state === "waiting" && "text-amber-700 dark:text-amber-400",
                phase.state === "failed" && "text-red-600 dark:text-red-400",
                (phase.state === "done" || phase.state === "pending") && "text-faint"
              )}
            >
              {stateText[phase.state]}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
