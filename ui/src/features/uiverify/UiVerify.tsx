import { useEffect, useState } from "react";

import { UiVerifyInfo, UiVerifyRecord, approveUiVerify, discardUiVerify, loadUiVerify, loadUiVerifyDiff, loadUiVerifyPicture, loadUiVerifies, sendUiVerifyOtp, startUiVerify } from "../../api";
import { cx, relativeTime } from "../../shared/lib";
import { Compare, Feed, LiveView, ProgressBar, Steps, useElapsed } from "./Live";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { Spinner } from "../../shared/ui/Icons";

const statusText: Record<UiVerifyRecord["status"], string> = { running: "Working", ready: "Ready to deliver", report: "Report", left: "Left uncommitted", committed: "Committed", pushed: "Pushed", nothing: "Nothing to fix", failed: "Failed", discarded: "Discarded" };
const field = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm";

function Picture({ token, id, path, label }: { token: string; id: string; path?: string; label: string }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    if (!path) return setSrc(null);
    let url: string | null = null;
    let stop = false;
    loadUiVerifyPicture(token, id, path).then((value) => (stop ? value && URL.revokeObjectURL(value) : ((url = value), setSrc(value))), () => !stop && setSrc(null));
    return () => {
      stop = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [token, id, path]);
  if (src === undefined) return <div className="flex h-24 items-center justify-center text-xs text-faint"><Spinner size={14} /></div>;
  return src ? <img src={src} alt={label} className="w-full rounded-lg border border-line" /> : <div className="flex h-24 items-center justify-center rounded-lg border border-dashed border-line text-xs text-faint">No picture</div>;
}

const countErrors = (list?: Array<{ severity: string }>) => list?.filter((item) => item.severity === "error").length ?? 0;

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: "good" | "bad" }) {
  return (
    <div className="min-w-[5.5rem]">
      <p className="text-[11px] uppercase tracking-wide text-faint">{label}</p>
      <p className={cx("text-2xl font-semibold tabular-nums transition-colors", tone === "good" && "text-emerald-600 dark:text-emerald-400", tone === "bad" && "text-rose-600 dark:text-rose-400")}>{value}</p>
    </div>
  );
}

