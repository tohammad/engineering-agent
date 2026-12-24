import { useState } from "react";
import { RunView, cx } from "../../../shared/lib";
import { Timeline, ToolItem, formatDuration, latestTests, runningScope } from "./timeline";
import { AlertIcon, CheckIcon, ChevronIcon, FlaskIcon, Spinner, XIcon } from "../../../shared/ui/Icons";
import { SavedTestResults } from "./SavedTestResults";
import { PreExisting, suiteDot } from "./RunParts";

export function SuiteList({ suites }: { suites: Array<{ name: string; status: string; passed: number; failed: number; skipped?: number; flaky?: number }> }) {
  return (
    <ul className="mt-1.5 space-y-1">
      {suites.map((suite) => (
        <li key={suite.name} className="flex items-center gap-2 text-xs">
          <span className={cx("size-2 shrink-0 rounded-full", suiteDot(suite.status))} />
          <span className="font-mono text-ink">{suite.name}</span>
          <span className="text-faint">{suite.status === "error" ? "did not run" : `${suite.passed} passed, ${suite.failed} failed${suite.flaky ? `, ${suite.flaky} flaky` : ""}`}</span>
          {suite.status === "pre-existing" ? <PreExisting /> : null}
        </li>
      ))}
    </ul>
  );
}

