import { useEffect, useState } from "react";

import { QaRun } from "../../api";
import type { FailureKind } from "../../api/qa";
import { cx } from "../../shared/lib";
import { AlertIcon, CheckIcon, FlaskIcon, InfoIcon, Spinner, XIcon } from "../../shared/ui/Icons";

const seconds = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

const banner: Record<QaRun["status"], { tone: string; title: string }> = {
  running: { tone: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200", title: "Running the tests" },
  passed: { tone: "border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200", title: "All tests passed" },
  failed: { tone: "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200", title: "Some tests failed" },
  error: { tone: "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200", title: "The tests could not run" },
  blocked: { tone: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200", title: "Stopped: the sign-in failed" },
  no_tests: { tone: "border-sky-200 bg-sky-50 text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-200", title: "No tests for this story" },
};

function Tile({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface px-3.5 py-2.5">
      <p className={cx("text-xl font-semibold tabular-nums", tone)}>{value}</p>
      <p className="text-xs text-muted">{label}</p>
    </div>
  );
}

const CAUSE: Record<FailureKind, { label: string; tone: string }> = {
  product: { label: "Product issue", tone: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300" },
  test: { label: "Test issue", tone: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-300" },
  environment: { label: "Environment", tone: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300" },
  account: { label: "Account", tone: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  data: { label: "Test data", tone: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300" },
  unknown: { label: "Unclear", tone: "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300" }
};

/** One run: how it stands, what passed and failed (with why), and what the tests are printing. */
export function RunResult({ run, onClose }: { run: QaRun; onClose: () => void }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (run.status !== "running") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [run.status]);
  const elapsed = run.durationMs ?? now - Date.parse(run.startedAt);
  const style = banner[run.status];
  const failed = run.tests.filter((test) => test.status === "failed");
  const passed = run.tests.filter((test) => test.status === "passed");
  return (
    <section className="card space-y-4 p-4 sm:p-5" aria-label="Test run" aria-live="polite">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><FlaskIcon size={16} />{run.environmentName}{run.storyKey ? <span className="font-mono"> · {run.storyKey}</span> : <span className="font-normal text-muted"> · all tests</span>}</h3>
          <p className="text-xs text-muted">Signed in as {run.roles.join(" and ")}. Started {new Date(run.startedAt).toLocaleTimeString()}.</p>
        </div>
        <button type="button" className="btn btn-ghost px-2" onClick={onClose} aria-label="Close this run"><XIcon size={14} /></button>
      </div>

      <div className={cx("flex items-start gap-3 rounded-xl border px-3.5 py-3", style.tone)}>
        <span className="mt-0.5 shrink-0">{run.status === "running" ? <Spinner size={16} /> : run.status === "passed" ? <CheckIcon size={16} /> : run.status === "no_tests" ? <InfoIcon size={16} /> : <AlertIcon size={16} />}</span>
        <div className="min-w-0 text-sm">
          <p className="font-medium">{style.title}{run.status === "running" ? ` · ${seconds(elapsed)}` : ""}</p>
          {run.message ? <p className="mt-0.5 text-[13px] leading-snug">{run.message}</p> : null}
        </div>
      </div>

      {run.totals || run.durationMs ? (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Tile label="Passed" value={run.totals?.passed ?? 0} tone={run.totals?.passed ? "text-emerald-700 dark:text-emerald-400" : undefined} />
          <Tile label="Failed" value={run.totals?.failed ?? 0} tone={run.totals?.failed ? "text-red-700 dark:text-red-400" : undefined} />
          <Tile label="Skipped" value={run.totals?.skipped ?? 0} />
          <Tile label="Took" value={seconds(elapsed)} />
        </div>
      ) : null}

      {failed.length > 0 ? (
        <div>
          <p className="section-title mb-1.5 text-red-700 dark:text-red-400">Failed</p>
          {run.causes && run.causes.length > 0 ? (
            <p className="mb-2 text-xs text-muted">Likely causes: {run.causes.map((cause) => `${cause.count} ${CAUSE[cause.kind].label}`).join(" · ")}. These are guesses from the error text.</p>
          ) : null}
          <ul className="space-y-1.5">
            {failed.map((test) => (
              <li key={test.title} className="rounded-lg border border-red-200 bg-red-50/60 px-3 py-2 dark:border-red-900 dark:bg-red-950/30">
                <p className="flex items-start gap-2 text-sm font-medium text-red-900 dark:text-red-200"><XIcon size={14} className="mt-0.5 shrink-0" />{test.title}</p>
                {test.triage ? (
                  <p className="mt-1.5 text-[13px] leading-snug text-ink">
                    <span className={`mr-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold ${CAUSE[test.triage.kind].tone}`}>{test.triage.confidence === "likely" ? "" : "Maybe "}{CAUSE[test.triage.kind].label}</span>
                    {test.triage.why} <span className="text-muted">{test.triage.next}</span>
                  </p>
                ) : null}
                {test.message ? <pre className="mt-1.5 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[12px] leading-snug text-red-900/80 dark:text-red-200/80">{test.message}</pre> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {passed.length > 0 ? (
        <details open={failed.length === 0}>
          <summary className="section-title mb-1.5 cursor-pointer text-emerald-700 dark:text-emerald-400">Passed ({passed.length})</summary>
          <ul className="space-y-1">
            {passed.map((test) => <li key={test.title} className="flex items-start gap-2 text-sm"><CheckIcon size={14} className="mt-0.5 shrink-0 text-emerald-600" />{test.title}</li>)}
          </ul>
        </details>
      ) : null}

      {run.output.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-xs font-medium text-muted">What the tests printed</summary>
          <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-subtle p-3 font-mono text-[12px] leading-snug text-ink">{run.output.slice(-60).join("\n")}</pre>
        </details>
      ) : null}
      {run.recordId ? <p className="text-xs text-muted">Saved with {run.storyKey}'s test results.{run.jira ? (run.jira.posted ? " Posted on the Jira story." : ` Could not post on the Jira story: ${run.jira.message ?? "it did not go through"}.`) : ""}</p> : null}
    </section>
  );
}
