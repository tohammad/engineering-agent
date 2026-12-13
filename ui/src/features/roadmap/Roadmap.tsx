import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { loadStoryCosts, type StoryCost, loadRoadmap, loadRoadmapEpics, publishRoadmap, type Roadmap as RoadmapData, type RoadmapEpics, type RoadmapItem, type RoadmapState } from "../../api";
import { cx } from "../../shared/lib";
import { costWords, mergeBilling, money, tokenCount, type Billing } from "../../shared/cost";
import { Spinner, TimelineIcon } from "../../shared/ui/Icons";
import { ScreenshotButton } from "../../shared/ui/ScreenshotButton";
import { EpicRun } from "./EpicRun";

const look: Record<RoadmapState, { label: string; color: string; soft: string; icon: string }> = {
  done: { label: "Done", color: "#16a34a", soft: "rgba(22,163,74,.14)", icon: "✅" },
  active: { label: "In progress", color: "#2563eb", soft: "rgba(37,99,235,.14)", icon: "⏳" },
  "needs-info": { label: "Needs info", color: "#dc2626", soft: "rgba(220,38,38,.14)", icon: "🙋" },
  blocked: { label: "Blocked", color: "#d97706", soft: "rgba(217,119,6,.16)", icon: "⛔" },
  todo: { label: "To do", color: "#64748b", soft: "rgba(100,116,139,.14)", icon: "⬜" },
};
const order: RoadmapState[] = ["done", "active", "needs-info", "blocked", "todo"];
const day = 86_400_000;
const fmt = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "2-digit", month: "short" });

/** A ring that fills to the percentage, with the figure in its middle. */
function Ring({ percent }: { percent: number }) {
  const radius = 54;
  const length = 2 * Math.PI * radius;
  return (
    <div className="relative size-36 shrink-0" role="img" aria-label={`${percent} percent done`}>
      <svg viewBox="0 0 128 128" className="size-full -rotate-90">
        <circle cx="64" cy="64" r={radius} fill="none" stroke="currentColor" strokeWidth="12" className="text-line" />
        <circle cx="64" cy="64" r={radius} fill="none" stroke="url(#ring)" strokeWidth="12" strokeLinecap="round" strokeDasharray={length} strokeDashoffset={length * (1 - percent / 100)} style={{ transition: "stroke-dashoffset .8s ease" }} />
        <defs><linearGradient id="ring" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stopColor="#2563eb" /><stop offset="100%" stopColor="#16a34a" /></linearGradient></defs>
      </svg>
      <div className="absolute inset-0 grid place-items-center text-center"><div><div className="text-3xl font-semibold tabular-nums text-ink">{percent}<span className="text-lg">%</span></div><div className="text-[11px] uppercase tracking-wide text-muted">done</div></div></div>
    </div>
  );
}

function Tiles({ data }: { data: RoadmapData }) {
  return (
    <ul className="grid min-w-0 flex-1 grid-cols-2 gap-2 sm:grid-cols-5">
      {order.map((state) => (
        <li key={state} className="rounded-lg border border-line p-2.5" style={{ background: look[state].soft }}>
          <div className="text-2xl font-semibold tabular-nums" style={{ color: look[state].color }}>{data.counts[state]}</div>
          <div className="text-xs text-muted">{look[state].icon} {look[state].label}</div>
        </li>
      ))}
    </ul>
  );
}

/** One bar split by what each story is doing now. */
function Stack({ data }: { data: RoadmapData }) {
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full bg-subtle ring-1 ring-line" role="img" aria-label="Stories by state">
      {order.map((state) => (data.counts[state] ? <div key={state} title={`${look[state].label}: ${data.counts[state]}`} style={{ width: `${(data.counts[state] / Math.max(1, data.total)) * 100}%`, background: look[state].color }} /> : null))}
    </div>
  );
}

/** How a story key becomes a link: to the issue in the tracker, and to its run in this console when it has one. */
export interface StoryLinks {
  issue: (key: string) => string;
  run: (key: string) => string | undefined;
  openRun: (id: string) => void;
}

