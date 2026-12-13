import { useCallback, useEffect, useState } from "react";

import { ApiError, CaseResult, FoundStory, StoryCase, StoryCases, loadQaCases, startRun } from "../../api";
import { cx, whenText } from "../../shared/lib";
import { CheckIcon, ChevronIcon, ListChecksIcon, Spinner, XIcon } from "../../shared/ui/Icons";

const chip: Record<CaseResult, { tone: string; word: string }> = {
  passed: { tone: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900", word: "Passed" },
  failed: { tone: "bg-red-50 text-red-800 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900", word: "Failed" },
  not_run: { tone: "bg-subtle text-muted ring-line", word: "Not run" },
  manual: { tone: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900", word: "Manual" },
};

/** One case's standing: its manual flag, or its latest result in each place, or that it has never been run. */
function Standing({ item }: { item: StoryCase }) {
  if (item.automation === "manual") return <span className={cx("rounded-full px-2 py-px text-[11px] ring-1 ring-inset", chip.manual.tone)}>Manual</span>;
  if (item.results.length === 0) return <span className={cx("rounded-full px-2 py-px text-[11px] ring-1 ring-inset", chip.not_run.tone)}>Not run yet</span>;
  return (
    <span className="flex flex-wrap justify-end gap-1">
      {item.results.map((place) => (
        <span key={place.where} title={`${place.where}, ${whenText(place.at)}`} className={cx("rounded-full px-2 py-px text-[11px] ring-1 ring-inset", chip[place.result].tone)}>{place.result === "passed" ? <CheckIcon size={10} className="me-0.5 inline" /> : place.result === "failed" ? <XIcon size={10} className="me-0.5 inline" /> : null}{place.where.replace("Before the pull request", "Local")}: {chip[place.result].word.toLowerCase()}</span>
      ))}
    </span>
  );
}

/**
 * The story's designed test cases and how each last did, where it ran. It is the one plan stored for the story, so it reads the same
 * whether the story was started in Jira or here, and the results are the ones Jira was told about. Without a plan it offers to make one.
 */
export function CasesPanel({ token, app, story, refreshKey }: { token: string; app: string; story: FoundStory; refreshKey: string }) {
  const [cases, setCases] = useState<StoryCases | null | undefined>(undefined);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string>("");
  const [designing, setDesigning] = useState(false);
  const [note, setNote] = useState("");

  const load = useCallback(() => {
    loadQaCases(token, app, story.key).then(({ cases: found }) => { setCases(found); setError(""); }, (reason) => { setCases(null); setError(reason instanceof Error ? reason.message : "The test cases could not be loaded."); });
  }, [token, app, story.key]);
  useEffect(() => { setCases(undefined); setNote(""); load(); }, [load, refreshKey]);

  async function design() {
    if (!window.confirm(`Design test cases for ${story.key}?\n\nThe agent reads the story and the code, then writes the cases. It takes several minutes and uses your agent quota. Nothing is written to Jira except a comment listing the cases.`)) return;
    setDesigning(true);
    setError("");
    try {
      await startRun(token, { stories: story.key, only: "analysis", with: ["test-design"], skipSubtasks: true });
      setNote("Started. It appears in your tasks. Come back here when it is done and press Refresh.");
    } catch (reason) {
      setError(reason instanceof ApiError || reason instanceof Error ? reason.message : "It did not start.");
    } finally {
      setDesigning(false);
    }
  }

  if (cases === undefined) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading the test cases…</p>;

  if (cases === null) {
    return (
      <div className="rounded-xl border border-dashed border-line-strong p-4">
        <p className="flex items-center gap-2 text-sm font-medium text-ink"><ListChecksIcon size={16} />No test cases have been designed for {story.key} yet</p>
        <p className="mt-1 text-xs text-muted">The agent designs them from the acceptance criteria, once. They are then the same cases in Jira and here, for every run. Until then, running finds any test that already mentions {story.key}.</p>
        {error ? <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-400">{error}</p> : null}
        {note ? <p role="status" className="mt-2 text-sm text-emerald-700 dark:text-emerald-400">{note}</p> : null}
        <div className="mt-3 flex gap-2">
          <button type="button" className="btn btn-secondary" disabled={designing} onClick={() => void design()}>{designing ? <Spinner size={14} /> : <ListChecksIcon size={14} />}Design test cases</button>
          <button type="button" className="btn btn-ghost" onClick={load}>Refresh</button>
        </div>
      </div>
    );
  }

  const automated = cases.cases.filter((item) => item.automation !== "manual");
  // A place where a case was "not run" says nothing about it. A case counts as failing if it failed anywhere, as passing if it passed
  // somewhere and failed nowhere, and as not run yet otherwise, so the three always add up to the automated cases.
  const verdict = (item: StoryCase) => {
    const seen = item.results.map((place) => place.result).filter((result) => result === "passed" || result === "failed");
    return seen.includes("failed") ? "failed" : seen.includes("passed") ? "passed" : "never";
  };
  const counts = { passed: automated.filter((item) => verdict(item) === "passed").length, failed: automated.filter((item) => verdict(item) === "failed").length, never: automated.filter((item) => verdict(item) === "never").length };
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-medium text-ink"><ListChecksIcon size={16} />{cases.cases.length} test case{cases.cases.length === 1 ? "" : "s"} <span className="font-normal text-muted">· designed {whenText(cases.designedAt)}</span></p>
        <p className="text-xs text-muted">{automated.length} automated: <span className="text-emerald-700 dark:text-emerald-400">{counts.passed} passing</span>, <span className={counts.failed ? "text-red-700 dark:text-red-400" : ""}>{counts.failed} failing</span>, {counts.never} not run yet · {cases.cases.length - automated.length} manual</p>
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
        {cases.cases.map((item) => (
          <li key={item.id}>
            <button type="button" className="flex w-full items-start gap-3 px-3.5 py-2.5 text-start transition hover:bg-subtle" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? "" : item.id)}>
              <ChevronIcon size={14} className={cx("mt-1 shrink-0 text-faint transition", open === item.id ? "" : "-rotate-90")} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm"><span className="font-mono text-[13px] font-semibold">{item.id.replace(`${story.key}-`, "")}</span> <span className="text-ink">{item.title}</span></span>
                <span className="block text-xs text-muted">{item.kind} · {item.automation}{item.priority === "high" ? " · high priority" : ""} · {item.criterion}</span>
              </span>
              <span className="shrink-0"><Standing item={item} /></span>
            </button>
            {open === item.id ? (
              <div className="space-y-2 bg-subtle px-4 py-3 ps-10 text-sm">
                {item.manualReason ? <p className="text-xs text-muted">Manual because: {item.manualReason}</p> : null}
                {item.steps.length > 0 ? <ol className="list-decimal space-y-1 ps-4 text-[13px]">{item.steps.map((step, index) => <li key={index}>{step.action}<span className="block text-xs text-muted">Expect: {step.expected}</span></li>)}</ol> : <p className="text-xs text-muted">No steps were written for this case.</p>}
                {item.scenario ? <p className="text-xs text-muted">Test data scenario: <span className="font-mono">{item.scenario}</span></p> : null}
                {item.testKey ? <p className="text-xs text-muted">Jira test: <span className="font-mono">{item.testKey}</span></p> : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {cases.gaps.length > 0 ? <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">Not covered: {cases.gaps.join(" ")}</p> : null}
      <p className="text-xs text-muted">These are the same cases Jira lists on {story.key}, with the same ids. A test carries its case id in its title, which is how a result is matched to its case.</p>
    </div>
  );
}
