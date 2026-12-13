import { useState } from "react";

import { Catalog, RefineRecord, RefineStanding } from "../../api";
import { cx } from "../../shared/lib";
import { AlertIcon, CheckIcon, Spinner } from "../../shared/ui/Icons";
import { FormatProgress } from "./FormatProgress";

const standing: Record<RefineStanding, { label: string; tone: string }> = {
  "needs-answers": { label: "Needs your answers", tone: "bg-amber-100 text-amber-900 ring-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800" },
  passed: { label: "Passed", tone: "bg-emerald-100 text-emerald-900 ring-emerald-300 dark:bg-emerald-950/50 dark:text-emerald-200 dark:ring-emerald-800" },
  "not-yet": { label: "Not yet", tone: "bg-amber-100 text-amber-900 ring-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800" },
  held: { label: "Rewrite held", tone: "bg-amber-100 text-amber-900 ring-amber-300 dark:bg-amber-950/50 dark:text-amber-200 dark:ring-amber-800" },
  failed: { label: "Did not run", tone: "bg-red-100 text-red-900 ring-red-300 dark:bg-red-950/50 dark:text-red-200 dark:ring-red-800" },
};

/** What is written as the answer when a question is handed to the agent. The rewrite reads it as "you decide". */
export const decide = "You decide";

