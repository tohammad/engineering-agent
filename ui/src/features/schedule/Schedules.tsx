import { useCallback, useEffect, useState } from "react";

import { Catalog, ScheduleKind, ScheduledRun, Sequence, cancelSchedule, createSchedule, createSequence, loadSchedules, loadSequences } from "../../api";
import { HowFar, readHowFar } from "../../shared/ui/HowFar";
import { SequenceList } from "./SequenceList";
import { cx, keyExamples, keyRegExp, localInputValue, readKeys, whenText } from "../../shared/lib";
import { ScreenHelp } from "../guide/screens";
import { ClockIcon, Spinner, XIcon } from "../../shared/ui/Icons";

const statusText: Record<ScheduledRun["status"], string> = { scheduled: "Waiting", started: "Started", failed: "Did not start", cancelled: "Cancelled" };
const statusTone: Record<ScheduledRun["status"], string> = {
  scheduled: "text-sky-700 dark:text-sky-300",
  started: "text-emerald-700 dark:text-emerald-400",
  failed: "text-red-700 dark:text-red-400",
  cancelled: "text-faint",
};

const kinds: Array<{ id: ScheduleKind; label: string; field: string; hint: string; button: string }> = [
  { id: "story", label: "Build a story", field: "Stories", hint: "One or more story keys, separated by commas or spaces. Several are built one after another, in this order.", button: "Schedule stories" },
  { id: "investigate", label: "Investigate a bug", field: "Bugs", hint: "One or more bug keys. The agent finds the root cause and writes a report. It changes no code.", button: "Schedule investigation" },
  { id: "resolve", label: "Fix a bug", field: "Bugs", hint: "One or more bug keys. The agent finds the cause, fixes it and opens a pull request.", button: "Schedule fix" },
  { id: "review", label: "Review a pull request", field: "Pull requests", hint: "One link, or repository#123, per line. Each is reviewed at that time. Nothing is posted on the pull request.", button: "Schedule reviews" },
];
const kindLabel: Record<ScheduleKind, string> = { story: "Story", investigate: "Investigate", resolve: "Fix bug", review: "PR review" };

/** Quick times for the picker, in the viewer's own zone. */
function presets(now = new Date()) {
  const at = (days: number, hour: number) => {
    const date = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0, 0);
    return date;
  };
  const inOneHour = new Date(Math.ceil((now.getTime() + 3_600_000) / 900_000) * 900_000);
  const list = [{ label: "In 1 hour", date: inOneHour }];
  if (now.getHours() < 18) list.push({ label: "This evening, 18:00", date: at(0, 18) });
  list.push({ label: "Tonight, 22:00", date: at(0, 22) }, { label: "Tomorrow, 09:00", date: at(1, 9) });
  return list.filter((item) => item.date.getTime() > now.getTime() + 60_000);
}