/** A story key that can be clicked: it opens the issue in the tracker in a new tab, and a small link beside it opens the run here. */
function Key({ id, links, className }: { id: string; links?: StoryLinks; className?: string }) {
  const run = links?.run(id);
  return (
    <span className="inline-flex items-center gap-1.5">
      {links ? <a href={links.issue(id)} target="_blank" rel="noreferrer" className={cx("text-brand-600 dark:text-brand-400 underline decoration-dotted underline-offset-2 hover:decoration-solid", className)} title={`Open ${id} in the tracker`}>{id}</a> : <span className={className}>{id}</span>}
      {run && links ? <button type="button" className="rounded border border-line px-1 text-[10px] font-medium text-muted hover:text-ink" onClick={() => links.openRun(run)} title={`Open the run of ${id} here`}>run</button> : null}
    </span>
  );
}

/** The timeline: one row per story, today marked, what happened solid and what is planned light. */
function Timeline({ data, links }: { data: RoadmapData; links?: StoryLinks }) {
  const first = data.start ? new Date(data.start).getTime() : Date.now();
  const last = Math.max(...data.items.map((item) => new Date(item.end).getTime()), new Date(data.generatedAt).getTime());
  const span = Math.max(day, last - first);
  const pct = (iso: string) => ((new Date(iso).getTime() - first) / span) * 100;
  const today = pct(data.generatedAt);
  const ticks = useMemo(() => {
    const count = Math.min(8, Math.max(2, Math.ceil(span / day / 2)));
    return Array.from({ length: count + 1 }, (_, index) => new Date(first + (span / count) * index).toISOString());
  }, [first, span]);
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-surface">
      <div className="min-w-[720px] p-3">
        <div className="relative ms-[220px] h-6 border-b border-line text-[11px] text-muted">
          {ticks.map((tick, index) => <span key={tick} className={cx("absolute whitespace-nowrap", index === 0 ? "" : index === ticks.length - 1 ? "-translate-x-full" : "-translate-x-1/2")} style={{ left: `${pct(tick)}%` }}>{fmt(tick)}</span>)}
        </div>
        <ol className="relative">
          <div className="pointer-events-none absolute inset-y-0 start-[220px] end-0" aria-hidden>
            {ticks.map((tick) => <span key={tick} className="absolute inset-y-0 border-s border-dashed border-line" style={{ left: `${pct(tick)}%` }} />)}
            <span className="absolute inset-y-0 border-s-2 border-rose-500" style={{ left: `${today}%` }}><span className="absolute -top-0.5 -translate-x-1/2 rounded bg-rose-500 px-1 text-[10px] font-medium text-white">today</span></span>
          </div>
          {data.items.map((item) => {
            const left = pct(item.start);
            const width = Math.max(1.5, pct(item.end) - left);
            const style = look[item.state];
            const planned = item.state !== "done" && item.state !== "active";
            return (
              <li key={item.key} className="relative flex h-9 items-center border-b border-line/60 last:border-b-0">
                <div className="w-[220px] shrink-0 pe-2"><Key id={item.key} links={links} className="font-mono text-[11px] font-semibold" /><span className="block truncate text-[11px] text-muted" title={item.summary}>{item.summary}</span></div>
                <div className="relative h-full flex-1">
                  <a
                    href={links?.issue(item.key)} target="_blank" rel="noreferrer"
                    className={cx("absolute top-1/2 h-5 -translate-y-1/2 overflow-hidden rounded-md hover:brightness-110", item.onCriticalPath && "ring-2 ring-offset-1 ring-violet-500/70")}
                    style={{ left: `${left}%`, width: `${width}%`, background: planned ? `repeating-linear-gradient(45deg, ${style.soft}, ${style.soft} 6px, transparent 6px, transparent 12px)` : style.soft, border: `1.5px ${planned ? "dashed" : "solid"} ${style.color}` }}
                    title={`${item.key} · ${style.label} · ${fmt(item.start)} → ${fmt(item.end)}${item.finished ? "" : " (estimate)"}${item.onCriticalPath ? " · on the longest chain" : ""}`}
                  >
                    {item.state === "done" ? <div className="size-full" style={{ background: style.color, opacity: 0.85 }} /> : item.state === "active" ? <div className="h-full" style={{ width: `${item.progress}%`, background: style.color, opacity: 0.85 }} /> : null}
                  </a>
                </div>
              </li>
            );
          })}
        </ol>
        <div className="mt-2 flex flex-wrap gap-3 ps-[220px] text-[11px] text-muted">
          <span><i className="me-1 inline-block h-2.5 w-4 rounded-sm" style={{ background: look.done.color }} />done</span>
          <span><i className="me-1 inline-block h-2.5 w-4 rounded-sm" style={{ background: look.active.color }} />in progress</span>
          <span><i className="me-1 inline-block h-2.5 w-4 rounded-sm border border-dashed" style={{ borderColor: look.todo.color }} />planned (estimate)</span>
          <span><i className="me-1 inline-block h-2.5 w-4 rounded-sm ring-2 ring-violet-500/70" />longest chain</span>
        </div>
      </div>
    </div>
  );
}