export function ago(iso: string) {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function Chip({ value }: { value: RefineStanding }) {
  return <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", standing[value].tone)}>{standing[value].label}</span>;
}

/** Stories with questions the author still has to answer: one box per question, and one button that posts the answers and rewrites the story. */
export function NeedsAnswers({ items, busy, onSend, catalog }: { items: RefineRecord[]; busy: string; onSend: (record: RefineRecord, answers: Array<{ question: string; answer: string }>) => void; catalog: Catalog }) {
  const [typed, setTyped] = useState<Record<string, string[]>>({});
  if (items.length === 0) return null;
  return (
    <section className="space-y-3" aria-label="Stories that need your answers">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-ink"><AlertIcon size={15} />Needs your answers <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-950/50 dark:text-amber-200">{items.length}</span></h3>
        <p className="text-xs text-muted">The agent asks only what blocks the build, and decides the rest itself. Answer what you can. Each answer is posted on the story next to its question, the story is rewritten with your answers, and the rewrite is applied. Questions you leave empty stay open; if nobody answers for a day, the agent decides them.</p>
      </div>
      {items.map((record) => {
        const values = typed[record.id] ?? record.toConfirm.map(() => "");
        const suggestions = record.toConfirm.map((_, index) => record.suggestions?.[index] ?? "");
        const answered = values.filter((value) => value.trim()).length;
        const fill = (index: number, text: string) => setTyped({ ...typed, [record.id]: record.toConfirm.map((_, at) => (at === index ? text : values[at] ?? "")) });
        const acceptAll = () => setTyped({ ...typed, [record.id]: record.toConfirm.map((_, at) => (values[at]?.trim() ? values[at] : suggestions[at])) });
        // Handing a question over: the agent decides it, writes the decision into the story as an assumption with its reason, and lists it for review.
        const decideRest = () => setTyped({ ...typed, [record.id]: record.toConfirm.map((_, at) => (values[at]?.trim() ? values[at] : decide)) });
        const link = catalog.tracker.browseUrlTemplate ? catalog.tracker.browseUrlTemplate.replace("{key}", record.key) : "";
        return (
          <article key={record.id} className="card space-y-3 border-amber-200 p-4 dark:border-amber-900">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="flex flex-wrap items-center gap-2 text-sm"><span className="font-mono font-semibold text-ink">{link ? <a className="underline" href={link} target="_blank" rel="noreferrer">{record.key}</a> : record.key}</span><Chip value={record.standing} /></p>
                <p className="truncate text-sm text-muted" title={record.summary}>{record.summary}</p>
              </div>
              {record.after ? <FormatProgress before={record.before} after={record.after} showPending openQuestions={record.toConfirm.length} className="w-full sm:w-72" /> : null}
            </div>
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted">
              <span>You do not have to answer them all. {suggestions.some(Boolean) ? "Accept the agent's suggestion, write your own, or " : "Write your own, or "}leave a question to the agent: it decides, writes the decision into the story under Assumptions with its reason, and you can change it later.</span>
              {suggestions.some(Boolean) ? <button type="button" className="btn btn-secondary !py-1 !text-xs" disabled={busy !== ""} onClick={acceptAll}>Accept all suggestions</button> : null}
              <button type="button" className="btn btn-secondary !py-1 !text-xs" disabled={busy !== ""} onClick={decideRest}>You decide on the rest</button>
            </div>
            <ol className="space-y-3">
              {record.toConfirm.map((question, index) => (
                <li key={question} className="space-y-1">
                  <label htmlFor={`${record.id}-${index}`} className="text-sm font-medium text-ink"><span className="mr-1.5 text-muted">{index + 1}.</span>{question}</label>
                  {suggestions[index] ? (
                    <p className="flex flex-wrap items-center gap-2 text-xs text-muted"><span><span className="font-semibold text-ink">Suggested:</span> {suggestions[index]}</span>{values[index] === suggestions[index] ? <span className="font-medium text-emerald-700 dark:text-emerald-400">accepted</span> : <button type="button" className="font-medium text-brand-700 underline dark:text-brand-300" disabled={busy !== ""} onClick={() => fill(index, suggestions[index])}>Use this</button>}</p>
                  ) : null}
                  <p className="flex flex-wrap items-center gap-2 text-xs">{values[index] === decide ? <span className="font-medium text-emerald-700 dark:text-emerald-400">left to the agent</span> : <button type="button" className="font-medium text-brand-700 underline dark:text-brand-300" disabled={busy !== ""} onClick={() => fill(index, decide)}>You decide</button>}</p>
                  <textarea id={`${record.id}-${index}`} className="input min-h-[3.25rem] resize-y text-sm" placeholder="Your answer" value={values[index] ?? ""} disabled={busy === record.id} onChange={(event) => setTyped({ ...typed, [record.id]: values.map((value, at) => (at === index ? event.target.value : value)) })} />
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap items-center gap-3">
              <button type="button" className="btn btn-primary" disabled={busy !== "" || answered === 0} onClick={() => onSend(record, record.toConfirm.map((question, index) => ({ question, answer: values[index] ?? "" })))}>{busy === record.id ? <Spinner size={14} /> : null}{busy === record.id ? "Rewriting…" : `Send ${answered || ""} answer${answered === 1 ? "" : "s"} and rewrite`.replace("Send  ", "Send ")}</button>
              <span className="text-xs text-faint">{answered} of {record.toConfirm.length} answered{record.movedTo ? ` · the story is in ${record.movedTo}` : ""}</span>
            </div>
          </article>
        );
      })}
    </section>
  );
}

/** What was refined recently, from the tracker's label as well as from here: where each story stands, and how far it came. */
export function Recent({ items, catalog, onRefresh, refreshing }: { items: RefineRecord[]; catalog: Catalog; onRefresh: () => void; refreshing: boolean }) {
  const [open, setOpen] = useState("");
  return (
    <section className="space-y-2" aria-label="Recent refinements">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink">Recently refined</h3>
        <button type="button" className="text-xs font-medium text-brand-700 underline dark:text-brand-300" onClick={onRefresh} disabled={refreshing}>{refreshing ? "Refreshing…" : "Refresh"}</button>
      </div>
      {items.length === 0 ? <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-muted">Nothing refined yet. Put the label <span className="font-mono">refine-story</span> on a story in Jira, or pick one above.</p> : (
        <ul className="divide-y divide-line rounded-xl ring-1 ring-line ring-inset">
          {items.map((record) => {
            const link = catalog.tracker.browseUrlTemplate ? catalog.tracker.browseUrlTemplate.replace("{key}", record.key) : "";
            return (
              <li key={record.id} className="space-y-2 px-3.5 py-3 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold text-ink">{link ? <a className="underline" href={link} target="_blank" rel="noreferrer">{record.key}</a> : record.key}</span>
                  <Chip value={record.standing} />
                  <span className="text-xs text-faint">{ago(record.at)} · {record.source === "label" ? "from the Jira label" : "from this screen"}{record.movedTo ? ` · moved to ${record.movedTo}` : ""}{record.returnedTo ? ` · back to ${record.returnedTo}` : ""}</span>
                </div>
                <p className="truncate text-muted" title={record.summary}>{record.summary}</p>
                {record.after ? <FormatProgress before={record.before} after={record.after} className="max-w-md" /> : null}
                {record.error ? <p className="text-xs text-red-700 dark:text-red-300">{record.error}</p> : null}
                {record.decisions && record.decisions.length > 0 ? (
                  <div className="rounded-lg bg-surface-2 px-3 py-2 text-xs text-ink">
                    <p className="mb-1 font-semibold">Decided for you ({record.decisions.length}). Written into the story under Assumptions.</p>
                    <ul className="space-y-1">{record.decisions.map((item) => <li key={item.question}>{item.question} <span className="font-medium">Decided:</span> {item.decision}{item.reason ? <span className="text-muted"> Reason: {item.reason}</span> : null}{item.default ? <span className="text-faint"> (not asked: it does not block the build)</span> : null}</li>)}</ul>
                  </div>
                ) : null}
                {record.changes.length > 0 ? (
                  <div>
                    <button type="button" className="flex items-center gap-1 text-xs font-medium text-brand-700 dark:text-brand-300" aria-expanded={open === record.id} onClick={() => setOpen(open === record.id ? "" : record.id)}>{record.standing === "passed" ? <CheckIcon size={12} /> : null}What changed ({record.changes.length})</button>
                    {open === record.id ? <ul className="mt-1.5 space-y-1 text-xs text-ink">{record.changes.map((change) => <li key={change}>• {change}</li>)}</ul> : null}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
