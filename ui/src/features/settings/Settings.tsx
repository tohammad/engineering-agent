import { useCallback, useEffect, useMemo, useState } from "react";

import { AlertEvent, MyAlerts, MySettings, SetupItem, loadMySettings, loadSetupStatus, saveMySettings, testMyAlerts } from "../../api";
import { cx } from "../../shared/lib";
import { usePreferences } from "../../shared/preferences";
import { AlertIcon, CheckIcon, GearIcon, Spinner } from "../../shared/ui/Icons";
import { Credentials } from "./Credentials";
import { Workspaces } from "./Workspaces";

const eventLabels: Record<AlertEvent, string> = { needs_approval: "A run needs my approval", failed: "A run failed", completed: "A run finished", review_done: "A pull request review is done", quota: "A quota is nearly used up" };
const events = Object.keys(eventLabels) as AlertEvent[];

const stateTone: Record<SetupItem["state"], string> = { ready: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900", missing: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900", off: "bg-subtle text-muted ring-line" };
const stateWord: Record<SetupItem["state"], string> = { ready: "Ready", missing: "Needs setup", off: "Off" };

function timeZones(current: string): string[] {
  const list = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf?.("timeZone") ?? ["UTC"];
  return list.includes(current) ? list : [current, ...list];
}

/** What a signed-in person chooses for themselves (their alerts), and, read-only, what is set up on this installation. */
export function Settings({ token, onPreferences, isAdmin = true }: { token: string; onPreferences: () => void; isAdmin?: boolean }) {
  const { tag } = usePreferences();
  const browserZone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC", []);
  const [mine, setMine] = useState<MySettings | null>(null);
  const [setup, setSetup] = useState<SetupItem[]>([]);
  const [draft, setDraft] = useState<MyAlerts | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "test" | "remove">("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");

  const load = useCallback(() => {
    loadMySettings(token).then((loaded) => { setMine(loaded); setDraft(loaded.alerts); }, (reason) => setError(reason instanceof Error ? reason.message : "Settings could not be loaded."));
    loadSetupStatus(token).then((loaded) => setSetup(loaded.items), () => undefined);
  }, [token]);
  useEffect(load, [load]);

  if (!mine || !draft) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> {error || "Loading…"}</p>;

  const dirty = JSON.stringify(draft) !== JSON.stringify(mine.alerts) || link.trim() !== "";
  const toggle = (list: AlertEvent[], event: AlertEvent) => (list.includes(event) ? list.filter((item) => item !== event) : [...list, event]);

  async function save(extra: { teamsWebhookUrl?: string | null } = {}) {
    if (!draft) return;
    setBusy(extra.teamsWebhookUrl === null ? "remove" : "save");
    setError("");
    setNote("");
    try {
      const url = extra.teamsWebhookUrl !== undefined ? extra.teamsWebhookUrl : link.trim() ? link.trim() : undefined;
      const { alerts } = await saveMySettings(token, { events: draft.events, scope: draft.scope, quotaLevel: draft.quotaLevel, quietHours: draft.quietHours, ...(url !== undefined ? { teamsWebhookUrl: url } : {}) });
      setMine((current) => (current ? { ...current, alerts } : current));
      setDraft(alerts);
      setLink("");
      setNote(url === null ? "The link was removed." : "Saved.");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not save.");
    } finally {
      setBusy("");
    }
  }

  async function test() {
    setBusy("test");
    setError("");
    setNote("");
    try {
      const result = await testMyAlerts(token);
      if (result.ok) setNote(result.message);
      else setError(result.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The test did not work.");
    } finally {
      setBusy("");
    }
  }

  const quiet = draft.quietHours;
  return (
    <div className="space-y-6">
      <div>
        <h2 className="flex items-center gap-2 text-lg font-semibold text-ink"><GearIcon size={18} />Settings</h2>
        <p className="text-sm text-muted">Your own alerts, and what is set up here. Language and appearance are on this device only: <button type="button" className="font-medium text-brand-700 underline dark:text-brand-300" onClick={onPreferences}>change them</button>.</p>
      </div>

      {mine.user.shared ? (
        <p role="note" className="flex items-start gap-2 rounded-xl bg-amber-50 px-3.5 py-3 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900"><AlertIcon size={16} className="mt-0.5 shrink-0" />You are not signed in as a person, so these settings are shared by everyone who uses this console. Sign in with Microsoft to have your own.</p>
      ) : null}

      <section className="card space-y-5 p-4 sm:p-5" aria-labelledby="alerts-title">
        <div>
          <h3 id="alerts-title" className="text-sm font-semibold text-ink">My alerts</h3>
          <p className="text-xs text-muted">Sent to your own Teams chat. Signed in as {mine.user.name || mine.user.id}.</p>
        </div>

        <div>
          <label className="field-label" htmlFor="alert-link">Your Teams link</label>
          {draft.webhook.saved ? (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm"><span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><CheckIcon size={14} />Saved</span><span className="text-muted">for {draft.webhook.host ?? "Teams"}. It is kept encrypted and never shown again.</span><button type="button" className="btn btn-ghost px-2 py-1 text-xs" disabled={busy !== ""} onClick={() => void save({ teamsWebhookUrl: null })}>Remove</button></p>
          ) : null}
          <input id="alert-link" type="password" autoComplete="off" spellCheck={false} className="input font-mono text-[13px]" value={link} onChange={(event) => setLink(event.target.value)} placeholder={draft.webhook.saved ? "Paste a new link to replace it" : "https://prod-…logic.azure.com/workflows/…"} disabled={!mine.canSaveLink} />
          <p className="field-hint">{mine.canSaveLink ? "In Teams: Apps > Workflows > create one from “Send webhook alerts to a chat”, choose yourself, and copy the link it shows. Treat it like a password." : "This server has no key to keep a link safely, so it will not store one. Ask whoever runs the agent to set SETTINGS_ENCRYPTION_KEY."}</p>
          {draft.webhook.saved ? <button type="button" className="btn btn-secondary mt-2" disabled={busy !== ""} onClick={() => void test()}>{busy === "test" ? <Spinner size={14} /> : null}Send me a test</button> : null}
        </div>

        <fieldset>
          <legend className="field-label">Tell me when</legend>
          <div className="mt-1.5 space-y-1.5">
            {events.map((event) => (
              <label key={event} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.events.includes(event)} onChange={() => setDraft({ ...draft, events: toggle(draft.events, event) })} />{eventLabels[event]}</label>
            ))}
          </div>
        </fieldset>

        <fieldset>
          <legend className="field-label">About</legend>
          <div className="mt-1.5 space-y-1.5 text-sm">
            <label className="flex items-start gap-2"><input type="radio" name="scope" className="mt-1" checked={draft.scope === "mine"} onChange={() => setDraft({ ...draft, scope: "mine" })} /><span>Only what I started or asked for<span className="block text-xs text-muted">Runs you started and reviews you asked for. A story picked up from Jira has no owner, so it is not included.</span></span></label>
            <label className="flex items-start gap-2"><input type="radio" name="scope" className="mt-1" checked={draft.scope === "all"} onChange={() => setDraft({ ...draft, scope: "all" })} /><span>Everything the agent does<span className="block text-xs text-muted">Including runs picked up from Jira and runs other people start.</span></span></label>
          </div>
        </fieldset>

        {draft.events.includes("quota") ? (
          <label className="block text-sm"><span className="field-label">Warn me about quota from</span>
            <select className="input" value={draft.quotaLevel} onChange={(event) => setDraft({ ...draft, quotaLevel: event.target.value as MyAlerts["quotaLevel"] })}>
              <option value="warn">Getting high (about 80%)</option><option value="critical">Almost used up (about 95%)</option><option value="exhausted">Used up</option>
            </select>
          </label>
        ) : null}

        <div>
          <label className="flex items-center gap-2 text-sm font-medium text-ink"><input type="checkbox" checked={Boolean(quiet)} onChange={(event) => setDraft({ ...draft, quietHours: event.target.checked ? { from: "22:00", to: "07:00", timeZone: browserZone, urgent: [] } : null })} />Quiet hours</label>
          <p className="field-hint">Nothing is sent one by one in these hours. You get one summary when they end. The agent keeps working.</p>
          {quiet ? (
            <div className="mt-3 space-y-3">
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <label className="flex items-center gap-2">From<input type="time" className="input mt-0 w-auto" value={quiet.from} onChange={(event) => setDraft({ ...draft, quietHours: { ...quiet, from: event.target.value } })} /></label>
                <label className="flex items-center gap-2">to<input type="time" className="input mt-0 w-auto" value={quiet.to} onChange={(event) => setDraft({ ...draft, quietHours: { ...quiet, to: event.target.value } })} /></label>
                <label className="flex items-center gap-2">in<select className="input mt-0 w-auto max-w-[14rem]" value={quiet.timeZone} onChange={(event) => setDraft({ ...draft, quietHours: { ...quiet, timeZone: event.target.value } })}>{timeZones(quiet.timeZone).map((zone) => <option key={zone} value={zone}>{zone}</option>)}</select></label>
              </div>
              <fieldset>
                <legend className="text-xs text-muted">Still tell me at once about</legend>
                <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  {events.map((event) => <label key={event} className="flex items-center gap-1.5"><input type="checkbox" checked={quiet.urgent.includes(event)} onChange={() => setDraft({ ...draft, quietHours: { ...quiet, urgent: toggle(quiet.urgent, event) } })} />{eventLabels[event]}</label>)}
                </div>
              </fieldset>
            </div>
          ) : null}
        </div>

        {error ? <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 ring-1 ring-red-200 ring-inset dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900">{error}</p> : null}
        {note ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{note}</p> : null}
        <div className="flex items-center gap-3">
          <button type="button" className={cx("btn btn-primary", !dirty && "opacity-60")} disabled={busy !== "" || !dirty} onClick={() => void save()}>{busy === "save" ? <Spinner size={14} /> : null}Save changes</button>
          <span className="text-xs text-faint" lang={tag}>Kept in {mine.store === "file" ? "a file on the server" : `the ${mine.store} database`}, against your sign-in.</span>
        </div>
      </section>

      <Credentials token={token} />

      {isAdmin ? <Workspaces token={token} /> : null}

      <section className="card space-y-3 p-4 sm:p-5" aria-labelledby="setup-title">
        <div>
          <h3 id="setup-title" className="text-sm font-semibold text-ink">This installation</h3>
          <p className="text-xs text-muted">Keys, tokens and addresses are not editable here, on purpose: a page anyone signed in can open should not be able to read or replace the credentials the agent acts with. Whoever runs the agent sets them in agent.yaml and backend/.env.</p>
        </div>
        <ul className="divide-y divide-line">
          {setup.map((item) => (
            <li key={item.id} className="flex items-start gap-3 py-2.5 text-sm">
              <span className={cx("mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] ring-1 ring-inset", stateTone[item.state])}>{stateWord[item.state]}</span>
              <span className="min-w-0"><span className="block font-medium text-ink">{item.name}</span><span className="block text-xs text-muted">{item.detail}</span></span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
