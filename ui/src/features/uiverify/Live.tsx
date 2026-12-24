import { useEffect, useMemo, useRef, useState } from "react";

import { UiVerifyRecord, VerifyEvent, VerifyStep, loadUiVerifyEvents, loadUiVerifyPicture } from "../../api";
import { cx } from "../../shared/lib";
import { CheckIcon, Spinner } from "../../shared/ui/Icons";

/** Seconds since a time, ticking, so a person can see the run is alive. */
export function useElapsed(since: string, running: boolean) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const seconds = Math.max(0, Math.round((now - new Date(since).getTime()) / 1000));
  return seconds >= 60 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s` : `${seconds}s`;
}

export function ProgressBar({ record }: { record: UiVerifyRecord }) {
  const running = record.status === "running";
  const failed = record.status === "failed";
  return (
    <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={record.progress} aria-label="Progress of the run" className="relative h-2.5 w-full overflow-hidden rounded-full bg-subtle">
      <div className={cx("h-full rounded-full transition-[width] duration-700 ease-out", failed ? "bg-rose-500" : "bg-brand-600")} style={{ width: `${Math.max(record.progress, running ? 3 : 0)}%` }} />
      {running ? <div className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-r from-transparent via-white/25 to-transparent" /> : null}
    </div>
  );
}

const stepIcon = (status: VerifyStep["status"]) =>
  status === "done" ? (
    <span className="flex size-6 items-center justify-center rounded-full bg-emerald-500 text-white"><CheckIcon size={13} strokeWidth={3} /></span>
  ) : status === "running" ? (
    <span className="flex size-6 items-center justify-center rounded-full bg-brand-600 text-white"><Spinner size={13} /></span>
  ) : status === "failed" ? (
    <span className="flex size-6 items-center justify-center rounded-full bg-rose-500 text-xs font-bold text-white">!</span>
  ) : status === "skipped" ? (
    <span className="flex size-6 items-center justify-center rounded-full border border-line text-xs text-faint">–</span>
  ) : (
    <span className="size-6 rounded-full border-2 border-dashed border-line" />
  );

export function Steps({ steps }: { steps: VerifyStep[] }) {
  return (
    <ol className="space-y-0.5" aria-label="Steps">
      {steps.map((step, index) => (
        <li key={step.id} className={cx("flex gap-3 rounded-lg px-2 py-1.5 transition-colors", step.status === "running" && "bg-brand-50 dark:bg-brand-950/30")}>
          <div className="flex flex-col items-center">
            {stepIcon(step.status)}
            {index < steps.length - 1 ? <span className={cx("mt-1 w-px flex-1", step.status === "done" ? "bg-emerald-300 dark:bg-emerald-800" : "bg-line")} /> : null}
          </div>
          <div className="min-w-0 pb-2">
            <p className={cx("text-sm", step.status === "pending" || step.status === "skipped" ? "text-faint" : "font-medium text-ink")}>{step.label}</p>
            {step.detail ? <p className="mt-0.5 break-words text-xs text-muted">{step.detail}</p> : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** One picture that is fetched again on a timer; the old one stays until the new one has arrived, so it never flickers. */
function LivePicture({ token, id, name, running }: { token: string; id: string; name: string; running: boolean }) {
  const [src, setSrc] = useState<string | null>(null);
  const [stamp, setStamp] = useState(0);
  const current = useRef<string | null>(null);
  useEffect(() => {
    let stop = false;
    async function tick() {
      const url = await loadUiVerifyPicture(token, id, `live/${name}.png`).catch(() => null);
      if (stop || !url) return;
      const previous = current.current;
      current.current = url;
      setSrc(url);
      setStamp(Date.now());
      if (previous) window.setTimeout(() => URL.revokeObjectURL(previous), 2000);
    }
    void tick();
    if (!running) return () => void (stop = true);
    const timer = window.setInterval(tick, 2000);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [token, id, name, running]);
  useEffect(() => () => void (current.current && URL.revokeObjectURL(current.current)), []);
  if (!src) return <div className="flex h-40 items-center justify-center text-xs text-faint"><Spinner size={14} className="me-2" />Waiting for the first picture…</div>;
  return <img src={src} alt={`The page at ${name}, as it is now`} className="block w-full" data-stamp={stamp} />;
}

/** The page as it is right now, in a desktop and a phone frame, refreshed every couple of seconds while the agent works. */
export function LiveView({ token, record }: { token: string; record: UiVerifyRecord }) {
  const running = record.status === "running";
  const names = record.live ?? [];
  if (names.length === 0) {
    return (
      <div className="flex h-56 flex-col items-center justify-center rounded-xl border border-dashed border-line text-center text-sm text-muted">
        <p className="font-medium text-ink">The live view starts after the first look</p>
        <p className="mt-1 max-w-xs text-xs">Once the page has been looked at, a picture of it is saved every couple of seconds while the agent works, so you can watch it change.</p>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2 text-xs">
        {running ? <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 ring-1 ring-inset ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900"><span className="size-1.5 animate-pulse rounded-full bg-rose-500" />LIVE</span> : <span className="rounded-full bg-subtle px-2 py-0.5 font-semibold text-muted ring-1 ring-inset ring-line">Last picture</span>}
        <span className="text-muted">The page as it is now, refreshed every 2 seconds.</span>
      </div>
      <div className="flex items-start gap-3">
        {names.map((name, index) => (
          <figure key={name} className={cx("overflow-hidden rounded-xl border border-line-strong bg-surface shadow-md", index === 0 ? "min-w-0 flex-1" : "w-28 shrink-0 sm:w-36")}>
            <div className="flex items-center gap-1 border-b border-line bg-subtle px-2 py-1">
              <span className="size-2 rounded-full bg-rose-400" /><span className="size-2 rounded-full bg-amber-400" /><span className="size-2 rounded-full bg-emerald-400" />
              <figcaption className="ms-2 truncate text-[10px] text-muted">{name}</figcaption>
            </div>
            <LivePicture token={token} id={record.id} name={name} running={running} />
          </figure>
        ))}
      </div>
    </div>
  );
}

/** Before and after, one on top of the other, with a handle to drag between them. */
export function Compare({ token, record }: { token: string; record: UiVerifyRecord }) {
  const pictures = record.facts?.pictures ?? [];
  const withBoth = pictures.filter((picture) => picture.before && picture.after && picture.before !== picture.after);
  const [index, setIndex] = useState(0);
  const [split, setSplit] = useState(50);
  const picture = withBoth[Math.min(index, withBoth.length - 1)];
  const [images, setImages] = useState<{ before: string | null; after: string | null }>({ before: null, after: null });
  useEffect(() => {
    if (!picture) return;
    let stop = false;
    const urls: string[] = [];
    // The first piece of the long page: the part that is on screen when it opens.
    const top = (path: string) => path.replace(/\.png$/, "-1.png");
    Promise.all([loadUiVerifyPicture(token, record.id, top(picture.before!)), loadUiVerifyPicture(token, record.id, top(picture.after!))]).then(([before, after]) => {
      [before, after].forEach((url) => url && urls.push(url));
      if (!stop) setImages({ before, after });
    });
    return () => {
      stop = true;
      urls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [token, record.id, picture?.before, picture?.after]);
  if (!picture) return null;
  return (
    <section className="card space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">Before and after</h3>
        <div className="ms-auto flex flex-wrap gap-1">{withBoth.map((item, position) => <button key={item.name} type="button" className={cx("rounded-md px-2 py-0.5 text-xs", position === index ? "bg-brand-600 text-[var(--color-on-brand)]" : "bg-subtle text-muted hover:text-ink")} onClick={() => setIndex(position)}>{item.name}</button>)}</div>
      </div>
      {images.before && images.after ? (
        <div className="relative select-none overflow-hidden rounded-lg border border-line">
          <img src={images.before} alt="Before" className="block w-full" />
          <img src={images.after} alt="After" className="absolute inset-0 block w-full" style={{ clipPath: `inset(0 0 0 ${split}%)` }} />
          <div className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow" style={{ left: `${split}%` }} />
          <span className="pointer-events-none absolute start-2 top-2 rounded bg-black/60 px-1.5 py-0.5 text-[10px] font-semibold text-white">BEFORE</span>
          <span className="pointer-events-none absolute end-2 top-2 rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--color-on-brand)]">AFTER</span>
          <input type="range" min={0} max={100} value={split} onChange={(event) => setSplit(Number(event.target.value))} aria-label="Drag between before and after" className="absolute inset-x-0 bottom-2 mx-auto w-2/3" />
        </div>
      ) : (
        <div className="flex h-40 items-center justify-center text-xs text-faint"><Spinner size={14} className="me-2" />Loading the pictures…</div>
      )}
    </section>
  );
}

type FeedItem = { key: number; at: string; kind: "say" | "read" | "edit" | "run" | "test" | "step" | "plan"; text: string; detail?: string; ok?: boolean; running?: boolean; added?: number; removed?: number };

const kindStyle: Record<FeedItem["kind"], { label: string; cls: string }> = {
  say: { label: "AGENT", cls: "bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900" },
  read: { label: "READ", cls: "bg-sky-50 text-sky-700 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900" },
  edit: { label: "EDIT", cls: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900" },
  run: { label: "RUN", cls: "bg-slate-100 text-slate-700 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700" },
  test: { label: "TEST", cls: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900" },
  step: { label: "RUN", cls: "bg-subtle text-muted ring-line" },
  plan: { label: "PLAN", cls: "bg-violet-50 text-violet-700 ring-violet-200 dark:bg-violet-950/40 dark:text-violet-300 dark:ring-violet-900" },
};

/** Events become lines: a tool's start and end are one line that turns from "running" to done. */
function toFeed(events: VerifyEvent[]): FeedItem[] {
  const items: FeedItem[] = [];
  const open = new Map<string, FeedItem>();
  for (const event of events) {
    if (event.type === "message" && event.text) items.push({ key: event.seq, at: event.at, kind: "say", text: event.text });
    else if (event.type === "log" && event.text) items.push({ key: event.seq, at: event.at, kind: "step", text: event.text });
    else if (event.type === "plan" && event.items) items.push({ key: event.seq, at: event.at, kind: "plan", text: event.items.map((item) => `${item.status === "completed" ? "✓" : item.status === "in_progress" ? "…" : "·"} ${item.text}`).join("\n") });
    else if (event.type === "tool_start" && event.id) {
      const kind: FeedItem["kind"] = event.kind === "read" || event.kind === "search" ? "read" : event.kind === "edit" || event.kind === "write" ? "edit" : event.kind === "test" ? "test" : "run";
      if (event.kind === "plan") continue;
      const item: FeedItem = { key: event.seq, at: event.at, kind, text: event.title ?? event.tool ?? "", detail: event.command, running: true, added: event.added, removed: event.removed };
      open.set(event.id, item);
      items.push(item);
    } else if (event.type === "tool_end" && event.id) {
      const item = open.get(event.id);
      if (item) Object.assign(item, { running: false, ok: event.ok, ...(event.ok === false && event.output ? { detail: event.output.slice(-400) } : {}) });
    }
  }
  return items;
}

/** What is happening right now and everything that has happened: the run's steps and what the agent reads, edits and runs, as it does it. */
export function Feed({ token, record }: { token: string; record: UiVerifyRecord }) {
  const [events, setEvents] = useState<VerifyEvent[]>([]);
  const last = useRef(0);
  const box = useRef<HTMLDivElement>(null);
  const [follow, setFollow] = useState(true);
  const running = record.status === "running";
  useEffect(() => {
    setEvents([]);
    last.current = 0;
  }, [record.id]);
  useEffect(() => {
    let stop = false;
    async function poll() {
      const next = await loadUiVerifyEvents(token, record.id, last.current).catch(() => null);
      if (stop || !next || next.events.length === 0) return;
      last.current = next.last;
      setEvents((current) => [...current, ...next.events].slice(-600));
    }
    void poll();
    if (!running) return () => void (stop = true);
    const timer = window.setInterval(poll, 1200);
    return () => {
      stop = true;
      window.clearInterval(timer);
    };
  }, [token, record.id, running]);
  const items = useMemo(() => toFeed(events), [events]);
  const now = items.filter((item) => item.running).at(-1);
  useEffect(() => {
    if (follow && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [items.length, follow]);
  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
        <h3 className="text-sm font-semibold">What is happening</h3>
        {running ? <span className="inline-flex items-center gap-1.5 text-xs text-muted"><Spinner size={12} />{now ? now.text : record.stage ?? "Working"}</span> : <span className="text-xs text-muted">{items.length} events</span>}
        {!follow ? <button type="button" className="btn btn-ghost ms-auto !py-0.5 text-xs" onClick={() => setFollow(true)}>Jump to the latest</button> : null}
      </div>
      <div ref={box} className="max-h-[26rem] overflow-y-auto px-4 py-2 font-mono text-[12px] leading-5" onScroll={(event) => { const el = event.currentTarget; setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 24); }}>
        {items.length === 0 ? <p className="py-6 text-center font-sans text-xs text-faint">Nothing yet.</p> : null}
        {items.map((item) => (
          <div key={item.key} className="flex gap-2 py-0.5">
            <span className="w-[4.5rem] shrink-0 whitespace-nowrap text-faint">{new Date(item.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false })}</span>
            <span className={cx("h-4 shrink-0 rounded px-1 text-[10px] font-semibold leading-4 ring-1 ring-inset", kindStyle[item.kind].cls)}>{kindStyle[item.kind].label}</span>
            <div className="min-w-0 flex-1">
              <p className={cx("whitespace-pre-wrap break-words", item.kind === "say" ? "font-sans text-[13px] text-ink" : "text-ink")}>
                {item.text}
                {item.kind === "edit" && (item.added || item.removed) ? <span className="ms-2"><span className="text-emerald-600 dark:text-emerald-400">+{item.added ?? 0}</span> <span className="text-rose-600 dark:text-rose-400">−{item.removed ?? 0}</span></span> : null}
                {item.running ? <span className="ms-2 inline-block animate-pulse text-brand-600">●</span> : item.ok === false ? <span className="ms-2 text-rose-600">failed</span> : null}
              </p>
              {item.detail && item.kind !== "say" ? <p className="truncate text-faint">{item.detail}</p> : null}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
