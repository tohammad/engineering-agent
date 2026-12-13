import { Component, ReactNode, useEffect, useMemo, useRef, useState } from "react";

import { Catalog, DataAnswer, DataGuideInfo, DataNote, askData, deleteDataNote, loadDataAnswer, loadDataGuide, saveDataNote } from "../../api";
import { cx } from "../../shared/lib";
import { CheckIcon, SearchIcon, Spinner } from "../../shared/ui/Icons";
import { Markdown } from "../../shared/ui/Markdown";

const starters = [
  "What does the status field of a relationship mean, and where is it set?",
  "Which collections and fields does the supplier risk score come from?",
  "Where does the data on the supplier wide profile come from?",
  "How many suppliers are there per country?",
];

function Queries({ items }: { items: DataAnswer["queries"] }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div className="text-xs">
      <button type="button" className="font-medium text-faint hover:text-ink" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} what was asked of the database ({items.length})</button>
      {open ? (
        <ul className="mt-2 space-y-2">
          {items.map((item, index) => (
            <li key={index} className="rounded-lg bg-subtle p-2 ring-1 ring-line">
              <p className="font-medium text-ink">{item.summary || "A query"} {item.ok ? <span className="text-emerald-700 dark:text-emerald-300">ran{item.ms !== undefined ? ` in ${item.ms} ms` : ""}</span> : <span className="text-red-700 dark:text-red-300">was not run</span>}</p>
              {item.reason ? <p className="mt-0.5 text-red-700 dark:text-red-300">{item.reason}</p> : null}
              <pre className="mt-1 max-h-40 overflow-auto font-mono text-[11px] text-muted">{JSON.stringify(item.request, null, 1)}</pre>
              {item.ok ? <pre className="mt-1 max-h-40 overflow-auto font-mono text-[11px] text-ink">{JSON.stringify(item.result, null, 1)}</pre> : null}
              {item.hidden ? <p className="mt-1 text-faint">{item.hidden} personal values were removed from the result.</p> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** One answer that cannot be drawn says so and leaves the rest of the screen alone. */
class Safe extends Component<{ children: ReactNode }, { error: string }> {
  state = { error: "" };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  render() {
    return this.state.error ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">This answer could not be shown: {this.state.error}</p> : this.props.children;
  }
}

function Message({ item, onNote }: { item: DataAnswer; onNote: (text: string) => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const first = (item.answer ?? "").split(/\n\s*\n/)[0]?.replace(/[*_`#>]/g, "").trim().slice(0, 400) ?? "";
  async function save() {
    try {
      await onNote(text);
      setSaved(true);
      setAdding(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "It could not be saved.");
    }
  }
  return (
    <div className="space-y-2">
      <div className="ms-auto max-w-[85%] rounded-2xl rounded-tr-sm bg-brand-600 px-3.5 py-2 text-sm text-on-brand"><p className="whitespace-pre-wrap">{item.question}</p></div>
      <div className="max-w-[95%] space-y-2 rounded-2xl rounded-tl-sm border border-line bg-surface px-4 py-3" aria-live="polite">
        {item.status === "running" ? <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> {item.stage ?? "Working"}…</p> : null}
        {item.status === "failed" ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{item.error ?? "It did not finish."}</p> : null}
        {item.answer ? <Markdown text={item.answer} className="text-[13px]" /> : null}
        <Queries items={item.queries} />
        {item.status === "done" ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!item.live ? <span className="text-[11px] text-faint">From the code and the dictionary. The database was not read.</span> : item.queries.some((query) => query.ok) ? <span className="text-[11px] text-faint">Numbers read from the database, read-only.</span> : null}
            {saved ? <span className="inline-flex items-center gap-1 text-[11px] text-emerald-700 dark:text-emerald-300"><CheckIcon size={11} /> Added to the dictionary</span> : <button type="button" className="text-[11px] font-medium text-faint hover:text-ink" onClick={() => { setText(first); setAdding(!adding); }}>Add to the dictionary</button>}
          </div>
        ) : null}
        {adding ? (
          <div className="space-y-2 rounded-xl bg-subtle p-2">
            <p className="text-[11px] text-muted">What should every later answer know? Keep it to what a field means. No real names, emails or ids.</p>
            <textarea className="input min-h-20 w-full text-sm" value={text} onChange={(event) => setText(event.target.value)} maxLength={1500} />
            {error ? <p role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</p> : null}
            <div className="flex gap-2"><button type="button" className="btn btn-primary px-3 py-1 text-xs" onClick={() => void save()}>Save</button><button type="button" className="btn btn-ghost px-3 py-1 text-xs" onClick={() => setAdding(false)}>Cancel</button></div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Ask about data: a manager who builds reports asks what a field or collection means, where it is written and read, and, when the database is
 * connected, how many records have something. Answers come from the code and the team's dictionary; every query run against the database is shown.
 * The same questions can be asked in a Jira comment that starts with "ask data". See features/data-guide on the server.
 */
function DataGuideScreen({ token, catalog }: { token: string; catalog: Catalog }) {
  const [info, setInfo] = useState<DataGuideInfo | null>(null);
  const [appId, setAppId] = useState("");
  const [thread, setThread] = useState<DataAnswer[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const timer = useRef<number | undefined>(undefined);
  const end = useRef<HTMLDivElement>(null);

  const reload = () => loadDataGuide(token).then((loaded) => { setInfo(loaded); setAppId((current) => current || loaded.applications.find((item) => item.collections.length)?.id || loaded.applications[0]?.id || ""); }, () => undefined);
  useEffect(() => { void reload(); return () => window.clearTimeout(timer.current); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [thread]);

  const app = info?.applications.find((item) => item.id === appId);
  // One line per conversation in the history, newest first.
  const history = useMemo(() => {
    const seen = new Set<string>();
    return (info?.items ?? []).filter((item) => !seen.has(item.threadId) && seen.add(item.threadId));
  }, [info]);

  const follow = (id: string) => {
    window.clearTimeout(timer.current);
    loadDataAnswer(token, id).then(
      (record) => {
        setThread((current) => current.map((item) => (item.id === record.id ? record : item)));
        if (record.status === "running") timer.current = window.setTimeout(() => follow(id), 2000);
        else void reload();
      },
      () => undefined
    );
  };

  async function ask(question: string) {
    if (!question.trim()) return;
    setBusy(true);
    setError("");
    try {
      const record = await askData(token, { application: appId || undefined, question, threadId: thread[0]?.threadId });
      setThread((current) => [...current, record]);
      setText("");
      follow(record.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The question could not be sent.");
    } finally {
      setBusy(false);
    }
  }

  async function open(item: DataAnswer) {
    const loaded = (info?.items ?? []).filter((entry) => entry.threadId === item.threadId).reverse();
    setThread(loaded);
    loaded.filter((entry) => entry.status === "running").forEach((entry) => follow(entry.id));
  }

  const notes: DataNote[] = (info?.notes ?? []).filter((note) => !appId || note.applicationId === appId);
  void catalog;
  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_16rem]">
      <div className="min-w-0 space-y-4">
        <div>
          <h1 className="text-lg font-semibold">Ask about data</h1>
          <p className="mt-1 text-sm text-muted">Ask what a field or collection means, where the data comes from and goes, or which screen or report uses it. {app?.live ? "The database is connected read-only, so you can also ask how many records have something." : "The database is not connected here, so answers come from the code and the team's dictionary."}</p>
          <p className="mt-1 text-xs text-faint">In Jira, comment <span className="font-mono">ask data: your question</span> on any issue and the answer is posted as a reply.</p>
        </div>

        {info && info.applications.length > 1 ? (
          <label className="block max-w-xs text-xs font-medium text-muted">Application
            <select className="input mt-1 w-full" value={appId} onChange={(event) => { setAppId(event.target.value); setThread([]); }}>{info.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          </label>
        ) : null}

        <section className="space-y-5 rounded-2xl border border-line bg-subtle p-4">
          {thread.length === 0 ? (
            <div className="space-y-2">
              <p className="text-sm text-muted">Try one of these, or write your own.</p>
              <div className="flex flex-wrap gap-2">{starters.map((starter) => <button key={starter} type="button" className="rounded-full border border-line bg-surface px-3 py-1.5 text-left text-xs text-muted hover:border-line-strong hover:text-ink" onClick={() => void ask(starter)}>{starter}</button>)}</div>
              {app?.collections.length ? <p className="pt-1 text-xs text-faint">Collections it can count in: {app.collections.map((item) => item.name).join(", ")}.</p> : null}
            </div>
          ) : thread.map((item) => <Safe key={item.id}><Message item={item} onNote={async (value) => { await saveDataNote(token, { application: appId || undefined, text: value }); void reload(); }} /></Safe>)}
          <div ref={end} />
        </section>

        <div className="space-y-2">
          <textarea className="input min-h-20 w-full" value={text} maxLength={2000} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void ask(text); }} placeholder="Ask about a field, a collection, or a number…" aria-label="Your question" />
          {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" className="btn btn-primary" disabled={busy || !text.trim()} onClick={() => void ask(text)}>{busy ? <Spinner size={14} /> : <SearchIcon size={14} />} Ask</button>
            {thread.length ? <button type="button" className="btn btn-ghost" onClick={() => setThread([])}>New conversation</button> : null}
            <span className="text-xs text-faint">Ctrl+Enter sends. Follow-ups remember what was said above.</span>
          </div>
        </div>
      </div>

      <aside className="space-y-5">
        <section>
          <p className="section-title mb-2">Recent</p>
          {history.length ? (
            <ul className="card divide-y divide-line overflow-hidden">
              {history.slice(0, 12).map((item) => (
                <li key={item.id}><button type="button" className="block w-full px-3 py-2 text-left text-xs hover:bg-subtle" onClick={() => void open(item)}><span className="line-clamp-2">{item.question}</span></button></li>
              ))}
            </ul>
          ) : <p className="text-xs text-faint">Nothing asked yet.</p>}
        </section>
        <section>
          <p className="section-title mb-2">Dictionary notes</p>
          {notes.length ? (
            <ul className="space-y-2">
              {notes.slice(-8).reverse().map((note) => (
                <li key={note.id} className="rounded-lg border border-line bg-surface p-2 text-xs text-muted">
                  <p>{note.text}</p>
                  <button type="button" className="mt-1 text-[11px] text-faint hover:text-ink" onClick={() => void deleteDataNote(token, note.id).then(reload)}>Remove</button>
                </li>
              ))}
            </ul>
          ) : <p className="text-xs text-faint">What you add from an answer is kept here and starts every later answer.</p>}
        </section>
      </aside>
    </div>
  );
}

/** The screen, with a boundary so a bug here shows a message instead of blanking the whole console. */
export function DataGuide(props: { token: string; catalog: Catalog }) {
  return (
    <Safe>
      <DataGuideScreen {...props} />
    </Safe>
  );
}