function RunView({ token, record, onChanged }: { token: string; record: UiVerifyRecord; onChanged: (record: UiVerifyRecord) => void }) {
  const facts = record.facts;
  const [diff, setDiff] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const running = record.status === "running";
  const elapsed = useElapsed(record.createdAt, running);
  const before = countErrors(facts?.before);
  const after = countErrors(facts?.after);
  async function act(kind: "approve" | "discard") {
    setError("");
    try {
      onChanged(await (kind === "approve" ? approveUiVerify(token, record.id) : discardUiVerify(token, record.id)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    }
    setConfirming(false);
  }
  const files = facts?.files.length ?? 0;
  return (
    <div className="space-y-4" aria-live="polite">
      <section className="card space-y-4 p-4">
        <div className="flex flex-wrap items-start gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={cx("rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ring-inset", running ? "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900" : record.status === "failed" ? "bg-rose-50 text-rose-800 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900" : record.status === "ready" ? "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900" : "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900")}>{statusText[record.status]}</span>
              <p className="truncate text-base font-semibold">{record.page}</p>
              <span className="text-xs text-muted">on {record.environment}</span>
            </div>
            <p className="mt-1 truncate text-xs text-muted">{record.targets.join(", ")} · {record.workspace === "checkout" ? `your checkout, on ${record.branch}` : `branch ${record.branch} from ${record.base}`}</p>
          </div>
          <div className="flex gap-6">
            <Stat label="Errors now" value={facts ? after : "–"} tone={facts ? (after === 0 ? "good" : "bad") : undefined} />
            <Stat label="At the start" value={facts ? before : "–"} />
            <Stat label="Files changed" value={files} />
            <Stat label={running ? "Running for" : "Took"} value={running ? elapsed : record.status === "failed" || record.updatedAt ? `${Math.max(1, Math.round((new Date(record.updatedAt).getTime() - new Date(record.createdAt).getTime()) / 1000))}s` : "–"} />
          </div>
        </div>
        <div className="space-y-1.5">
          <ProgressBar record={record} />
          <div className="flex items-center justify-between text-xs text-muted">
            <span className="flex items-center gap-1.5">{running ? <><span className="size-1.5 animate-pulse rounded-full bg-brand-600" />{record.stage ?? "Working"}</> : record.error ? <span className="text-rose-600 dark:text-rose-400">{record.error}</span> : null}</span>
            <span className="tabular-nums">{record.progress}%</span>
          </div>
        </div>
        {record.awaitingOtp ? (
          <form className="flex flex-wrap items-end gap-3 rounded-xl border-2 border-brand-500 bg-brand-50 p-4 dark:bg-brand-950/30" autoComplete="off" onSubmit={async (event) => { event.preventDefault(); setError(""); try { onChanged(await sendUiVerifyOtp(token, record.id, code)); setCode(""); } catch (reason) { setError(reason instanceof Error ? reason.message : "That did not work."); } }}>
            <div className="flex-1">
              <p className="text-sm font-semibold">The sign-in is asking for a one-time code</p>
              <p className="text-xs text-muted">Type the 6 digits from your authenticator app. The run is waiting for it.</p>
            </div>
            <input className={cx(field, "!w-40 text-center text-lg tracking-[0.4em]")} inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code} onChange={(event) => setCode(event.target.value)} autoFocus aria-label="One-time code" />
            <button type="submit" className="btn btn-primary" disabled={code.trim().length < 4}>Send the code</button>
          </form>
        ) : null}
        {facts?.fatal ? <p className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900 dark:bg-rose-950/40 dark:text-rose-200">{facts.fatal}</p> : null}
        {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p> : null}
        {record.pullRequests?.map((pr) => <p key={pr.repository} className="text-sm"><a className="font-medium underline" href={pr.url} target="_blank" rel="noreferrer">{pr.manual ? "Open the pull request" : "Pull request"} for {pr.repository}</a></p>)}
        {record.status === "ready" || record.status === "left" || record.status === "report" || record.status === "nothing" || record.status === "failed" ? (
          <div className="flex flex-wrap gap-2">
            {record.status === "ready" ? <button type="button" className="btn btn-primary" onClick={() => setConfirming(true)}>{{ ask: "Push and open the pull request", "pull-request": "Push and open the pull request", push: "Commit and push", commit: "Commit", leave: "Deliver" }[record.delivery]}</button> : null}
            {files ? <button type="button" className="btn btn-secondary" onClick={async () => setDiff((await loadUiVerifyDiff(token, record.id)).diff || "(no changes)")}>See the change</button> : null}
            {record.status !== "report" && record.status !== "nothing" ? <button type="button" className="btn btn-ghost" onClick={() => void act("discard")}>{record.workspace === "checkout" ? "Put the files back" : "Discard"}</button> : null}
          </div>
        ) : null}
      </section>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,19rem)_minmax(0,1fr)]">
        <section className="card p-3"><h3 className="px-2 pb-2 pt-1 text-sm font-semibold">Steps</h3><Steps steps={record.steps} /></section>
        <section className="card p-4"><h3 className="mb-2 text-sm font-semibold">The page</h3><LiveView token={token} record={record} /></section>
      </div>

      <Feed token={token} record={record} />
      {!running ? <Compare token={token} record={record} /> : null}

      {facts ? (
        <section className="card space-y-3 p-4">
          {facts.rounds.length ? <div><h3 className="mb-1 text-sm font-semibold">Rounds</h3><ul className="space-y-1 text-xs text-muted">{facts.rounds.map((round) => <li key={round.number}><strong className="text-ink">Round {round.number}:</strong> {round.fixed} fixed, {round.introduced} new, {round.errors} errors left, {round.files} files changed{round.said ? `. ${round.said}` : ""}</li>)}</ul></div> : null}
          {facts.after.length ? (
            <details open={!running}>
              <summary className="cursor-pointer text-sm font-semibold">Still wrong ({facts.after.length})</summary>
              <ul className="mt-2 space-y-1 text-xs">{facts.after.slice(0, 40).map((item, index) => <li key={index} className="break-words"><span className={cx("font-semibold", item.severity === "error" ? "text-rose-700 dark:text-rose-300" : "text-amber-700 dark:text-amber-300")}>{item.rule}</span> <span className="text-muted">{item.viewport}/{item.theme}</span> <span className="font-mono">{item.selector}</span> {item.message}</li>)}</ul>
            </details>
          ) : null}
          {facts.files.length ? <details><summary className="cursor-pointer text-sm font-semibold">Files changed ({facts.files.length})</summary><ul className="mt-2 text-xs font-mono">{facts.files.map((file) => <li key={file.repository + file.path}>{file.repository}: {file.path}</li>)}</ul></details> : null}
          {facts.checks.length ? <p className="text-xs text-muted">{facts.checks.map((check) => `${check.label}: ${check.before} → ${check.after}`).join(" · ")}</p> : null}
        </section>
      ) : null}
      {diff ? <pre className="card max-h-[60vh] overflow-auto p-3 font-mono text-[12px] leading-5 whitespace-pre-wrap">{diff}</pre> : null}
      {confirming ? <ConfirmDialog title="Deliver the change?" confirmLabel="Deliver" onConfirm={() => void act("approve")} onCancel={() => setConfirming(false)}>{record.delivery === "commit" ? `This commits the change on ${record.branch}. Nothing is pushed.` : record.delivery === "push" ? `This commits the change and pushes ${record.branch}.` : `This pushes ${record.branch} and opens a pull request into ${record.base}. Nothing is merged.`}</ConfirmDialog> : null}
    </div>
  );
}

