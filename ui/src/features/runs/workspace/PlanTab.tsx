import { cx } from "../../../shared/lib";
import { Timeline } from "./timeline";
import { CheckIcon, ListChecksIcon, Spinner } from "../../../shared/ui/Icons";

export function PlanPanel({ timeline }: { timeline: Timeline }) {
  if (!timeline.plan.length) {
    return (
      <div className="flex flex-col items-center px-6 py-16 text-center">
        <span className="flex size-11 items-center justify-center rounded-xl bg-amber-50 text-amber-600 ring-1 ring-amber-100 dark:bg-amber-950/40 dark:ring-amber-900"><ListChecksIcon size={20} /></span>
        <p className="mt-3 text-sm font-semibold">No plan yet</p>
        <p className="mt-1 max-w-sm text-xs text-muted">When the agent breaks a stage into steps, its checklist appears here and updates as it works through it.</p>
      </div>
    );
  }
  const done = timeline.plan.filter((item) => item.status === "completed").length;
  return (
    <div className="p-4">
      <div className="mb-3 flex items-center gap-3">
        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line">
          <div className="h-full rounded-full bg-emerald-500 transition-[width] duration-500" style={{ width: `${(done / timeline.plan.length) * 100}%` }} />
        </div>
        <span className="text-xs font-medium text-muted tabular-nums">{done} of {timeline.plan.length} done</span>
      </div>
      <ol className="space-y-1">
        {timeline.plan.map((item, index) => (
          <li key={index} className={cx("flex items-start gap-3 rounded-lg px-2 py-2", item.status === "in_progress" && "bg-sky-50 ring-1 ring-sky-200 dark:bg-sky-950/30 dark:ring-sky-900")}>
            <span className={cx("mt-px flex size-5 shrink-0 items-center justify-center rounded-full", item.status === "completed" ? "bg-emerald-500 text-white" : item.status === "in_progress" ? "bg-sky-500 text-white" : "border-2 border-line-strong")}>
              {item.status === "completed" ? <CheckIcon size={11} strokeWidth={3} /> : item.status === "in_progress" ? <Spinner size={11} /> : null}
            </span>
            <span className={cx("text-sm", item.status === "completed" ? "text-muted line-through decoration-faint" : "text-ink", item.status === "in_progress" && "font-medium")}>{item.text}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

// ---- Sidebar ----