function Card({ item, cost, links }: { item: RoadmapItem; cost?: StoryCost; links?: StoryLinks }) {
  const style = look[item.state];
  return (
    <li className="rounded-lg border border-line bg-surface p-2.5 text-sm shadow-sm" style={{ borderInlineStartWidth: 4, borderInlineStartColor: style.color }}>
      <div className="flex items-center justify-between gap-2"><Key id={item.key} links={links} className="font-mono text-xs font-semibold" /><span className="rounded-full px-2 py-0.5 text-[10px] font-medium" style={{ background: style.soft, color: style.color }}>{style.icon} {style.label}</span></div>
      <p className="mt-1 line-clamp-2 text-xs text-ink">{item.summary}</p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-subtle"><div className="h-full rounded-full" style={{ width: `${item.progress}%`, background: style.color, transition: "width .6s" }} /></div>
      <div className="mt-1 flex justify-between text-[10px] text-muted"><span>{item.subtasks.total ? `${item.subtasks.done}/${item.subtasks.total} steps` : item.status}</span><span>{fmt(item.start)} → {fmt(item.end)}{item.finished ? "" : " ~"}</span></div>
      {item.blockedBy.length ? <p className="mt-1 text-[10px] text-muted">after {item.blockedBy.join(", ")}</p> : null}
      {cost ? <p className="mt-1 text-[10px] text-muted" title={costWords(cost.billing, cost.costUsd).title}>AI use {costWords(cost.billing, cost.costUsd).billed ? "💳 " : ""}{costWords(cost.billing, cost.costUsd).text} · {tokenCount(cost.tokens)} tokens</p> : null}
    </li>
  );
}

