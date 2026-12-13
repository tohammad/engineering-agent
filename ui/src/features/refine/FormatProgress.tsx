import { FormatScore } from "../../api";
import { cx } from "../../shared/lib";

/** What a check that is not done means to the author, in words. */
function pendingText(check: NonNullable<FormatScore["checks"]>[number], openQuestions?: number) {
  if (check.id === "placeholders") return `Answer the open questions${openQuestions ? ` (${openQuestions} left)` : ""}`;
  return check.label;
}

/**
 * How well a story follows the team's format. One segment per check: green when done, amber while a required check is pending, grey for an
 * advisory one. With showPending it also lists what is still to do, in words, so the next step is clear.
 */
export function FormatProgress({ before, after, className, showPending = false, openQuestions }: { before?: FormatScore; after: FormatScore; className?: string; showPending?: boolean; openQuestions?: number }) {
  const passed = after.requiredFailed === 0;
  const checks = after.checks;
  const was = before && before.passed !== after.passed ? ` (was ${before.passed})` : "";
  const label = `${after.passed} of ${after.total} done${was}`;
  const total = Math.max(1, after.total);
  const pending = (checks ?? []).filter((check) => !check.passed);
  return (
    <div className={cx("min-w-0", className)}>
      <div role="progressbar" aria-valuemin={0} aria-valuemax={after.total} aria-valuenow={after.passed} aria-label={`${label} format checks`} className="flex h-3 w-full gap-1">
        {checks && checks.length > 0
          ? checks.map((check) => <span key={check.id} title={check.label} className={cx("h-full flex-1 rounded-sm transition-colors duration-500", check.passed ? "bg-emerald-500" : check.required ? "bg-amber-400 dark:bg-amber-500" : "bg-slate-300 dark:bg-slate-600")} />)
          : <span className="relative h-full w-full overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700"><span className={cx("absolute inset-y-0 left-0 rounded-full", passed ? "bg-emerald-500" : "bg-amber-500")} style={{ width: `${Math.round((after.passed / total) * 100)}%` }} /></span>}
      </div>
      <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted"><span className={cx("font-semibold", passed ? "text-emerald-700 dark:text-emerald-400" : "text-amber-800 dark:text-amber-300")}>{passed ? "Passed" : "Not yet"}</span><span>{label}</span></p>
      {showPending && pending.length > 0 ? (
        <ul className="mt-1.5 space-y-0.5 text-xs text-ink" aria-label="Still to do">
          {pending.map((check) => <li key={check.id} className="flex items-start gap-1.5"><span aria-hidden className={cx("mt-0.5 inline-block h-2 w-2 shrink-0 rounded-sm", check.required ? "bg-amber-400 dark:bg-amber-500" : "bg-slate-300 dark:bg-slate-600")} /><span>{pendingText(check, openQuestions)}{check.required ? "" : <span className="text-faint"> (advisory)</span>}</span></li>)}
        </ul>
      ) : null}
    </div>
  );
}
