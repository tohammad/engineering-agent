import { useCallback, useEffect, useMemo, useState } from "react";

import { deleteTrace, loadTrace, loadTraces, setTraceRecording, type ProbeStatus, type TraceCheckpoint, type TraceEvent, type TraceProfile, type TraceRecord, type TraceSummary } from "../../api";
import { cx } from "../../shared/lib";
import { diffJson, isEmptyValue, type JsonChange } from "../../shared/jsonDiff";
import { CheckIcon, CopyIcon, InfoIcon, Spinner, StopIcon, TimelineIcon } from "../../shared/ui/Icons";

const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);
const clock = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
const copy = (text: string) => { try { void navigator.clipboard.writeText(text); } catch { /* the text is on screen */ } };

/** The data of an event as text: a plain `{ text }` is shown as the text (and read as JSON when it is JSON), anything else as formatted JSON. */
function readable(data: unknown): { text: string; json: boolean } {
  if (data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === 1 && typeof (data as { text?: unknown }).text === "string") {
    const text = (data as { text: string }).text;
    try { return { text: JSON.stringify(JSON.parse(text), null, 2), json: true }; } catch { return { text, json: false }; }
  }
  return { text: JSON.stringify(data, null, 2) ?? "null", json: true };
}

/** For the comparison, data that is one text is read as JSON when it can be, so the two steps compare field by field. */
function comparable(data: unknown): unknown {
  if (data && typeof data === "object" && !Array.isArray(data) && Object.keys(data).length === 1 && typeof (data as { text?: unknown }).text === "string") {
    try { return JSON.parse((data as { text: string }).text); } catch { return data; }
  }
  return data;
}

const short = (value: unknown) => {
  const text = typeof value === "string" ? JSON.stringify(value) : (JSON.stringify(value) ?? "undefined");
  return text.length > 140 ? `${text.slice(0, 140)}…` : text;
};

