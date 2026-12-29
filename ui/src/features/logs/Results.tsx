import { ReactNode, useMemo, useState } from "react";
import { LogHit, LogSearchResult } from "../../api";
import { cx } from "../../shared/lib";
import { BugActions, OnFoundBug } from "./BugActions";
import { CopyIcon, SearchIcon } from "../../shared/ui/Icons";
import { bugBrief, bucketEvents, bucketIndex, clusterEvents, ErrorGroup, formatAgo, formatWhen, levelClass, matchesLocal, signalLabel, sortGroups, TimeBucket, windowLabel } from "./present";

export function LogResults({ applicationId, result, now, trackerLabel, onBug, onPickService }: { applicationId: string; result: LogSearchResult; now: number; trackerLabel: string; onBug: OnFoundBug; onPickService: (id: string) => void }) {
  const [mode, setMode] = useState<"grouped" | "lines">("grouped");
  const [sort, setSort] = useState<"count" | "recent">("count");
  const [text, setText] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [bucket, setBucket] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [openGroups, setOpenGroups] = useState<string[]>([]);
  const [openLine, setOpenLine] = useState("");
  const [copied, setCopied] = useState("");

  const discovered = useMemo(() => {
    const counts = new Map<string, number>();
    for (const event of result.events) {
      for (const code of event.codes ?? []) counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    return [...counts.entries()].sort((left, right) => right[1] - left[1]).slice(0, 12);
  }, [result.events]);

  const base = useMemo(() => result.events.filter((event) => matchesLocal(event, text, codes)), [result.events, text, codes]);
  const buckets = useMemo(() => bucketEvents(base, result.minutes, now), [base, result.minutes, now]);
  const shown = useMemo(() => {
    if (bucket === null) return base;
    return base.filter((event) => bucketIndex(Date.parse(event.timestamp), buckets) === bucket);
  }, [base, bucket, buckets]);
  const groups = useMemo(() => sortGroups(clusterEvents(shown), sort), [shown, sort]);
  const maxCount = Math.max(1, ...groups.map((group) => group.count));
  const services = useMemo(() => serviceRows(shown), [shown]);
  const errorCount = shown.filter((event) => event.level === "error").length;
  const securityCount = shown.filter((event) => event.signals.includes("security")).length;
  const share = shown.length === 0 ? 0 : Math.round((errorCount / shown.length) * 100);
  const filtering = text.trim() !== "" || codes.length > 0 || bucket !== null;
  const focus = hover ?? bucket;
  // A group has one title and every line in it; a single line is a group of one.
  const actions = (group: ErrorGroup) => <BugActions applicationId={applicationId} group={group} environment={result.environment} provider={result.provider} trackerLabel={trackerLabel} onBug={onBug} />;
  const terms = [...codes, text.trim()].filter((term) => term.length >= 2);

  async function copyBrief(group: ErrorGroup) {
    try {
      await navigator.clipboard.writeText(bugBrief(group, result.environment, result.minutes, result.provider));
      setCopied(group.signature);
      window.setTimeout(() => setCopied((current) => (current === group.signature ? "" : current)), 1600);
    } catch {
      setCopied("");
    }
  }

  function toggleCode(code: string) {
    setCodes((current) => (current.some((item) => item.toLowerCase() === code.toLowerCase()) ? current.filter((item) => item.toLowerCase() !== code.toLowerCase()) : [...current, code]));
  }

  return (
    <div className="border-t border-line">
      <div className="space-y-4 px-5 py-4 sm:px-6">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-ink" role="status">
              {shown.length} {shown.length === 1 ? "line" : "lines"}
              {shown.length !== result.events.length ? ` of ${result.events.length}` : ""} · {groups.length} distinct {groups.length === 1 ? "failure" : "failures"}
            </p>
            <p className="mt-0.5 text-xs text-muted">
              {result.summary ? `${result.summary} · ` : `${windowLabel(result.minutes)} · `}
              {result.environment} · {result.provider === "datadog" ? "Datadog" : "CloudWatch"}
              {result.truncated ? " · More lines match than are shown. Narrow the services, the codes, or the time." : ""}
            </p>
          </div>
          {filtering ? (
            <button
              type="button"
              className="btn btn-ghost text-xs"
              onClick={() => {
                setText("");
                setCodes([]);
                setBucket(null);
              }}
            >
              Clear filters
            </button>
          ) : null}
        </div>

        {securityCount > 0 ? (
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-800 ring-1 ring-red-300 ring-inset dark:bg-red-950/50 dark:text-red-200 dark:ring-red-800">
            <span aria-hidden className="mt-0.5 shrink-0 text-base leading-none">⚠</span>
            <span>
              {securityCount} {securityCount === 1 ? "line looks" : "lines look"} like a possible attack (authorization denial, forged identity header, injection or traversal probe, or an application indicator). They are tagged <span className="rounded bg-red-100 px-1 font-mono text-xs dark:bg-red-900/60">Security</span> below. Switch the Show filter to Security for a focused search.
            </span>
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Stat label="Lines in view" value={String(shown.length)} />
          <Stat label="Distinct failures" value={String(groups.length)} />
          <Stat label="Services" value={String(services.length)} />
          {securityCount > 0 ? <Stat label="Security" value={String(securityCount)} tone="alert" /> : <Stat label="Error share" value={`${share}%`} />}
        </div>

        {result.events.length === 0 ? (
          <p className="text-sm text-muted">Nothing matched in this window. Try a wider look-back, more services, or a different code.</p>
        ) : (
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_16rem]">
            <Timeline
              buckets={buckets}
              minutes={result.minutes}
              selected={bucket}
              hover={focus}
              onHover={setHover}
              onSelect={(index) => setBucket((current) => (current === index ? null : index))}
            />
            <ServiceBars rows={services} onPick={onPickService} />
          </div>
        )}

        {discovered.length > 0 ? (
          <div>
            <p className="field-label mb-1.5">Codes in this result</p>
            <div className="flex flex-wrap gap-1.5">
              {discovered.map(([code, count]) => {
                const on = codes.some((item) => item.toLowerCase() === code.toLowerCase());
                return (
                  <button key={code} type="button" aria-pressed={on} onClick={() => toggleCode(code)} className={cx("chip cursor-pointer font-mono", on && "chip-on")}>
                    {code}
                    <span className="text-faint">{count}</span>
                  </button>
                );
              })}
            </div>
            <p className="field-hint">Filters the lines already loaded. Add a code above and search again to ask {result.provider === "datadog" ? "Datadog" : "CloudWatch"}.</p>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg border border-line p-0.5" role="radiogroup" aria-label="How to list the lines">
            <Toggle on={mode === "grouped"} onClick={() => setMode("grouped")}>Grouped</Toggle>
            <Toggle on={mode === "lines"} onClick={() => setMode("lines")}>Lines</Toggle>
          </div>
          {mode === "grouped" ? (
            <div className="flex rounded-lg border border-line p-0.5" role="radiogroup" aria-label="Sort failures">
              <Toggle on={sort === "count"} onClick={() => setSort("count")}>Most common</Toggle>
              <Toggle on={sort === "recent"} onClick={() => setSort("recent")}>Newest</Toggle>
            </div>
          ) : null}
          <div className="relative min-w-[14rem] flex-1">
            <SearchIcon size={14} className="pointer-events-none absolute inset-y-0 start-2.5 my-auto text-faint" />
            <input className="input mt-0 py-1.5 ps-8" value={text} onChange={(event) => setText(event.target.value)} placeholder="Filter the loaded lines" aria-label="Filter the loaded lines" />
          </div>
        </div>
      </div>

      {shown.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-muted sm:px-6">Nothing in this slice. Clear the timeline or the code filter.</p>
      ) : mode === "grouped" ? (
        <ul className="divide-y divide-line border-t border-line">
          {groups.map((group) => (
            <GroupCard
              key={group.signature}
              group={group}
              max={maxCount}
              now={now}
              minutes={result.minutes}
              open={openGroups.includes(group.signature)}
              copied={copied === group.signature}
              terms={terms}
              openLine={openLine}
              onToggle={() => setOpenGroups((current) => (current.includes(group.signature) ? current.filter((item) => item !== group.signature) : [...current, group.signature]))}
              onToggleLine={(id) => setOpenLine((current) => (current === id ? "" : id))}
              onCopy={() => void copyBrief(group)}
              onPickService={onPickService}
              actions={actions(group)}
            />
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {shown.map((event, index) => (
            <LogRow key={`${event.timestamp}-${event.group}-${index}`} event={event} now={now} open={openLine === `line-${index}`} terms={terms} onToggle={() => setOpenLine(openLine === `line-${index}` ? "" : `line-${index}`)} onPickService={onPickService} actions={actions} />
          ))}
        </ul>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone?: "alert" }) {
  return (
    <div className={cx("rounded-lg px-3 py-2", tone === "alert" ? "bg-red-50 ring-1 ring-red-300 ring-inset dark:bg-red-950/50 dark:ring-red-800" : "bg-subtle")}>
      <p className={cx("text-[11px] font-medium uppercase tracking-wide", tone === "alert" ? "text-red-700 dark:text-red-300" : "text-faint")}>{label}</p>
      <p className={cx("mt-0.5 text-lg font-semibold tabular-nums", tone === "alert" ? "text-red-800 dark:text-red-200" : "text-ink")}>{value}</p>
    </div>
  );
}

function Toggle({ on, onClick, children }: { on: boolean; onClick: () => void; children: string }) {
  return (
    <button type="button" role="radio" aria-checked={on} onClick={onClick} className={cx("rounded-md px-2.5 py-1 text-xs font-medium", on ? "bg-brand-600 font-semibold text-[var(--color-on-brand)] ring-2 ring-brand-500/40" : "text-muted hover:text-ink")}>
      {children}
    </button>
  );
}

function Timeline({ buckets, minutes, selected, hover, onHover, onSelect }: { buckets: TimeBucket[]; minutes: number; selected: number | null; hover: number | null; onHover: (index: number | null) => void; onSelect: (index: number) => void }) {
  const max = Math.max(1, ...buckets.map((bucket) => bucket.error + bucket.warn + bucket.info));
  const active = hover === null ? null : buckets[hover];
  const total = active ? active.error + active.warn + active.info : 0;
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-3">
      <div className="mb-2 flex items-center justify-between gap-3">
        <p className="text-xs font-medium text-ink">When it happened</p>
        <p className="text-[11px] text-muted">{active ? `${formatWhen(active.start, minutes)}–${formatWhen(active.end, minutes)} UTC · ${total} ${total === 1 ? "line" : "lines"}` : "Click a bar to focus that slice"}</p>
      </div>
      <div className="flex h-28 items-end gap-0.5" onMouseLeave={() => onHover(null)}>
        {buckets.map((bucket, index) => {
          const count = bucket.error + bucket.warn + bucket.info;
          const on = selected === index;
          return (
            <button
              key={bucket.start}
              type="button"
              className={cx("flex h-full min-w-0 flex-1 items-end rounded-sm", on ? "bg-brand-50 ring-1 ring-brand-400 dark:bg-brand-950/40" : "hover:bg-subtle")}
              aria-pressed={on}
              aria-label={`${formatWhen(bucket.start, minutes)} to ${formatWhen(bucket.end, minutes)}, ${bucket.error} errors, ${bucket.warn} warnings, ${bucket.info} other`}
              onMouseEnter={() => onHover(index)}
              onFocus={() => onHover(index)}
              onBlur={() => onHover(null)}
              onClick={() => onSelect(index)}
            >
              <span className="flex w-full flex-col justify-end overflow-hidden rounded-sm" style={{ height: `${count === 0 ? 0 : Math.max(6, (count / max) * 100)}%` }}>
                {bucket.error > 0 ? <span className="w-full bg-red-500" style={{ height: `${(bucket.error / count) * 100}%` }} /> : null}
                {bucket.warn > 0 ? <span className="w-full bg-amber-400" style={{ height: `${(bucket.warn / count) * 100}%` }} /> : null}
                {bucket.info > 0 ? <span className="w-full bg-slate-300 dark:bg-slate-500" style={{ height: `${(bucket.info / count) * 100}%` }} /> : null}
              </span>
            </button>
          );
        })}
      </div>
      <div className="mt-1.5 flex justify-between text-[10px] tabular-nums text-faint">
        <span>{formatWhen(buckets[0]?.start ?? 0, minutes)}</span>
        <span>{formatWhen(buckets[Math.floor(buckets.length / 2)]?.start ?? 0, minutes)}</span>
        <span>{formatWhen(buckets[buckets.length - 1]?.end ?? 0, minutes)} UTC</span>
      </div>
      <div className="mt-2 flex gap-3 text-[10px] text-muted">
        <Legend className="bg-red-500" label="Errors" />
        <Legend className="bg-amber-400" label="Warnings" />
        <Legend className="bg-slate-300 dark:bg-slate-500" label="Other" />
      </div>
    </div>
  );
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      <span className={cx("size-2 rounded-sm", className)} />
      {label}
    </span>
  );
}

function ServiceBars({ rows, onPick }: { rows: Array<{ id: string; label: string; count: number }>; onPick: (id: string) => void }) {
  const max = rows[0]?.count ?? 1;
  return (
    <div className="rounded-xl border border-line bg-surface px-3 py-3">
      <p className="text-xs font-medium text-ink">Where it shows up</p>
      {rows.length === 0 ? (
        <p className="mt-3 text-xs text-muted">No lines in this slice.</p>
      ) : (
        <ul className="mt-2 space-y-1.5">
          {rows.map((row) => (
            <li key={`${row.id}-${row.label}`}>
              {row.id ? (
                <button type="button" className="block w-full text-start" onClick={() => onPick(row.id)} title="Search this service next">
                  <ServiceShare row={row} max={max} />
                </button>
              ) : (
                <ServiceShare row={row} max={max} />
              )}
            </li>
          ))}
        </ul>
      )}
      <p className="mt-2 text-[10px] leading-relaxed text-faint">A labeled service comes from logs.yaml. Click one to select it for the next search.</p>
    </div>
  );
}

function ServiceShare({ row, max }: { row: { label: string; count: number }; max: number }) {
  return (
    <>
      <span className="flex items-center justify-between gap-2 text-[11px]">
        <span className="truncate text-ink">{row.label}</span>
        <span className="tabular-nums text-faint">{row.count}</span>
      </span>
      <span className="mt-0.5 block h-1.5 overflow-hidden rounded bg-subtle">
        <span className="block h-full rounded bg-brand-500" style={{ width: `${Math.max(8, (row.count / max) * 100)}%` }} />
      </span>
    </>
  );
}

function GroupCard({
  group,
  max,
  now,
  minutes,
  open,
  copied,
  terms,
  openLine,
  onToggle,
  onToggleLine,
  onCopy,
  onPickService,
  actions,
}: {
  group: ErrorGroup;
  max: number;
  now: number;
  minutes: number;
  open: boolean;
  copied: boolean;
  terms: string[];
  openLine: string;
  onToggle: () => void;
  onToggleLine: (id: string) => void;
  onCopy: () => void;
  onPickService: (id: string) => void;
  actions: ReactNode;
}) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? group.events : group.events.slice(0, 8);
  const hasSecurity = group.signals.includes("security");
  const bar = hasSecurity ? "bg-red-600" : group.level === "error" ? "bg-red-500" : group.level === "warn" ? "bg-amber-400" : "bg-slate-400";
  return (
    <li className={cx("px-5 py-4 sm:px-6", hasSecurity && "bg-red-50/60 dark:bg-red-950/30")}>
      <div className="flex items-start gap-3">
        <div className="w-12 shrink-0 pt-0.5 text-center">
          <p className="text-lg font-semibold tabular-nums leading-none text-ink">{group.count}</p>
          <p className="mt-1 text-[10px] uppercase tracking-wide text-faint">{group.count === 1 ? "line" : "lines"}</p>
        </div>
        <div className="min-w-0 flex-1">
          <div className="h-1.5 overflow-hidden rounded bg-subtle" title={`${group.count} of ${max}`}>
            <div className={cx("h-full rounded", bar)} style={{ width: `${Math.max(6, (group.count / max) * 100)}%` }} />
          </div>
          <button type="button" className="mt-2 block w-full text-start" aria-expanded={open} onClick={onToggle}>
            <span className="font-mono text-xs leading-relaxed text-ink">{group.title}</span>
          </button>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <span className={cx("chip px-1.5 py-0 text-[10px] uppercase", levelClass(group.level))}>{group.level}</span>
            {group.codes.map((code) => (
              <span key={code} className="chip px-1.5 py-0 font-mono text-[10px]">{code}</span>
            ))}
            {group.services.map((service) => (
              service.id ? (
                <button key={service.label} type="button" className="chip cursor-pointer px-1.5 py-0 text-[10px]" onClick={() => onPickService(service.id)} title="Search this service next">{service.label}</button>
              ) : (
                <span key={service.label} className="chip px-1.5 py-0 text-[10px]">{service.label}</span>
              )
            ))}
            {group.signals.map((signal) => (
              <span key={signal} className={cx("chip px-1.5 py-0 text-[10px]", signal === "security" && "bg-red-100 text-red-800 ring-1 ring-red-300 ring-inset dark:bg-red-900/60 dark:text-red-200 dark:ring-red-800")}>{signalLabel(signal)}</span>
            ))}
            <span className="text-[11px] text-faint" title={`${group.firstSeen} → ${group.lastSeen}`}>
              {formatAgo(group.lastSeen, now)} · first {formatAgo(group.firstSeen, now)}
            </span>
          </div>
        </div>
        <button type="button" className="btn btn-ghost shrink-0 px-2 py-1 text-xs" onClick={onCopy}>
          <CopyIcon size={13} />
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <div className="mt-2 sm:ms-15">{actions}</div>
      {open ? (
        <div className="mt-3 border-s border-line ps-3 sm:ms-12">
          <ul className="divide-y divide-line rounded-lg border border-line">
            {visible.map((event, index) => (
              <LogRow key={`${event.timestamp}-${index}`} event={event} now={now} open={openLine === `${group.signature}-${index}`} terms={terms} onToggle={() => onToggleLine(`${group.signature}-${index}`)} onPickService={onPickService} />
            ))}
          </ul>
          {group.events.length > 8 ? (
            <button type="button" className="btn btn-ghost mt-1 px-2 text-xs" onClick={() => setShowAll((current) => !current)}>
              {showAll ? "Show fewer" : `Show the other ${group.events.length - 8}`}
            </button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function LogRow({ event, now, open, terms, onToggle, onPickService, actions }: { event: LogHit; now: number; open: boolean; terms: string[]; onToggle: () => void; onPickService: (id: string) => void; actions?: (group: ErrorGroup) => ReactNode }) {
  const time = event.timestamp.replace("T", " ").replace(/\.\d+Z$/, " UTC");
  const hasSecurity = event.signals.includes("security");
  return (
    <li className={cx("flex items-start gap-3 px-3 py-2.5", hasSecurity ? "bg-red-50/70 hover:bg-red-50 dark:bg-red-950/30 dark:hover:bg-red-950/50" : "hover:bg-subtle/60")}>
      <button type="button" className={cx("mt-0.5 chip shrink-0 px-1.5 py-0 text-[10px] uppercase", levelClass(event.level))} aria-expanded={open} onClick={onToggle}>
        {event.level}
      </button>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <button type="button" className="font-mono text-[11px] text-faint" title={time} onClick={onToggle}>{formatAgo(event.timestamp, now)}</button>
          {event.service ? (
            event.serviceId ? (
              <button type="button" className="chip cursor-pointer px-1.5 py-0 text-[10px]" title="Search this service next" onClick={() => onPickService(event.serviceId ?? "")}>
                {event.service}
              </button>
            ) : (
              <span className="chip px-1.5 py-0 text-[10px]">{event.service}</span>
            )
          ) : null}
          {event.pod ? <span className="chip px-1.5 py-0 font-mono text-[10px]" title="Pod">{event.pod}</span> : null}
          <button type="button" className="truncate font-mono text-[11px] text-muted" title={event.group} onClick={onToggle}>{event.group}</button>
          {(event.codes ?? []).map((code) => (
            <span key={code} className="chip px-1.5 py-0 font-mono text-[10px]">{code}</span>
          ))}
          {event.signals.map((signal) => (
            <span key={signal} className={cx("chip px-1.5 py-0 text-[10px]", signal === "security" && "bg-red-100 text-red-800 ring-1 ring-red-300 ring-inset dark:bg-red-900/60 dark:text-red-200 dark:ring-red-800")}>{signalLabel(signal)}</span>
          ))}
        </div>
        <button type="button" className={cx("mt-1 block w-full text-start font-mono text-xs leading-relaxed text-ink", open ? "whitespace-pre-wrap break-words" : "line-clamp-2")} aria-expanded={open} onClick={onToggle}>
          <Highlight text={event.message} terms={terms} />
        </button>
        {open ? <LineDetail event={event} /> : null}
        {open && actions ? <div className="mt-2">{actions(clusterEvents([event])[0])}</div> : null}
      </div>
    </li>
  );
}

function LineDetail({ event }: { event: LogHit }) {
  const [copied, setCopied] = useState(false);
  const fields = event.fields ?? [];
  async function copyLine() {
    const body = [event.timestamp, event.pod ? `pod ${event.pod}` : "", event.group, event.stream, "", event.message].filter(Boolean).join("\n");
    try {
      await navigator.clipboard.writeText(body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  }
  return (
    <div className="mt-2 space-y-1.5">
      {event.stream && event.stream !== event.pod ? <p className="truncate font-mono text-[11px] text-faint" title={event.stream}>{event.stream}</p> : null}
      {fields.length > 0 ? (
        <dl className="space-y-0.5">
          {fields.map((field) => (
            <div key={field.name} className="grid grid-cols-[minmax(0,10rem)_minmax(0,1fr)] gap-2 font-mono text-[11px]">
              <dt className="truncate text-faint" title={field.name}>{field.name}</dt>
              <dd className="break-words text-ink">{field.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => void copyLine()}>
        <CopyIcon size={13} />
        {copied ? "Copied" : "Copy line"}
      </button>
    </div>
  );
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const unique = [...new Set(terms.map((term) => term.trim()).filter((term) => term.length >= 2))];
  if (unique.length === 0) return text;
  const pattern = new RegExp(`(${unique.map(escapeRegExp).join("|")})`, "gi");
  const parts = text.split(pattern);
  return parts.map((part, index) => {
    const marked = unique.some((term) => part.toLowerCase() === term.toLowerCase());
    return marked ? (
      <mark key={`${index}-${part.slice(0, 12)}`} className="rounded bg-amber-200/80 px-0.5 text-ink dark:bg-amber-700/60">{part}</mark>
    ) : (
      <span key={`${index}-t`}>{part}</span>
    );
  });
}

function serviceRows(events: LogHit[]) {
  const rows = new Map<string, { id: string; label: string; count: number }>();
  for (const event of events) {
    const label = event.service || "Unlabeled";
    const id = event.serviceId || "";
    const key = id || label;
    const row = rows.get(key) ?? { id, label, count: 0 };
    row.count += 1;
    rows.set(key, row);
  }
  return [...rows.values()].sort((left, right) => right.count - left.count).slice(0, 6);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
