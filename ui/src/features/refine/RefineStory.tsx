import { useEffect, useRef, useState } from "react";

import { Catalog, FoundStory, RefineJob, RefineRecord, answerRefine, applyRefine, loadRefine, loadRefineHistory, startRefine } from "../../api";
import { cx } from "../../shared/lib";
import { CheckIcon, ListChecksIcon, Spinner } from "../../shared/ui/Icons";
import { StoryPicker } from "../qa/StoryPicker";
import { FormatProgress } from "./FormatProgress";
import { NeedsAnswers, Recent } from "./History";

function Score({ passed, total }: { passed: number; total: number }) {
  const full = passed >= total;
  return <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", full ? "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900" : "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900")}>{passed}/{total} format checks</span>;
}

/**
 * Refine story: the agent rewrites a story in the team's format (title, user story, context, acceptance criteria, technical notes, out of
 * scope) from what the author wrote. The person reads it beside the original, may edit it, and applies it to the tracker. The original is
 * kept in a comment on the story, so nothing is lost.
 */
export function RefineStory({ token, catalog }: { token: string; catalog: Catalog }) {
  const apps = catalog.applications;
  const [appId, setAppId] = useState(apps[0]?.id ?? "");
  const [story, setStory] = useState<FoundStory | null>(null);
  const [job, setJob] = useState<RefineJob | null>(null);
  const [summary, setSummary] = useState("");
  const [description, setDescription] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const [history, setHistory] = useState<RefineRecord[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [answering, setAnswering] = useState("");

  const reload = () => {
    setRefreshing(true);
    loadRefineHistory(token).then((loaded) => setHistory(loaded.items), () => undefined).finally(() => setRefreshing(false));
  };
  // The refines the tracker's label started happen without this page, so the list is read now and again every half minute.
  useEffect(() => {
    reload();
    const every = window.setInterval(reload, 30000);
    return () => { window.clearTimeout(timer.current); window.clearInterval(every); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  function follow(id: string) {
    timer.current = window.setTimeout(() => {
      loadRefine(token, id).then(
        (next) => {
          setJob(next);
          if (next.status === "running") follow(id);
          else {
            if (next.result) { setSummary(next.result.summary); setDescription(next.result.description); }
            setAnswering("");
            reload();
          }
        },
        (reason) => setError(reason instanceof Error ? reason.message : "The progress could not be read.")
      );
    }, 2500);
  }

  async function start() {
    if (!story) return;
    setBusy(true);
    setError("");
    setJob(null);
    try {
      const started = await startRefine(token, story.key);
      setJob(started);
      follow(started.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not start.");
    } finally {
      setBusy(false);
    }
  }

  /** The answers are posted on the story, the story is rewritten with them, and the rewrite is applied; the result is shown below. */
  async function sendAnswers(record: RefineRecord, answers: Array<{ question: string; answer: string }>) {
    setAnswering(record.id);
    setError("");
    setStory({ key: record.key, summary: record.summary, status: record.movedTo ?? "", issueType: "Story" });
    try {
      const started = await answerRefine(token, record.key, answers);
      setJob(started);
      follow(started.id);
    } catch (reason) {
      setAnswering("");
      setError(reason instanceof Error ? reason.message : "The answers did not go through.");
    }
  }

  async function apply() {
    if (!job) return;
    setBusy(true);
    setError("");
    try {
      setJob(await applyRefine(token, job.id, { summary, description }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not apply.");
    } finally {
      setBusy(false);
    }
  }

  const result = job?.result;
  const link = story && catalog.tracker.browseUrlTemplate ? catalog.tracker.browseUrlTemplate.replace("{key}", story.key) : "";
  return (
    <div className="space-y-5">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink"><ListChecksIcon size={18} />Refine story</h2>
        <p className="text-sm text-muted">Pick a story. The agent rewrites it in the team's format: a title that says who it is for, a user story, acceptance criteria a tester can check, and what is out of scope. You read it beside the original, change what you like, and apply it. The original is kept in a comment, so nothing is lost. Anything the story does not say is marked <span className="font-mono text-[12px]">TO CONFIRM</span>, never guessed.</p>
      </div>

      <NeedsAnswers items={history.filter((record) => record.standing === "needs-answers")} busy={answering} onSend={(record, answers) => void sendAnswers(record, answers)} catalog={catalog} />

      <section className="card space-y-3 p-4 sm:p-5">
        {apps.length > 1 ? <select className="input" value={appId} onChange={(event) => { setAppId(event.target.value); setStory(null); setJob(null); }}>{apps.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : null}
        <StoryPicker token={token} app={appId} hint={(picked) => `${picked.issueType || "Story"} · ${picked.status}`} value={story} onChange={(next) => { setStory(next); setJob(null); setError(""); }} />
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" className="btn btn-primary" disabled={!story || busy || job?.status === "running"} onClick={() => void start()}>{job?.status === "running" ? <Spinner size={14} /> : null}{job?.status === "running" ? "Refining…" : "Refine this story"}</button>
          <span className="text-xs text-faint">Takes a minute or two and uses the agent. Nothing changes in the tracker until you apply it.</span>
        </div>
        {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}
        {job?.status === "failed" ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">The agent could not refine it: {job.error}</p> : null}
      </section>

      {job?.status === "running" && answering ? <p role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} />Posting your answers and rewriting the story. This takes a minute or two.</p> : null}

      {result && job ? (
        <section className="space-y-4" aria-label="The rewrite">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="font-mono font-medium text-ink">{result.key}</span>
            <FormatProgress before={result.before.score} after={result.final} showPending openQuestions={result.toConfirm.length} className="w-full max-w-md" />
          </div>
          {result.outcome === "already_ok" ? <p role="status" className="rounded-xl bg-emerald-50 px-3.5 py-3 text-sm text-emerald-900 ring-1 ring-emerald-200 ring-inset dark:bg-emerald-950/40 dark:text-emerald-200 dark:ring-emerald-900">This story already follows the team's format ({result.final.passed}/{result.final.total} checks), so the agent was not asked to rewrite it and nothing was used. There is nothing to apply.</p> : null}
          {result.outcome === "held" ? <p role="note" className="rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">The agent's rewrite fails a check this story passes today, so a label in Jira would not apply it. It is shown here for you to read and edit. You can still apply what you decide.</p> : null}

          {result.outcome === "already_ok" ? null : <div className="grid gap-4 lg:grid-cols-2">
            <div className="card space-y-2 p-4">
              <p className="section-title">Before</p>
              <p className="text-sm font-medium text-ink">{result.before.summary}</p>
              <pre className="max-h-[28rem] overflow-auto whitespace-pre-wrap rounded-lg bg-surface-2 p-3 font-sans text-[13px] leading-relaxed text-muted">{result.before.description || "(empty)"}</pre>
              {result.before.score.missing.length ? <ul className="space-y-1 text-xs text-amber-800 dark:text-amber-300">{result.before.score.missing.map((item) => <li key={item}>• {item}</li>)}</ul> : null}
            </div>
            <div className="card space-y-2 p-4">
              <p className="section-title">After <span className="font-normal normal-case text-faint">— you can edit it</span></p>
              <input className="input font-medium" aria-label="Title" value={summary} onChange={(event) => setSummary(event.target.value)} disabled={job.status === "applied"} />
              <textarea className="input min-h-[22rem] resize-y font-sans text-[13px] leading-relaxed" aria-label="Description" value={description} onChange={(event) => setDescription(event.target.value)} disabled={job.status === "applied"} />
            </div>
          </div>}

          {result.decisions.length > 0 ? (
            <div className="card border-sky-200 bg-sky-50/60 p-4 dark:border-sky-900 dark:bg-sky-950/30">
              <p className="section-title mb-1.5">Decided for you ({result.decisions.length})</p>
              <p className="mb-2 text-xs text-muted">These were left to the agent. They are written into the description under Assumptions, so you can read and change them.</p>
              <ul className="space-y-1.5 text-sm text-ink">{result.decisions.map((item) => <li key={item.question}>{item.question} <span className="font-semibold">Decided:</span> {item.decision}{item.reason ? <span className="text-muted"> Reason: {item.reason}</span> : null}{item.default ? <span className="text-faint"> (not asked: it does not block the build)</span> : null}</li>)}</ul>
            </div>
          ) : null}

          <div className="grid gap-4 md:grid-cols-2">
            {result.changes.length ? <div className="card p-4"><p className="section-title mb-1.5">What changed</p><ul className="space-y-1 text-sm text-ink">{result.changes.map((item) => <li key={item}>• {item}</li>)}</ul></div> : null}
            {result.toConfirm.length ? <div className="card border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900 dark:bg-amber-950/30"><p className="section-title mb-1.5">To confirm with the author</p><ol className="list-decimal space-y-1.5 pl-5 text-sm text-ink">{result.toConfirm.map((item, index) => <li key={item}>{item}{result.suggestions?.[index] ? <span className="block text-xs text-muted"><span className="font-semibold text-ink">Suggested:</span> {result.suggestions[index]}</span> : null}</li>)}</ol></div> : <div className="card p-4"><p className="text-sm text-emerald-700 dark:text-emerald-400">Nothing was left open.</p></div>}
          </div>

          {result.outcome === "already_ok" ? null : <div className="flex flex-wrap items-center gap-3">
            {job.status === "applied" ? (
              <p role="status" className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400"><CheckIcon size={14} />Applied to {result.key}. The original is in a comment on the story.{link ? <> <a className="font-medium underline" href={link} target="_blank" rel="noreferrer">Open it</a></> : null}</p>
            ) : (
              <>
                <button type="button" className="btn btn-primary" disabled={busy || !summary.trim()} onClick={() => void apply()}>{busy ? <Spinner size={14} /> : null}Apply to {result.key}</button>
                <span className="text-xs text-faint">Replaces the title and description. The original goes into a comment first.</span>
              </>
            )}
          </div>}
        </section>
      ) : null}

      <Recent items={history} catalog={catalog} onRefresh={reload} refreshing={refreshing} />
    </div>
  );
}