export function Roadmap({ token, links }: { token: string; links?: StoryLinks }) {
  const [catalogue, setCatalogue] = useState<RoadmapEpics | null>(null);
  const [app, setApp] = useState("");
  const [epic, setEpic] = useState(() => {
    // A link such as #roadmap/PROJ-123 opens that epic; otherwise the one chosen last.
    const linked = /^#roadmap\/([A-Za-z][A-Za-z0-9_]*-\d+)$/.exec(window.location.hash)?.[1];
    if (linked) return linked.toUpperCase();
    try { return localStorage.getItem("roadmap.epic") ?? ""; } catch { return ""; }
  });
  const [typed, setTyped] = useState("");
  const [data, setData] = useState<RoadmapData | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [posted, setPosted] = useState("");
  const [all, setAll] = useState(false);

  useEffect(() => {
    loadRoadmapEpics(token, app || undefined).then((value) => { setCatalogue(value); if (!app) setApp(value.application); }, (reason) => setError(reason instanceof Error ? reason.message : "The epics could not be listed."));
  }, [token, app]);

  const load = useCallback(async () => {
    if (!epic || !app) return;
    setBusy(true);
    setError("");
    try {
      setData(await loadRoadmap(token, app, epic, all));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The roadmap could not be read.");
    } finally {
      setBusy(false);
    }
  }, [token, app, epic, all]);

  useEffect(() => { void load(); }, [load]);
  // The picture follows the work: read again every minute while this screen is open.
  useEffect(() => { if (!epic) return; const timer = setInterval(() => void load(), 60_000); return () => clearInterval(timer); }, [load, epic]);

  const choose = (key: string) => {
    setEpic(key);
    setPosted("");
    try { localStorage.setItem("roadmap.epic", key); } catch { /* the choice is only a convenience */ }
    if (key) window.history.replaceState(null, "", `#roadmap/${key}`);
  };

  const post = async () => {
    setBusy(true);
    setPosted("");
    try {
      const done = await publishRoadmap(token, app, epic, true);
      setPosted(done.changed ? "Posted to Jira. It edits itself from now on." : "Already up to date in Jira.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "It could not be posted.");
    } finally {
      setBusy(false);
    }
  };

  const [costs, setCosts] = useState<Record<string, StoryCost>>({});
  useEffect(() => {
    if (!data) { setCosts({}); return; }
    let alive = true;
    loadStoryCosts(token, data.items.map((item) => item.key)).then((result) => { if (alive) setCosts(result.stories); }, () => { if (alive) setCosts({}); });
    return () => { alive = false; };
  }, [data, token]);
  const spent = useMemo(() => Object.values(costs).reduce((sum, item) => ({ costUsd: sum.costUsd + item.costUsd, tokens: sum.tokens + item.tokens, stories: sum.stories + 1 }), { costUsd: 0, tokens: 0, stories: 0 }), [costs]);
  const spentBilling = useMemo<Billing>(() => Object.values(costs).reduce<Billing | undefined>((merged, item) => mergeBilling(merged, item.billing), undefined) ?? "unknown", [costs]);
  const page = useRef<HTMLDivElement>(null);
  const waves = useMemo(() => (data ? Array.from({ length: data.waves }, (_, index) => data.items.filter((item) => item.wave === index)) : []), [data]);
  const daysLeft = data?.eta ? Math.max(0, Math.round((new Date(data.eta).getTime() - new Date(data.generatedAt).getTime()) / day)) : 0;

  return (
    <div ref={page} className="space-y-5 bg-canvas">
      <header className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><h1 className="flex items-center gap-2 text-xl font-semibold"><TimelineIcon size={22} /> Roadmap</h1><p className="text-sm text-muted">Where an epic stands, what each story waits for, and when it should finish.</p></div>
          <div className="flex items-center gap-2">
            <button type="button" className="btn btn-secondary" onClick={() => void load()} disabled={busy || !epic}>{busy ? <Spinner /> : "Refresh"}</button>
            <ScreenshotButton target={page} name={`roadmap-${epic || "epic"}`} className="btn btn-secondary" />
            <button type="button" className="btn btn-primary" onClick={() => void post()} disabled={busy || !data}>Post to Jira</button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-surface p-2.5">
          {catalogue && catalogue.applications.length > 1 ? <select className="input w-44" value={app} onChange={(event) => { setApp(event.target.value); setData(null); }} aria-label="Application">{catalogue.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select> : null}
          <select className="input min-w-64 flex-1" value={catalogue?.epics.some((item) => item.key === epic) ? epic : ""} onChange={(event) => choose(event.target.value)} aria-label="Epic">
            <option value="">Choose an epic…</option>
            {(catalogue?.epics ?? []).map((item) => <option key={item.key} value={item.key}>{item.key} · {item.summary}</option>)}
          </select>
          <form className="flex items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); if (/^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(typed.trim())) choose(typed.trim().toUpperCase()); }}>
            <input className="input w-32 font-mono" value={typed} onChange={(event) => setTyped(event.target.value)} placeholder="or type a key" aria-label="Epic key" />
            <button type="submit" className="btn btn-secondary" disabled={!typed.trim()}>Open</button>
          </form>
          <label className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted"><input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} /> Include tasks and bugs</label>
        </div>
      </header>

      {error ? <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p> : null}
      {posted ? <p role="status" className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">{posted}</p> : null}
      {!epic ? <p className="rounded-xl border border-dashed border-line p-8 text-center text-muted">Choose an epic to see its roadmap.</p> : null}
      {epic && !data && busy ? <div className="grid place-items-center p-10"><Spinner /></div> : null}

      {data ? (
        <>
          <section className="rounded-2xl border border-line bg-gradient-to-br from-surface to-subtle p-4">
            <div className="flex flex-wrap items-center gap-5">
              <Ring percent={data.progress} />
              <div className="min-w-0 flex-1 space-y-3">
                <div><div className="text-xs uppercase tracking-wide text-muted">{data.epic.key} · {data.epic.status}</div><h2 className="text-lg font-semibold">{data.epic.summary}</h2></div>
                <Stack data={data} />
                <p className="text-sm text-muted">
                  {data.total === 0 ? "This epic has no stories yet." : data.eta ? <>Expected to finish around <strong className="text-ink">{fmt(data.eta)}</strong> (about {daysLeft} day{daysLeft === 1 ? "" : "s"}), assuming {data.concurrency} stories at a time and about {data.daysPerStory} day{data.daysPerStory === 1 ? "" : "s"} each. An estimate, not a promise.</> : <strong className="text-emerald-400">All {data.total} stories are done. 🎉</strong>}
                </p>
              </div>
            </div>
            {spent.stories ? <p className="mt-3 text-sm text-muted" title={costWords(spentBilling, spent.costUsd).title}>AI use so far: <strong className="text-ink">{costWords(spentBilling, spent.costUsd).billed ? "💳 " : ""}{costWords(spentBilling, spent.costUsd).text}</strong> and {tokenCount(spent.tokens)} tokens across {spent.stories} of {data.total} stories{spent.stories ? <>, about {money(spent.costUsd / spent.stories)} a story</> : null}.</p> : null}
            <div className="mt-4"><Tiles data={data} /></div>
          </section>

          {app ? <EpicRun token={token} application={app} epic={epic} /> : null}

          {data.attention.length ? (
            <section className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3">
              <h3 className="mb-1 text-sm font-semibold text-amber-300">🚨 Needs attention</h3>
              <ul className="space-y-0.5 text-sm">{data.attention.map((item) => <li key={item.key}><Key id={item.key} links={links} className="font-mono font-semibold" /> {item.why}</li>)}</ul>
            </section>
          ) : null}

          {data.items.length ? <section className="space-y-2"><h3 className="text-sm font-semibold">📅 Timeline</h3><Timeline data={data} links={links} /></section> : null}

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">🌊 Plan by wave</h3>
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${Math.min(4, Math.max(1, waves.length))}, minmax(0, 1fr))` }}>
              {waves.map((items, index) => (
                <div key={index} className="min-w-0 rounded-xl border border-line bg-subtle/40 p-2">
                  <div className="mb-2 flex items-center justify-between px-1 text-xs"><span className="font-semibold">{items.every((item) => item.finished) ? "✅ " : ""}Wave {index + 1}</span><span className="text-muted">{index === 0 ? "can start now" : `after wave ${index}`}</span></div>
                  <ul className="space-y-2">{items.map((item) => <Card key={item.key} item={item} cost={costs[item.key]} links={links} />)}</ul>
                </div>
              ))}
            </div>
          </section>

          {data.criticalPath.length > 1 ? <p className="text-sm text-muted">🎯 Longest chain: <span className="font-mono text-ink">{data.criticalPath.join(" → ")}</span>. A delay there moves the finish.</p> : null}
          {data.next.length ? <p className="text-sm text-muted">▶️ Up next: <span className="font-mono text-ink">{data.next.join(", ")}</span></p> : null}
        </>
      ) : null}
    </div>
  );
}