export function TestsPanel({ timeline, view, live }: { timeline: Timeline; view: RunView; live: boolean }) {
  const unit = latestTests(timeline.testRuns, "unit");
  const integration = latestTests(timeline.testRuns, "integration");
  const suites = timeline.integration.at(-1)?.suites ?? view.run.integration?.suites ?? [];
  const reported = timeline.reports.flatMap((report) => report.integrationResults);
  const running = timeline.running?.kind === "test" ? timeline.running : undefined;
  const scope = runningScope(running);
  const runs = [...timeline.testRuns].reverse();

  if (!timeline.testRuns.length && !suites.length && !reported.length && !running) {
    return (
      <div className="space-y-5 p-4">
        <SavedTestResults storyKey={view.run.storyKey} live={live} />
      <div className="flex flex-col items-center px-6 py-16 text-center">
        <span className="flex size-11 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100 dark:bg-emerald-950/40 dark:ring-emerald-900"><FlaskIcon size={20} /></span>
        <p className="mt-3 text-sm font-semibold">{live ? "No tests have run yet" : "No test runs were recorded"}</p>
        <p className="mt-1 max-w-sm text-xs text-muted">Unit tests run during development and developer testing; integration and end-to-end suites run in the integration tests stage. Each run appears here with its results as soon as it finishes.</p>
      </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 p-4">
      <SavedTestResults storyKey={view.run.storyKey} live={live} />
      <div className="grid gap-3 sm:grid-cols-2">
        <TestSummaryCard title="Unit tests" detail={unit.last ? `Latest run · ${unit.runs.length} ${unit.runs.length === 1 ? "command" : "commands"} in total` : "Not run yet"} passed={unit.passed} failed={unit.failed} skipped={unit.skipped} errored={unit.errored} running={scope === "unit" ? running : undefined} />
        <TestSummaryCard
          title="Integration and end-to-end"
          detail={integration.last ? `Latest run · ${integration.runs.length} ${integration.runs.length === 1 ? "command" : "commands"} in total` : suites.length ? `${suites.length} ${suites.length === 1 ? "suite" : "suites"}` : "Not run yet"}
          passed={integration.passed || suites.reduce((sum, suite) => sum + suite.passed, 0)}
          failed={integration.failed || suites.reduce((sum, suite) => sum + (suite.status === "pre-existing" ? 0 : suite.failed), 0)}
          skipped={integration.skipped}
          errored={integration.errored}
          running={scope === "integration" ? running : undefined}
        />
      </div>

      {suites.length ? (
        <section>
          <p className="section-title mb-2">Integration suites</p>
          <div className="rounded-lg border border-line px-3 py-2"><SuiteList suites={suites} /></div>
        </section>
      ) : null}

      {reported.length ? (
        <section>
          <p className="section-title mb-2">Reported by the agent</p>
          <div className="divide-y divide-line rounded-lg border border-line">
            {reported.map((item, index) => (
              <div key={`${item.suite}-${index}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
                <span className={cx("size-2 shrink-0 rounded-full", suiteDot(/pre-?existing/i.test(item.status) ? "pre-existing" : item.status === "passed" && !item.failed ? "passed" : "failed"))} />
                <span className="font-medium text-ink">{item.suite}</span>
                <span className="text-faint">{item.passed} passed, {item.failed} failed</span>
                {/pre-?existing/i.test(item.status) ? <PreExisting /> : null}
                <span className="w-full truncate font-mono text-[11px] text-faint">{item.command}</span>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section>
        <p className="section-title mb-2">Every test run</p>
        <ol className="space-y-2">
          {running ? (
            <li className="flex items-center gap-3 rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2.5 dark:border-sky-900 dark:bg-sky-950/30">
              <Spinner size={14} className="text-sky-500" />
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{running.command}</span>
              <span className="text-xs text-sky-700 dark:text-sky-300">Running…</span>
            </li>
          ) : null}
          {runs.map((run) => <TestRunRow key={run.id} run={run} />)}
        </ol>
      </section>
    </div>
  );
}

function TestSummaryCard({ title, detail, passed, failed, skipped, errored, running }: { title: string; detail: string; passed: number; failed: number; skipped: number; errored?: boolean; running?: ToolItem }) {
  const total = passed + failed + skipped;
  const angle = total ? (passed / total) * 360 : 0;
  return (
    <div className="flex items-center gap-4 rounded-xl border border-line p-4">
      <div
        className="relative flex size-16 shrink-0 items-center justify-center rounded-full"
        style={{ background: total ? `conic-gradient(rgb(16 185 129) ${angle}deg, ${failed ? "rgb(239 68 68)" : "rgb(148 163 184)"} ${angle}deg 360deg)` : "var(--color-line)" }}
        aria-hidden
      >
        <span className="flex size-12 items-center justify-center rounded-full bg-surface text-sm font-semibold tabular-nums">
          {running ? <Spinner size={16} className="text-sky-500" /> : total ? `${Math.round((passed / total) * 100)}%` : "—"}
        </span>
      </div>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-ink">{title}</p>
        <p className="text-xs text-muted">{running ? "Running now…" : detail}</p>
        {total ? (
          <p className="mt-1 flex flex-wrap gap-x-3 text-xs tabular-nums">
            <span className="text-emerald-600 dark:text-emerald-400">{passed} passed</span>
            {failed ? <span className="font-medium text-red-600 dark:text-red-400">{failed} failed</span> : null}
            {skipped ? <span className="text-faint">{skipped} skipped</span> : null}
          </p>
        ) : null}
        {errored && !running ? <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400">The command exited with an error, such as a suite that could not load. Open the run below for its output.</p> : null}
      </div>
    </div>
  );
}

function TestRunRow({ run }: { run: ToolItem & { test: NonNullable<ToolItem["test"]> } }) {
  const [open, setOpen] = useState(false);
  const { test } = run;
  const total = Math.max(test.total, test.passed + test.failed + test.skipped, 1);
  return (
    <li className="rounded-lg border border-line">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className="w-full px-3 py-2.5 text-start">
        <div className="flex items-center gap-2">
          {test.failed ? <XIcon size={14} className="shrink-0 text-red-500" /> : run.status === "failed" ? <AlertIcon size={14} className="shrink-0 text-amber-500" /> : <CheckIcon size={14} className="shrink-0 text-emerald-500" />}
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{test.command}</span>
          <span className="chip shrink-0 px-1.5 py-0 text-[10px]">{test.scope === "integration" ? "integration" : "unit"}</span>
          <span className="hidden shrink-0 text-[11px] text-faint sm:inline">{test.framework}</span>
          <ChevronIcon size={13} className={cx("shrink-0 text-faint transition", open && "rotate-180")} />
        </div>
        <div className="mt-2 flex h-1.5 overflow-hidden rounded-full bg-line" aria-hidden>
          <span className="bg-emerald-500" style={{ width: `${(test.passed / total) * 100}%` }} />
          <span className="bg-red-500" style={{ width: `${(test.failed / total) * 100}%` }} />
          <span className="bg-slate-400" style={{ width: `${(test.skipped / total) * 100}%` }} />
        </div>
        <div className="mt-1.5 flex flex-wrap gap-x-3 text-[11px] text-muted tabular-nums">
          <span className="text-emerald-600 dark:text-emerald-400">{test.passed} passed</span>
          {test.failed ? <span className="text-red-600 dark:text-red-400">{test.failed} failed</span> : null}
          {test.skipped ? <span>{test.skipped} skipped</span> : null}
          <span className="text-faint">{test.total} total</span>
          {run.status === "failed" && !test.failed ? <span className="text-amber-700 dark:text-amber-400">exited with errors</span> : null}
          {run.durationMs ? <span className="text-faint">{formatDuration(run.durationMs)}</span> : null}
          <span className="ms-auto text-faint">{new Date(run.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
        </div>
      </button>
      {open && run.output ? (
        <pre className="scrollbar-thin mx-3 mb-3 max-h-64 overflow-auto rounded-lg bg-[#0d1117] px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-slate-300">{run.output}</pre>
      ) : null}
    </li>
  );
}

// ---- Changes and plan ----
