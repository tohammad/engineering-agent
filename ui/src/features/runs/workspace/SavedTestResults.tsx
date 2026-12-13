import { useEffect, useState } from "react";

import { loadTestRun, loadTestRuns, readToken, SavedTestRun, SavedTestRunSummary } from "../../../api";
import { cx } from "../../../shared/lib";

const verdictStyle = {
  passed: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
  failed: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900",
  error: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900",
} as const;
const caseStyle = { passed: "bg-emerald-500", failed: "bg-red-500", not_run: "bg-slate-300 dark:bg-slate-600", manual: "bg-amber-400" } as const;
const caseText = { passed: "passed", failed: "failed", not_run: "not run", manual: "manual" } as const;
const verdictText = { passed: "Passed", failed: "Failed", error: "Could not run" } as const;

const when = (iso: string) => iso.replace("T", " ").replace(/\.\d+Z$/, " UTC");
const seconds = (ms: number) => (ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`);

/**
 * The test runs saved for a story: when each ran, against what, who started it, and every test and designed case with
 * its result. This is the record kept for the story, not the live view of the run in progress.
 */
export function SavedTestResults({ storyKey, live }: { storyKey: string; live: boolean }) {
  const [runs, setRuns] = useState<SavedTestRunSummary[]>([]);
  const [selected, setSelected] = useState("");
  const [record, setRecord] = useState<SavedTestRun | null>(null);
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let stop = false;
    const load = () =>
      loadTestRuns(readToken(), storyKey)
        .then((result) => {
          if (stop) return;
          setRuns(result.runs);
          setError("");
          setSelected((current) => (current && result.runs.some((run) => run.id === current) ? current : result.runs[0]?.id ?? ""));
        })
        .catch((reason: Error) => !stop && setError(reason.message));
    void load();
    // A run in progress saves its results as each stage finishes, so look again now and then.
    const timer = live ? setInterval(load, 10_000) : undefined;
    return () => {
      stop = true;
      if (timer) clearInterval(timer);
    };
  }, [storyKey, live]);

  useEffect(() => {
    if (!selected) return setRecord(null);
    let stop = false;
    loadTestRun(readToken(), storyKey, selected).then((result) => !stop && setRecord(result)).catch(() => !stop && setRecord(null));
    return () => {
      stop = true;
    };
  }, [storyKey, selected]);

  if (error || runs.length === 0) return null;
  const t = record?.totals;

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="section-title">Saved results</p>
        <select className="input !h-7 !w-auto !py-0 text-xs" value={selected} onChange={(event) => setSelected(event.target.value)} aria-label="Test run">
          {runs.map((run) => (
            <option key={run.id} value={run.id}>{when(run.startedAt)} · {run.stage === "deploy" ? run.environment ?? "deployed" : "local"} · {verdictText[run.verdict]}</option>
          ))}
        </select>
        <label className="ms-auto flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={onlyFailed} onChange={(event) => setOnlyFailed(event.target.checked)} /> Only failures</label>
      </div>

      {record && t ? (
        <div className="space-y-3 rounded-lg border border-line p-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cx("rounded-full px-2 py-0.5 text-xs font-semibold ring-1", verdictStyle[record.verdict])}>{verdictText[record.verdict]}</span>
            <span className="text-xs text-ink">{t.passed} passed · {t.failed} failed{t.errored ? ` · ${t.errored} could not run` : ""}</span>
            {t.cases ? <span className="text-xs text-muted">Cases: {t.casesPassed}/{t.cases} passed{t.casesFailed ? `, ${t.casesFailed} failed` : ""}{t.casesNotRun ? `, ${t.casesNotRun} not run` : ""}</span> : null}
          </div>

          <dl className="grid gap-x-4 gap-y-1 text-[11px] text-faint sm:grid-cols-2">
            <div><dt className="inline">When: </dt><dd className="inline text-muted">{when(record.startedAt)}, {seconds(record.durationMs)}</dd></div>
            <div><dt className="inline">Where: </dt><dd className="inline text-muted">{record.stage === "deploy" ? `${record.environment ?? "deployed"}${record.target ? ` (${record.target})` : ""}` : "this machine, before the pull request"}</dd></div>
            <div><dt className="inline">Branch: </dt><dd className="inline font-mono text-muted">{record.branch}</dd></div>
            <div><dt className="inline">Attempt: </dt><dd className="inline text-muted">{record.attempt}</dd></div>
            {Object.entries(record.commits).map(([repository, commit]) => <div key={repository}><dt className="inline">{repository}: </dt><dd className="inline font-mono text-muted">{commit.slice(0, 10)}</dd></div>)}
            {record.testDatabase ? <div><dt className="inline">Test database: </dt><dd className="inline font-mono text-muted">{record.testDatabase}</dd></div> : null}
            {record.data && record.data.outcome !== "not_counted" ? <div><dt className="inline">Test data: </dt><dd className="inline text-muted">{record.data.total === 0 ? "none created" : `${record.data.total} record${record.data.total === 1 ? "" : "s"} in ${record.data.collections} collection${record.data.collections === 1 ? "" : "s"}, ${record.data.outcome === "cleaned" ? "removed after the run" : "kept for investigation"}`} <span className="font-mono text-faint">({record.data.executionId})</span></dd></div> : null}
            <div><dt className="inline">Started by: </dt><dd className="inline text-muted">{record.audit.source}{record.audit.account ? ` · ${record.audit.account}` : ""}{record.audit.engine ? ` (${record.audit.engine})` : ""}</dd></div>
            <div><dt className="inline">Machine: </dt><dd className="inline text-muted">{record.audit.osUser}@{record.audit.host}</dd></div>
          </dl>

          {record.cases.length ? (
            <div>
              <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-faint">Designed test cases</p>
              <ul className="divide-y divide-line rounded-md border border-line">
                {record.cases.filter((item) => !onlyFailed || item.result === "failed").map((item) => (
                  <li key={item.id} className="flex items-start gap-2 px-2.5 py-1.5 text-xs">
                    <span className={cx("mt-1 size-2 shrink-0 rounded-full", caseStyle[item.result])} title={caseText[item.result]} />
                    <span className="min-w-0 flex-1"><span className="font-mono text-faint">{item.id}</span> <span className="text-ink">{item.title}</span><span className="text-faint"> · {item.kind}, {item.level}{item.testKey ? ` · ${item.testKey}` : ""}</span></span>
                    <span className={cx("shrink-0", item.result === "failed" ? "text-red-600 dark:text-red-400" : "text-faint")}>{caseText[item.result]}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-2">
            {record.suites.map((suite) => (
              <details key={suite.name} className="rounded-md border border-line" open={suite.status !== "passed"}>
                <summary className="flex cursor-pointer flex-wrap items-center gap-2 px-2.5 py-1.5 text-xs">
                  <span className={cx("size-2 rounded-full", suite.status === "passed" || suite.status === "pre-existing" ? "bg-emerald-500" : suite.status === "error" ? "bg-amber-400" : "bg-red-500")} />
                  <span className="font-medium text-ink">{suite.name}</span>
                  <span className="text-faint">{suite.status === "error" ? "could not run" : `${suite.passed} passed, ${suite.failed} failed`} · {seconds(suite.durationMs)}</span>
                </summary>
                <div className="space-y-1 border-t border-line px-2.5 py-2 text-xs">
                  <p className="truncate font-mono text-[11px] text-faint">{suite.command}</p>
                  {suite.failures.map((failure, index) => (
                    <div key={index}><p className="font-medium text-red-700 dark:text-red-400">{failure.title}</p>{failure.message ? <pre className="mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-2 font-mono text-[11px] text-muted dark:bg-slate-900/60">{failure.message}</pre> : null}</div>
                  ))}
                  {suite.tests.filter((test) => !onlyFailed || test.status === "failed").map((test, index) => (
                    <p key={index} className="flex gap-1.5"><span className={test.status === "passed" ? "text-emerald-600" : "text-red-600"}>{test.status === "passed" ? "✓" : "✗"}</span><span className="text-muted">{test.title}</span></p>
                  ))}
                </div>
              </details>
            ))}
            {record.skippedSuites.length ? <p className="text-[11px] text-faint">Left out, no changed file matched: {record.skippedSuites.join(", ")}</p> : null}
          </div>
        </div>
      ) : null}
    </section>
  );
}