export function Schedules({ catalog, token, initialKeys = "", onChanged, onOpenGuide }: { catalog: Catalog; token: string; initialKeys?: string; onChanged?: () => void; onOpenGuide: () => void }) {
  const [kind, setKind] = useState<ScheduleKind>("story");
  const [keysText, setKeysText] = useState(initialKeys);
  const [when, setWhen] = useState(() => localInputValue(presets()[0]?.date ?? new Date(Date.now() + 3_600_000)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [items, setItems] = useState<ScheduledRun[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [sequences, setSequences] = useState<Sequence[]>([]);
  const [only, setOnly] = useState(readHowFar);
  const [base, setBase] = useState("");
  const [stack, setStack] = useState(true);
  const [now, setNow] = useState(false);
  const pattern = keyRegExp(catalog);

  const refresh = useCallback(() => {
    loadSequences(token).then((payload) => setSequences(payload.sequences), () => undefined);
    loadSchedules(token)
      .then((payload) => {
        setItems(payload.schedules);
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
  }, [token]);

  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  async function submit() {
    const date = new Date(when);
    // A review takes links, one per line; a story or a bug takes issue keys.
    const refs = keysText.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);
    const keyed = kind === "review" ? { keys: refs, problem: refs.length ? "" : "Paste a pull request link first." } : readKeys(keysText, pattern);
    if (keyed.problem) return setError(keyed.problem);
    if (!now && Number.isNaN(date.getTime())) return setError("Pick a date and time.");
    const at = (now ? new Date() : date).toISOString();
    setBusy(true);
    setError("");
    try {
      if (kind === "review") for (const ref of refs) await createSchedule(token, { kind, ref, at });
      else if (kind === "story" && keyed.keys.length > 1) await createSequence(token, { stories: keyed.keys.join(","), only, base, stack, ...(now ? {} : { at }) });
      else await createSchedule(token, { kind, stories: keyed.keys.join(","), at, ...(kind === "story" ? { only, base } : {}) });
      setKeysText("");
      refresh();
      onChanged?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not schedule it.");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    try {
      await cancelSchedule(token, id);
      refresh();
      onChanged?.();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not cancel it.");
    }
  }

  const several = kind === "story" && readKeys(keysText, pattern).keys.length > 1;
  const upcoming = items.filter((item) => item.status === "scheduled");
  const history = items.filter((item) => item.status !== "scheduled");

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-8 sm:py-12">
      <div className="text-center">
        <span className="mx-auto flex size-11 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><ClockIcon size={22} /></span>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight">Schedule work</h1>
        <p className="mt-1 text-sm text-muted">The agent does it at the time you pick, with the same settings as when you start it now. Leave this machine on and it works while you sleep.</p>
        <ScreenHelp onOpen={onOpenGuide} className="mt-2" />
      </div>

      <form className="card space-y-4 p-4 sm:p-5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
        <div role="radiogroup" aria-label="What to schedule" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {kinds.map((item) => (
            <button key={item.id} type="button" role="radio" aria-checked={kind === item.id} onClick={() => { setKind(item.id); setError(""); }} className={cx("rounded-lg border px-2 py-2 text-sm transition", kind === item.id ? "border-brand-500 bg-brand-50 font-medium text-ink ring-1 ring-brand-500" : "border-line text-muted hover:border-line-strong hover:text-ink")}>{item.label}</button>
          ))}
        </div>
        <div>
          <label className="field-label" htmlFor="schedule-keys">{kinds.find((item) => item.id === kind)!.field}</label>
          <textarea id="schedule-keys" className="input resize-none" rows={2} value={keysText} onChange={(event) => setKeysText(event.target.value)} placeholder={kind === "review" ? "https://bitbucket.org/…/pull-requests/123" : keyExamples(catalog)} spellCheck={false} />
          <p className="field-hint">{kinds.find((item) => item.id === kind)!.hint}</p>
        </div>
        {kind === "story" ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="block"><span className="field-label">How far to take each</span><HowFar catalog={catalog} value={only} onChange={setOnly} /></label>
              <label className="block"><span className="field-label">Base branch</span><input className="input font-mono" value={base} onChange={(event) => setBase(event.target.value.trim())} placeholder="The application's own" autoComplete="off" spellCheck={false} /></label>
            </div>
            <p className="field-hint">{catalog.modes.find((mode) => mode.id === only)?.summary}</p>
            {several ? (
              <label className="flex items-start gap-2.5 text-sm">
                <input type="checkbox" className="mt-0.5" checked={stack} onChange={(event) => setStack(event.target.checked)} />
                <span>Build each story on the one before<span className="block text-xs text-muted">It starts from that story's branch, so the pull requests do not conflict. Merge them in this order. Untick to start each from the base.</span></span>
              </label>
            ) : null}
          </>
        ) : null}
        <div>
          <label className="field-label" htmlFor="schedule-when">Start at</label>
          <input id="schedule-when" type="datetime-local" className="input" value={when} disabled={now} onChange={(event) => setWhen(event.target.value)} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" aria-pressed={now} className={cx("chip", now ? "chip-on" : "hover:bg-subtle")} onClick={() => setNow(!now)}>Now</button>
            {presets().map((item) => (
              <button key={item.label} type="button" className="chip hover:bg-subtle" onClick={() => { setNow(false); setWhen(localInputValue(item.date)); }}>{item.label}</button>
            ))}
          </div>
        </div>
        {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}
        <button type="submit" className="btn btn-primary w-full sm:w-auto" disabled={busy}>
          {busy ? <Spinner size={14} /> : <ClockIcon size={14} />}{now ? "Start now" : kinds.find((item) => item.id === kind)!.button}
        </button>
      </form>

      <SequenceList catalog={catalog} token={token} items={sequences} onChanged={refresh} />

      <section>
        <p className="section-title mb-2">Upcoming</p>
        {!loaded ? (
          <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading…</p>
        ) : upcoming.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line-strong px-4 py-6 text-center text-sm text-muted">Nothing is scheduled.</p>
        ) : (
          <ul className="card divide-y divide-line">
            {upcoming.map((item) => (
              <li key={item.id} className="flex items-center gap-3 px-4 py-3">
                <ClockIcon size={16} className="shrink-0 text-sky-500" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-sm font-semibold">{item.keys.join(", ")}</span>
                  <span className="block text-xs text-muted">{kindLabel[item.kind ?? "story"]} · {whenText(item.runAt)}{item.deploy ? ` · deploys to ${item.deploy}` : ""}</span>
                </span>
                <button type="button" className="btn btn-ghost px-2" onClick={() => void cancel(item.id)} aria-label={`Cancel ${item.keys.join(", ")}`}><XIcon size={14} /></button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {history.length ? (
        <section>
          <p className="section-title mb-2">Earlier</p>
          <ul className="card divide-y divide-line">
            {history.slice(0, 12).map((item) => (
              <li key={item.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono font-medium">{item.keys.join(", ")}</span>
                  <span className="block text-xs text-muted">{kindLabel[item.kind ?? "story"]} · {whenText(item.runAt)}{item.error ? ` · ${item.error}` : ""}</span>
                </span>
                <span className={cx("shrink-0 text-xs font-medium", statusTone[item.status])}>{statusText[item.status]}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
