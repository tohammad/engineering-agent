import { SavedRun } from "../api";
import { cx } from "./lib";
import { BugIcon, FlaskIcon, SearchIcon, TicketIcon } from "./ui/Icons";

export type RunFlavor = "story" | "bug" | "analysis" | "test";

/** What a run is, in words a person recognises at a glance: from its workflow mode and the tracker's issue type. */
export function runType(run: Pick<SavedRun, "mode" | "issueType">): { label: string; flavor: RunFlavor } {
  const bug = /bug|defect/i.test(run.issueType ?? "");
  switch (run.mode) {
    case "investigate-bug":
      return { label: "Bug investigation", flavor: "bug" };
    case "resolve-bug":
      return { label: "Bug fix", flavor: "bug" };
    case "analysis":
      return { label: "Impact analysis", flavor: "analysis" };
    case "integration":
      return { label: "Integration tests", flavor: "test" };
    case "deploy":
      return { label: "Deploy", flavor: "story" };
    case "story":
      return { label: "Story writing", flavor: "story" };
    case "code-only":
      return { label: bug ? "Bug fix · code only" : "Code only", flavor: bug ? "bug" : "story" };
    default:
      return bug ? { label: "Bug fix", flavor: "bug" } : { label: run.issueType || "Story", flavor: "story" };
  }
}

export const flavorTone: Record<RunFlavor, string> = {
  story: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/50 dark:text-sky-300 dark:ring-sky-900",
  bug: "bg-rose-50 text-rose-800 ring-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-900",
  analysis: "bg-indigo-50 text-indigo-800 ring-indigo-200 dark:bg-indigo-950/50 dark:text-indigo-300 dark:ring-indigo-900",
  test: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:ring-emerald-900",
};

const flavorIcon = { story: TicketIcon, bug: BugIcon, analysis: SearchIcon, test: FlaskIcon };

/** A coloured tag saying what a run is. compact shows only the icon, with the words on hover. */
export function RunTypeBadge({ run, compact = false }: { run: Pick<SavedRun, "mode" | "issueType">; compact?: boolean }) {
  const { label, flavor } = runType(run);
  const Icon = flavorIcon[flavor];
  return (
    <span title={label} className={cx("inline-flex shrink-0 items-center gap-1 rounded-md ring-1 ring-inset", compact ? "p-0.5" : "px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide", flavorTone[flavor])}>
      <Icon size={compact ? 11 : 10} />
      {compact ? <span className="sr-only">{label}</span> : label}
    </span>
  );
}