/** Live UI tests that fix what they find: a page, an environment and an account in; a pull request out. See backend/src/features/ui-verify. */
export function UiVerify({ token }: { token: string }) {
  const [info, setInfo] = useState<UiVerifyInfo | null>(null);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [formOpen, setFormOpen] = useState(true);
  const [form, setForm] = useState({ application: "", environment: "", targets: [] as string[], base: "", page: "", story: "", issueKey: "", email: "", password: "", totpSecret: "", workspace: "worktree" as "worktree" | "checkout", delivery: "pull-request" as "ask" | "pull-request" | "push" | "commit" | "leave", reportOnly: false });
  const app = info?.applications.find((item) => item.id === form.application);

  useEffect(() => {
    loadUiVerifies(token).then((value) => {
      setInfo(value);
      const first = value.applications[0];
      if (first) setForm((current) => ({ ...current, application: current.application || first.id, environment: current.environment || first.environments[0]?.id || "", base: current.base || first.baseBranches.find((branch) => !branch.includes("*")) || "" }));
    }, (reason) => setError(reason instanceof Error ? reason.message : "Could not load."));
  }, [token]);
  const running = info?.items.some((item) => item.status === "running");
  useEffect(() => {
    if (!running && !selected) return;
    const timer = window.setInterval(() => loadUiVerifies(token).then(setInfo, () => {}), 1500);
    return () => window.clearInterval(timer);
  }, [token, running, selected]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const started = await startUiVerify(token, { ...form });
      setForm((current) => ({ ...current, password: "", totpSecret: "" }));
      setSelected(started.id);
      setFormOpen(false);
      setInfo(await loadUiVerifies(token));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }

  const record = info?.items.find((item) => item.id === selected);
  if (!info) return error ? <p role="alert" className="text-sm text-rose-700">{error}</p> : <Spinner size={16} />;
  if (info.applications.length === 0) return <p className="text-sm text-muted">No application has a ui_verify section in its policy.yaml yet.</p>;
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-xl font-semibold">Test and fix a live page</h1>
        <p className="text-sm text-muted">Give a page, where to test, and an account. The agent signs in, looks at the page at {app?.viewports.map((item) => item.width).join(", ")} px and in {app?.themes.join(" and ")}, fixes what is wrong, looks again (up to {app?.fixRounds} rounds), and opens a pull request. The password is used for this run only: it is never saved, logged, or shown to the agent.</p>
      </header>
      {!formOpen ? <div><button type="button" className="btn btn-secondary" onClick={() => setFormOpen(true)}>New run</button></div> : null}
      <form className="card grid gap-3 p-4 sm:grid-cols-2" style={formOpen ? undefined : { display: "none" }} onSubmit={submit} autoComplete="off">
        <label className="text-xs font-medium">Application<select className={field} value={form.application} onChange={(event) => setForm({ ...form, application: event.target.value })}>{info.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label className="text-xs font-medium">Environment<select className={field} value={form.environment} onChange={(event) => setForm({ ...form, environment: event.target.value })}>{app?.environments.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>{app?.environments.find((item) => item.id === form.environment)?.served === false ? <span className="mt-1 block font-normal text-muted">This is what is already deployed, so it is only looked at and reported; nothing is changed.</span> : null}</label>
        <fieldset className="text-xs font-medium sm:col-span-2"><legend>What to test and fix</legend><div className="mt-1 flex flex-wrap gap-3">{app?.targets.map((target) => <label key={target.id} className="flex items-center gap-1.5 font-normal"><input type="checkbox" checked={form.targets.includes(target.id)} onChange={(event) => setForm({ ...form, targets: event.target.checked ? [...form.targets, target.id] : form.targets.filter((item) => item !== target.id) })} />{target.name}{target.served ? "" : " (deployed only)"}</label>)}</div></fieldset>
        <label className="text-xs font-medium sm:col-span-2">Page (a path on the environment)<input className={field} placeholder="/orders/123#details" value={form.page} onChange={(event) => setForm({ ...form, page: event.target.value })} required /></label>
        <label className="text-xs font-medium sm:col-span-2">The story or section (paste it, or give the task key below and it is read)<textarea className={field} rows={4} value={form.story} onChange={(event) => setForm({ ...form, story: event.target.value })} /></label>
        <label className="text-xs font-medium">task key (the commit starts with it)<input className={field} placeholder="PROJ-123" value={form.issueKey} onChange={(event) => setForm({ ...form, issueKey: event.target.value })} /></label>
        <label className="text-xs font-medium">{form.workspace === "checkout" ? "Pull request into (only if one is opened)" : "Start from, and pull request into"}<input className={field} list="verify-bases" value={form.base} onChange={(event) => setForm({ ...form, base: event.target.value })} /><datalist id="verify-bases">{app?.baseBranches.filter((branch) => !branch.includes("*")).map((branch) => <option key={branch} value={branch} />)}</datalist></label>
        <label className="text-xs font-medium">Sign in as (email)<input className={field} type="email" autoComplete="off" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} required /></label>
        <label className="text-xs font-medium">Password<input className={field} type="password" autoComplete="new-password" value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} required /></label>
        <label className="text-xs font-medium sm:col-span-2">Authenticator secret (only if the account asks for a one-time code and you want the run to make the codes; leave empty to type the code when asked)<input className={field} type="password" autoComplete="new-password" value={form.totpSecret} onChange={(event) => setForm({ ...form, totpSecret: event.target.value })} /></label>
        <fieldset className="text-xs font-medium sm:col-span-2"><legend>Where to change the code</legend>
          <div className="mt-1 space-y-1 font-normal">
            <label className="flex items-center gap-2"><input type="radio" name="workspace" checked={form.workspace === "worktree"} onChange={() => setForm({ ...form, workspace: "worktree" })} />A separate copy of the code, on a new branch (your checkout is not touched)</label>
            <label className="flex items-center gap-2"><input type="radio" name="workspace" checked={form.workspace === "checkout"} onChange={() => setForm({ ...form, workspace: "checkout" })} />My own checkout, on the branch it is on{app?.checkouts.length ? ` (${app.checkouts.map((entry) => `${entry.repository}: ${entry.branch || "no branch"}${entry.dirty ? `, ${entry.dirty} uncommitted` : ""}`).join("; ")})` : ""}. It must have no uncommitted changes. A server you already run on the usual port is used as it is.</label>
          </div>
        </fieldset>
        <label className="text-xs font-medium sm:col-span-2">When the page is clean<select className={field} value={form.delivery} onChange={(event) => setForm({ ...form, delivery: event.target.value as typeof form.delivery })}>
          <option value="pull-request">Push and open the pull request on its own</option>
          <option value="ask">Wait for my approval, then push and open the pull request</option>
          <option value="push">Commit and push the branch (no pull request)</option>
          <option value="commit">Commit only (nothing is pushed)</option>
          <option value="leave">Leave the change uncommitted</option>
        </select></label>
        <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={form.reportOnly} onChange={(event) => setForm({ ...form, reportOnly: event.target.checked })} />Only look and report; change nothing</label>
        {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300 sm:col-span-2">{error}</p> : null}
        <div className="sm:col-span-2"><button type="submit" className="btn btn-primary" disabled={busy || form.targets.length === 0}>{busy ? "Starting…" : "Test and fix"}</button></div>
      </form>
      {record ? <RunView token={token} record={record} onChanged={(next) => setInfo({ ...info, items: info.items.map((item) => (item.id === next.id ? next : item)) })} /> : null}
      <section aria-label="Earlier runs">
        <h2 className="mb-2 text-sm font-semibold">Runs</h2>
        <ul className="space-y-1">{info.items.map((item) => <li key={item.id}><button type="button" className={cx("w-full rounded-lg border px-3 py-2 text-start text-sm", item.id === selected ? "border-ink" : "border-line")} onClick={() => { setSelected(item.id); setFormOpen(false); loadUiVerify(token, item.id).then((value) => setInfo((current) => current && { ...current, items: current.items.map((entry) => (entry.id === value.id ? value : entry)) })); }}><span className="flex items-center justify-between gap-3"><span className="truncate">{statusText[item.status]} · {item.page} on {item.environment} · {relativeTime(item.createdAt)}</span>{item.status === "running" ? <span className="tabular-nums text-xs text-muted">{item.progress}%</span> : null}</span>{item.status === "running" ? <span className="mt-1.5 block h-1 overflow-hidden rounded-full bg-subtle"><span className="block h-full rounded-full bg-brand-600 transition-[width] duration-700" style={{ width: `${item.progress}%` }} /></span> : null}</button></li>)}</ul>
      </section>
    </div>
  );
}