function Changes({ before, after, againstLabel }: { before: unknown; after: unknown; againstLabel: string }) {
  const changes = useMemo(() => diffJson(comparable(before), comparable(after)), [before, after]);
  if (changes.length === 0) return <p className="text-xs text-muted">Nothing changed since “{againstLabel}”.</p>;
  const label = (change: JsonChange) => (change.kind === "removed" ? "removed" : change.kind === "added" ? "added" : isEmptyValue(change.after) ? "emptied" : "changed");
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-ink">Changed since “{againstLabel}” ({changes.length})</p>
      <ul className="space-y-1 text-xs">
        {changes.map((change, index) => (
          <li key={`${change.path}-${index}`} className="rounded-md border border-line bg-subtle/50 px-2 py-1.5">
            <span className={cx("me-2 rounded px-1.5 py-px text-[10px] font-semibold uppercase", label(change) === "added" ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300" : label(change) === "changed" ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300" : "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300")}>{label(change)}</span>
            <span className="font-mono">{change.path}</span>
            {change.kind !== "added" ? <span className="ms-2 break-all font-mono text-muted line-through decoration-red-400/60">{short(change.before)}</span> : null}
            {change.kind !== "removed" ? <span className="ms-2 break-all font-mono text-ink">{change.kind === "changed" ? "→ " : ""}{short(change.after)}</span> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Step({ index, checkpoint, event, previous, compared, comparedLabel, probe }: { probe?: ProbeStatus; index: number; checkpoint?: TraceCheckpoint; event?: TraceEvent; previous?: TraceEvent; compared?: TraceEvent; comparedLabel?: string }) {
  const [open, setOpen] = useState(false);
  const title = checkpoint?.label ?? `Other step: ${event?.step}`;
  const delta = event && previous ? Date.parse(event.at) - Date.parse(previous.at) : undefined;
  const shown = event ? readable(event.data) : undefined;
  return (
    <li className="relative ps-9">
      <span className={cx("absolute start-0 top-1 flex size-6 items-center justify-center rounded-full text-[11px] font-semibold", event ? "bg-brand-600 text-white" : "border border-dashed border-line-strong text-faint")} aria-hidden="true">{event ? index : "–"}</span>
      <div className={cx("rounded-lg border px-4 py-3", event ? "border-line bg-surface" : "border-dashed border-line bg-subtle/30")}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold text-ink">{title}</h3>
          {checkpoint?.service || event?.service ? <span className="chip px-1.5 py-0 text-[10px]">{checkpoint?.service || event?.service}</span> : null}
          <span className="ms-auto text-xs text-muted">{event ? `${clock(event.at)}${delta !== undefined ? ` · +${delta < 1000 ? `${delta} ms` : `${(delta / 1000).toFixed(1)} s`}` : ""}` : "Not reached in this run"}</span>
        </div>
        {checkpoint?.explanation ? <p className="mt-1.5 text-sm leading-relaxed text-muted">{checkpoint.explanation}</p> : null}
        {probe ? (
          <p className="mt-1.5 flex items-start gap-1.5 text-[11px] text-muted">
            <span className={cx("mt-1 size-2 shrink-0 rounded-full", probe.state === "armed" ? "bg-green-500" : probe.state === "waiting" ? "bg-amber-500" : "bg-red-500")} aria-hidden="true" />
            <span>{probe.state === "armed" ? "Attached" : probe.state === "waiting" ? "Not attached" : "Problem"}: {probe.detail}{probe.where ? <span className="ms-1 font-mono text-faint">{probe.where}</span> : null}</span>
          </p>
        ) : null}
        {checkpoint?.where ? (
          <p className="mt-1.5 flex items-center gap-1.5 font-mono text-[11px] text-faint">
            <span className="break-all">{checkpoint.where}</span>
            <button type="button" className="shrink-0 hover:text-ink" aria-label={`Copy the location of ${title}`} onClick={() => copy(checkpoint.where ?? "")}><CopyIcon size={11} /></button>
          </p>
        ) : null}
        {event && shown ? (
          <div className="mt-3 space-y-3">
            {compared && comparedLabel ? <Changes before={compared.data} after={event.data} againstLabel={comparedLabel} /> : null}
            <div>
              <div className="flex items-center gap-3">
                <button type="button" className="text-xs font-medium text-brand-600 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Hide the data" : "Show the data"} ({shown.text.length.toLocaleString()} characters)</button>
                {open ? <button type="button" className="inline-flex items-center gap-1 text-xs text-muted hover:text-ink" onClick={() => copy(shown.text)}><CopyIcon size={12} />Copy</button> : null}
                {event.truncated ? <span className="text-xs text-amber-700 dark:text-amber-300">cut: it was longer than a trace keeps</span> : null}
              </div>
              {open ? <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md border border-line bg-black/80 p-3 font-mono text-[11px] leading-relaxed text-emerald-100/90">{shown.text}</pre> : null}
            </div>
          </div>
        ) : null}
      </div>
    </li>
  );
}

/**
 * Follow one run of a flow step by step. A profile of the application names the checkpoints and says why each exists; while a flow is switched on
 * the engine attaches to each service's debugger and records what each step received and produced, without changing the application, and this page lays the steps out in order, with what changed between steps that
 * should be compared. Nothing is recorded unless someone switches a flow on here, and it switches itself off.
 */
export function Traces({ token }: { token: string }) {
  const [profiles, setProfiles] = useState<TraceProfile[]>([]);
  const [flow, setFlow] = useState("");
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [maxMinutes, setMaxMinutes] = useState(480);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [minutes, setMinutes] = useState(60);
  const [busy, setBusy] = useState(false);
  const [openId, setOpenId] = useState("");
  const [trace, setTrace] = useState<TraceRecord | null>(null);

  const profile = profiles.find((item) => item.id === flow) ?? profiles[0];

  const refresh = useCallback(async () => {
    try {
      const data = await loadTraces(token, flow || undefined);
      setProfiles(data.profiles);
      setTraces(data.traces);
      setMaxMinutes(data.maxRecordingMinutes);
      if (!flow && data.flow) setFlow(data.flow);
      setError("");
    } catch (reason) {
      setError(message(reason, "The flows could not be loaded."));
    } finally {
      setLoaded(true);
    }
  }, [token, flow]);
  useEffect(() => { void refresh(); }, [refresh]);

  // While the page is open the list and the open run follow what the services report.
  useEffect(() => {
    const timer = window.setInterval(() => {
      void refresh();
      if (flow && openId) void loadTrace(token, flow, openId).then((data) => setTrace(data.trace), () => undefined);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [refresh, token, flow, openId]);

  async function open(id: string) {
    setOpenId(id);
    try { setTrace((await loadTrace(token, profile.id, id)).trace); } catch (reason) { setError(message(reason, "That run could not be opened.")); }
  }

  async function record(on: boolean) {
    if (!profile) return;
    setBusy(true);
    try { await setTraceRecording(token, profile.id, on ? minutes : 0); await refresh(); } catch (reason) { setError(message(reason, "It could not be switched.")); } finally { setBusy(false); }
  }

  async function remove(id: string) {
    try { await deleteTrace(token, profile.id, id); if (openId === id) { setOpenId(""); setTrace(null); } await refresh(); } catch (reason) { setError(message(reason, "It could not be removed.")); }
  }

  // The steps in the profile's order, each with the run's event for it; events the profile does not name come last.
  const steps = useMemo(() => {
    if (!trace || !profile) return [];
    const byStep = new Map<string, TraceEvent>();
    for (const event of trace.events) if (!byStep.has(event.step)) byStep.set(event.step, event);
    const known = profile.checkpoints.map((checkpoint) => ({ checkpoint, event: byStep.get(checkpoint.id) }));
    const unknown = trace.events.filter((event) => !profile.checkpoints.some((checkpoint) => checkpoint.id === event.step)).map((event) => ({ checkpoint: undefined, event }));
    return [...known, ...unknown];
  }, [trace, profile]);

  if (!loaded) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading the flows…</p>;
  if (profiles.length === 0) return <div className="card px-5 py-5 text-sm text-muted">{error || "No flows can be traced. Add a traces.yaml to the application's folder in agent-config."}</div>;

  const recording = profile.recording;
  const reached = trace ? new Set(trace.events.map((event) => event.step)).size : 0;
  let shownNumber = 0;
  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><TimelineIcon size={18} />Flow traces</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">Follow one run of a flow step by step: what each step received and what it produced, and why the step exists. Nothing is recorded until you switch a flow on, and it switches itself off. Secrets are removed from what is kept.</p>
      </div>

      {error ? <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      {profiles.length > 1 ? (
        <div role="tablist" aria-label="Flows" className="flex flex-wrap gap-2">
          {profiles.map((item) => <button key={item.id} type="button" role="tab" aria-selected={item.id === profile.id} onClick={() => { setFlow(item.id); setOpenId(""); setTrace(null); }} className={cx("btn text-xs", item.id === profile.id ? "btn-primary" : "btn-secondary")}>{item.label}{item.recording.on ? " ●" : ""}</button>)}
        </div>
      ) : null}

      <section className="card space-y-3 px-5 py-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-80">
            <h2 className="text-base font-semibold text-ink">{profile.label}</h2>
            <p className="mt-1 text-sm leading-relaxed text-muted">{profile.description}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {recording.on ? (
              <>
                <span className="inline-flex items-center gap-2 text-sm text-ink"><span className="size-2.5 animate-pulse rounded-full bg-red-500" />Recording until {recording.until ? clock(recording.until) : "…"}</span>
                <button type="button" className="btn btn-secondary text-xs" disabled={busy} onClick={() => void record(false)}><StopIcon size={13} />Stop</button>
              </>
            ) : (
              <>
                <label htmlFor="trace-minutes" className="sr-only">Record for</label>
                <select id="trace-minutes" className="input w-auto py-1 text-sm" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
                  {[15, 60, 240, 480].filter((value) => value <= maxMinutes).map((value) => <option key={value} value={value}>{value < 60 ? `${value} minutes` : `${value / 60} hour${value === 60 ? "" : "s"}`}</option>)}
                </select>
                <button type="button" className="btn btn-primary text-xs" disabled={busy} onClick={() => void record(true)}>{busy ? <Spinner size={13} /> : <span className="size-2 rounded-full bg-red-300" />}Record this flow</button>
              </>
            )}
          </div>
        </div>
        {recording.on ? <p className="text-xs text-muted">Now run the flow (for example save a supplier's headquarters address). Each step appears below as it is reached. The engine attaches to the services' debug ports, so nothing in the applications changes. Start each service in debug mode (Local services) and see below whether its steps are attached.</p> : null}
      </section>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,17rem)_minmax(0,1fr)]">
        <section className="card self-start overflow-hidden">
          <h2 className="border-b border-line bg-subtle/60 px-4 py-3 text-sm font-semibold text-ink">Recorded runs</h2>
          {traces.length === 0 ? <p className="px-4 py-4 text-sm text-muted">{recording.on ? "Waiting for a run…" : "Nothing recorded yet. Switch the flow on, then run it."}</p> : (
            <ul className="divide-y divide-line">
              {traces.map((item) => (
                <li key={item.id} className={cx("flex items-center", item.id === openId && "bg-brand-50/50 dark:bg-brand-950/20")}>
                  <button type="button" className="min-w-0 flex-1 px-4 py-2.5 text-start hover:bg-subtle/60" aria-current={item.id === openId ? "true" : undefined} onClick={() => void open(item.id)}>
                    <span className="block truncate font-mono text-xs text-ink">{item.id}</span>
                    <span className="block text-[11px] text-muted">{when(item.startedAt)} · {item.steps} step{item.steps === 1 ? "" : "s"}</span>
                  </button>
                  <button type="button" className="px-3 text-faint hover:text-red-600" aria-label={`Remove the run ${item.id}`} onClick={() => void remove(item.id)}>✕</button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-live="polite">
          {!trace ? <div className="card px-5 py-5 text-sm text-muted">Choose a run to see its steps.</div> : (
            <div className="space-y-3">
              <p className="flex flex-wrap items-center gap-x-3 text-sm text-muted"><span className="font-mono text-ink">{trace.id}</span><span>{when(trace.startedAt)}</span><span className="inline-flex items-center gap-1"><CheckIcon size={13} />{reached} of {profile.checkpoints.length} steps reached</span></p>
              <ol className="space-y-3">
                {steps.map(({ checkpoint, event }, position) => {
                  if (event) shownNumber += 1;
                  const compared = checkpoint?.compareWith ? steps.find((item) => item.checkpoint?.id === checkpoint.compareWith) : undefined;
                  const previous = event ? steps.slice(0, position).reverse().find((item) => item.event)?.event : undefined;
                  return <Step key={`${checkpoint?.id ?? event?.step}-${position}`} index={shownNumber} checkpoint={checkpoint} event={event} previous={previous} compared={compared?.event} comparedLabel={compared?.checkpoint?.label} probe={recording.on && checkpoint ? profile.probes?.[checkpoint.id] : undefined} />;
                })}
              </ol>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
