import { useEffect, useRef, useState } from "react";

import { AuditFacts, Gate, UiAuditInfo, UiAuditRecord, approveUiAudit, discardUiAudit, loadUiAudit, loadUiAuditBases, loadUiAuditDiff, loadUiAuditPicture, loadUiAuditReport, loadUiAudits, startUiAudit } from "../../api";
import { cx, relativeTime } from "../../shared/lib";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { BranchIcon, CheckIcon, LockIcon, PaletteIcon, ShieldIcon, Spinner } from "../../shared/ui/Icons";

const statusText: Record<UiAuditRecord["status"], string> = { running: "Working", ready: "Ready to approve", report: "Report", pushed: "Pushed", nothing: "Nothing to change", failed: "Failed", discarded: "Discarded" };
const statusStyle: Record<UiAuditRecord["status"], string> = {
  running: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
  ready: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900",
  report: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
  pushed: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
  nothing: "bg-subtle text-muted ring-line",
  failed: "bg-rose-50 text-rose-800 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900",
  discarded: "bg-subtle text-muted ring-line",
};

const ruleLabel: Record<string, string> = {
  "raw-color": "Raw color where a token exists",
  "off-scale-spacing": "Spacing off the 8px scale",
  "font-family": "Font not from the design system",
  "font-weight": "Font weight not in the type scale",
  "font-size": "Font size not in the type scale",
  radius: "Corner radius not in the scale",
  "disabled-opacity": "Disabled state dimmed with opacity",
  "outline-removed": "Focus outline removed",
  "disabled-pointer-events": "Disabled state blocked with pointer-events",
  important: "!important",
};

function Status({ status }: { status: UiAuditRecord["status"] }) {
  return <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", statusStyle[status])}>{statusText[status]}</span>;
}

const total = (counts: Record<string, number>) => Object.values(counts).reduce((sum, count) => sum + count, 0);

/** The verdict in a line, as the server words it: within every guardrail, or what to read first. */
function verdictOf(facts: AuditFacts) {
  const failed = facts.gates.filter((gate) => gate.enabled && !gate.passed);
  const worse = facts.after.filter((check) => facts.baseline.find((item) => item.id === check.id)?.ok && !check.ok);
  if (facts.mode === "report") return { ok: true, line: "Report only: nothing was changed." };
  if (facts.files.length === 0) return { ok: true, line: facts.reverted.length ? `Nothing was kept: ${facts.reverted.length} ${facts.reverted.length === 1 ? "file" : "files"} broke a guardrail and ${facts.reverted.length === 1 ? "was" : "were"} put back.` : "Nothing to change in this scope." };
  if (failed.length || worse.length) return { ok: false, line: `${failed.length ? `${failed.length} guardrail${failed.length === 1 ? "" : "s"} failed` : ""}${failed.length && worse.length ? " and " : ""}${worse.length ? `${worse.length} check${worse.length === 1 ? "" : "s"} got worse` : ""}. Read the report before approving.` };
  return { ok: true, line: `Within every guardrail: ${facts.files.length} ${facts.files.length === 1 ? "file" : "files"} changed, ${total(facts.findingsBefore) - total(facts.findingsAfter)} findings fixed.` };
}

function GateCard({ gate }: { gate: Gate }) {
  const [open, setOpen] = useState(false);
  return (
    <li className={cx("rounded-xl border p-3", !gate.enabled ? "border-line bg-subtle" : gate.passed ? "border-emerald-200 bg-emerald-50/50 dark:border-emerald-900 dark:bg-emerald-950/20" : "border-rose-300 bg-rose-50/50 dark:border-rose-900 dark:bg-rose-950/20")}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx("flex size-5 items-center justify-center rounded-full text-white", !gate.enabled ? "bg-slate-400" : gate.passed ? "bg-emerald-500" : "bg-rose-500")} aria-hidden>{gate.passed || !gate.enabled ? <CheckIcon size={11} strokeWidth={3} /> : "!"}</span>
        <p className="text-sm font-semibold">{gate.title}</p>
        <span className="text-[11px] text-muted">{!gate.enabled ? "turned off for this audit" : gate.passed ? `${gate.checked} checked, no problem` : `${gate.violations.length} found, put back`}</span>
        {gate.violations.length ? <button type="button" className="ms-auto text-[11px] font-medium text-faint hover:text-ink" onClick={() => setOpen(!open)}>{open ? "Hide" : "Show"} what</button> : null}
      </div>
      <p className="mt-1 text-xs text-muted">{gate.proves}</p>
      {open ? <ul className="mt-2 space-y-1 text-xs">{gate.violations.slice(0, 20).map((item, index) => <li key={index} className="break-words"><span className="font-mono">{item.file}</span>: {item.reason}</li>)}</ul> : null}
    </li>
  );
}

function Picture({ token, id, which, screen }: { token: string; id: string; which: "before" | "after"; screen: string }) {
  const [src, setSrc] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let url: string | null = null;
    let stop = false;
    loadUiAuditPicture(token, id, which, screen).then((value) => {
      if (stop) return value && URL.revokeObjectURL(value);
      url = value;
      setSrc(value);
    }, () => !stop && setSrc(null));
    return () => {
      stop = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [token, id, which, screen]);
  if (src === undefined) return <div className="flex h-32 items-center justify-center text-xs text-faint"><Spinner size={14} /></div>;
  if (!src) return <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-line text-xs text-faint">No picture {which}</div>;
  return <img src={src} alt={`${screen} ${which}`} className="w-full rounded-lg border border-line" />;
}

function Diff({ text }: { text: string }) {
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-xl border border-line bg-surface p-3 font-mono text-[12px] leading-5">
      {text.split("\n").map((line, index) => (
        <div key={index} className={cx("whitespace-pre-wrap break-all", line.startsWith("+") && !line.startsWith("+++") && "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200", line.startsWith("-") && !line.startsWith("---") && "bg-rose-50 text-rose-900 dark:bg-rose-950/40 dark:text-rose-200", (line.startsWith("@@") || line.startsWith("diff ")) && "text-sky-700 dark:text-sky-300")}>{line || " "}</div>
      ))}
    </pre>
  );
}

function AuditView({ token, record, onChanged }: { token: string; record: UiAuditRecord; onChanged: (record: UiAuditRecord) => void }) {
  const facts = record.facts;
  const [diff, setDiff] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [overlay, setOverlay] = useState("");
  const verdict = facts ? verdictOf(facts) : null;

  async function act(kind: "approve" | "discard") {
    setBusy(true);
    setError("");
    try {
      onChanged(await (kind === "approve" ? approveUiAudit(token, record.id) : discardUiAudit(token, record.id)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  async function readDiff() {
    try {
      setDiff((await loadUiAuditDiff(token, record.id)).diff || "(no changes)");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The diff could not be read.");
    }
  }

  async function copyReport() {
    try {
      await navigator.clipboard.writeText((await loadUiAuditReport(token, record.id)).markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("The report could not be copied.");
    }
  }

  const rules = facts ? [...new Set([...Object.keys(facts.findingsBefore), ...Object.keys(facts.findingsAfter)])] : [];
  const biggest = Math.max(1, ...rules.map((rule) => facts?.findingsBefore[rule] ?? 0));
  return (
    <section className="card space-y-4 p-4" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <Status status={record.status} />
        <span className="inline-flex items-center gap-1 font-mono text-xs text-muted"><BranchIcon size={12} /> {record.branch}</span>
        <span className="text-xs text-faint">from {record.base}</span>
        {record.issueKey ? <span className="rounded-full bg-subtle px-2 py-0.5 font-mono text-[11px] ring-1 ring-line">{record.issueKey}</span> : null}
      </div>
      <p className="text-sm">{record.scope.join(", ")}</p>
      {record.status === "running" ? <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> {record.stage ?? record.log.at(-1) ?? "Starting"}</p> : null}
      {record.error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">{record.error}</p> : null}

      {verdict ? (
        <div className={cx("flex items-start gap-3 rounded-xl p-3 ring-1 ring-inset", verdict.ok ? "bg-emerald-50 text-emerald-900 ring-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-200 dark:ring-emerald-900" : "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/30 dark:text-amber-200 dark:ring-amber-900")}>
          <ShieldIcon size={20} />
          <div><p className="text-sm font-semibold">{verdict.line}</p>{facts && facts.mode === "fix" ? <p className="mt-0.5 text-xs opacity-80">Checked on the diff, not on what the agent said it did: a file that breaks a guardrail is put back automatically.</p> : null}</div>
        </div>
      ) : null}

      {facts && facts.mode === "fix" ? (
        <div>
          <p className="section-title mb-2">Guardrails</p>
          <ul className="grid gap-2 md:grid-cols-2">{facts.gates.map((gate) => <GateCard key={gate.id} gate={gate} />)}</ul>
        </div>
      ) : null}

      {facts && rules.length ? (
        <div>
          <p className="section-title mb-2">Findings against {facts.designName}</p>
          <table className="w-full text-sm">
            <thead><tr className="text-left text-[11px] uppercase tracking-wide text-faint"><th className="pb-1 font-semibold">Rule</th><th className="pb-1 font-semibold">Before</th><th className="pb-1 font-semibold">After</th><th /></tr></thead>
            <tbody>
              {rules.map((rule) => (
                <tr key={rule} className="border-t border-line">
                  <td className="py-1.5 pe-3">{ruleLabel[rule] ?? rule}</td>
                  <td className="py-1.5 pe-3 tabular-nums">{facts.findingsBefore[rule] ?? 0}</td>
                  <td className="py-1.5 pe-3 tabular-nums font-semibold">{facts.findingsAfter[rule] ?? 0}</td>
                  <td className="w-40 py-1.5"><div className="h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.round(((facts.findingsAfter[rule] ?? 0) / biggest) * 100)}%` }} /></div></td>
                </tr>
              ))}
              <tr className="border-t border-line font-semibold"><td className="py-1.5">Total</td><td className="tabular-nums">{total(facts.findingsBefore)}</td><td className="tabular-nums">{total(facts.findingsAfter)}</td><td className="text-xs font-normal text-muted">{facts.scripted} fixed by script</td></tr>
            </tbody>
          </table>
          <p className="mt-1 text-xs text-faint">{facts.filesScanned} stylesheets read. A script fixes colors that are exactly a token's color; the agent fixes the rest.</p>
        </div>
      ) : null}

      {facts && facts.reverted.length ? (
        <div>
          <p className="section-title mb-2">Put back automatically</p>
          <ul className="space-y-1 text-xs">{facts.reverted.map((item) => <li key={item.path} className="rounded-lg bg-amber-50 p-2 text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"><span className="font-mono">{item.path}</span>: {item.reasons[0]}</li>)}</ul>
        </div>
      ) : null}

      {facts && facts.files.length ? (
        <div>
          <div className="mb-2 flex items-center gap-3"><p className="section-title">What changed</p><button type="button" className="text-[11px] font-medium text-faint hover:text-ink" onClick={() => void (diff === null ? readDiff() : setDiff(null))}>{diff === null ? "Read the diff" : "Hide the diff"}</button></div>
          <ul className="card divide-y divide-line overflow-hidden text-xs">{facts.files.map((file) => <li key={file.path} className="flex items-center gap-3 px-3 py-1.5"><span className="w-4 font-mono text-faint">{file.status}</span><span className="min-w-0 flex-1 truncate font-mono">{file.path}</span><span className="text-emerald-700 dark:text-emerald-300">+{file.added}</span><span className="text-rose-700 dark:text-rose-300">-{file.removed}</span></li>)}</ul>
          {diff !== null ? <div className="mt-2"><Diff text={diff} /></div> : null}
        </div>
      ) : null}

      {facts && (facts.baseline.length || facts.after.length) ? (
        <div>
          <p className="section-title mb-2">Checks against the starting point</p>
          <ul className="grid gap-2 sm:grid-cols-2">
            {[...new Set([...facts.baseline, ...facts.after].map((check) => check.id))].map((checkId) => {
              const before = facts.baseline.find((check) => check.id === checkId);
              const after = facts.after.find((check) => check.id === checkId);
              const word = (check?: { ok: boolean }) => (!check ? "not run" : check.ok ? "passed" : "failed");
              const worse = before?.ok && after && !after.ok;
              return <li key={checkId} className={cx("rounded-xl border p-3 text-sm", worse ? "border-rose-300 bg-rose-50/50 dark:border-rose-900 dark:bg-rose-950/20" : "border-line bg-surface")}><p className="font-medium">{(after ?? before)!.label}</p><p className="text-xs text-muted">Before: {word(before)} · After: {word(after)}{worse ? " · got worse" : ""}</p></li>;
            })}
          </ul>
        </div>
      ) : null}

      {facts && facts.pictures.length ? (
        <div>
          <p className="section-title mb-2">Before and after</p>
          <div className="space-y-4">
            {facts.pictures.map((picture) => (
              <div key={picture.id}>
                <p className="mb-1 flex items-center gap-3 text-sm font-medium">{picture.name}<button type="button" className="text-[11px] font-normal text-faint hover:text-ink" onClick={() => setOverlay(overlay === picture.id ? "" : picture.id)}>{overlay === picture.id ? "Side by side" : "Show differences"}</button></p>
                {overlay === picture.id ? (
                  <div className="relative"><Picture token={token} id={record.id} which="before" screen={picture.id} /><div className="absolute inset-0 mix-blend-difference"><Picture token={token} id={record.id} which="after" screen={picture.id} /></div></div>
                ) : (
                  <div className="grid gap-3 md:grid-cols-2"><div><p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-faint">Before</p><Picture token={token} id={record.id} which="before" screen={picture.id} /></div><div><p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-faint">After</p><Picture token={token} id={record.id} which="after" screen={picture.id} /></div></div>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {facts && facts.open.length ? (
        <details>
          <summary className="section-title cursor-pointer">Left open for a decision ({facts.open.length})</summary>
          <p className="mt-1 text-xs text-muted">These depart from the design system but were not changed, because changing them would alter how something looks or needs a design choice.</p>
          <ul className="mt-2 max-h-72 space-y-1 overflow-auto text-xs">{facts.open.slice(0, 40).map((finding, index) => <li key={index} className="break-words"><span className="font-mono text-faint">{finding.file}:{finding.line}</span> {finding.message}{finding.suggestion ? <span className="text-muted"> Suggested: {finding.suggestion}.</span> : null}</li>)}</ul>
        </details>
      ) : null}

      {record.pullRequest ? <p className="text-sm">Pushed <span className="font-mono">{record.commit?.slice(0, 10)}</span>. <a className="font-medium text-brand-600 underline" href={record.pullRequest.url} target="_blank" rel="noreferrer">{record.pullRequest.manual ? "Open the pull request" : "Pull request"}</a> into {record.base}.</p> : null}
      {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        {record.status === "ready" ? <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setConfirming(true)}>Approve and push the branch</button> : null}
        {record.status === "ready" || record.status === "report" || record.status === "nothing" || record.status === "failed" ? <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act("discard")}>{record.status === "ready" ? "Discard" : "Clear it"}</button> : null}
        {facts ? <button type="button" className="btn btn-ghost" onClick={() => void copyReport()}>{copied ? "Copied" : "Copy the report"}</button> : null}
      </div>
      {confirming ? (
        <ConfirmDialog title={`Push ${record.branch}?`} confirmLabel="Push and open the pull request" busy={busy} onConfirm={() => void act("approve")} onCancel={() => setConfirming(false)}>
          <p>This commits the files listed above and pushes the new branch <span className="font-mono text-ink">{record.branch}</span>. It does not touch <span className="font-mono text-ink">{record.base}</span>. Then one pull request is opened into it for review.</p>
          {verdict && !verdict.ok ? <p className="font-medium text-amber-800 dark:text-amber-300">{verdict.line}</p> : <p>Every guardrail passed: no library change, no functional change, no breaking change.</p>}
        </ConfirmDialog>
      ) : null}
    </section>
  );
}

/**
 * UI design audit: pick a part of the interface, and the agent finds what departs from the design system and fixes it on a branch of its own.
 * Three guardrails (no library changes, no functional changes, no breaking changes) are checked on the diff, not trusted, and a file that breaks one is
 * put back. Nothing is pushed until a person approves, and then only the audit's own new branch, with one pull request into the branch it started from.
 */
export function UiAudit({ token }: { token: string }) {
  const [info, setInfo] = useState<UiAuditInfo | null>(null);
  const [appId, setAppId] = useState("");
  const [bases, setBases] = useState<string[] | null>(null);
  const [base, setBase] = useState("");
  const [presets, setPresets] = useState<Set<string>>(new Set());
  const [paths, setPaths] = useState("");
  const [mode, setMode] = useState<"fix" | "report">("fix");
  const [markup, setMarkup] = useState(false);
  const [relax, setRelax] = useState<Set<string>>(new Set());
  const [issueKey, setIssueKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [current, setCurrent] = useState<UiAuditRecord | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const app = info?.applications.find((item) => item.id === appId);

  const reload = () => loadUiAudits(token).then((loaded) => { setInfo(loaded); setAppId((value) => value || loaded.applications[0]?.id || ""); }, () => undefined);
  useEffect(() => { void reload(); return () => window.clearTimeout(timer.current); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [token]);

  useEffect(() => {
    if (!appId) return;
    let stop = false;
    setBases(null);
    loadUiAuditBases(token, appId).then(
      (result) => !stop && (setBases(result.branches), setBase((value) => (result.branches.includes(value) ? value : result.branches[0] ?? ""))),
      (reason) => !stop && (setBases([]), setError(reason instanceof Error ? reason.message : "The branches could not be listed."))
    );
    return () => { stop = true; };
  }, [token, appId]);

  const follow = (id: string) => {
    window.clearTimeout(timer.current);
    loadUiAudit(token, id).then(
      (record) => {
        setCurrent(record);
        void reload();
        if (record.status === "running") timer.current = window.setTimeout(() => follow(id), 3000);
      },
      (reason) => setError(reason instanceof Error ? reason.message : "That audit could not be read.")
    );
  };

  const scope = [...(app?.scopes ?? []).filter((item) => presets.has(item.name)).flatMap((item) => item.paths), ...paths.split(/[,\n]/).map((item) => item.trim()).filter(Boolean)];

  async function start() {
    setBusy(true);
    setError("");
    try {
      const record = await startUiAudit(token, { application: appId, base, scope, mode, markup, relax: [...relax], ...(issueKey.trim() ? { issueKey: issueKey.trim() } : {}) });
      setCurrent(record);
      follow(record.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The audit could not be started.");
    } finally {
      setBusy(false);
    }
  }

  const guard = (key: string, title: string, text: string) => {
    const off = relax.has(key);
    return (
      <li className="flex items-start gap-3 rounded-xl border border-line bg-surface p-3">
        <input type="checkbox" className="mt-1 size-4" checked={!off} disabled={!app?.allowRelax} onChange={() => setRelax((value) => { const next = new Set(value); if (next.has(key)) next.delete(key); else next.add(key); return next; })} aria-label={title} />
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-semibold">{title}{!app?.allowRelax ? <span className="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-normal text-muted"><LockIcon size={11} /> always on</span> : off ? <span className="text-[11px] font-normal text-amber-700 dark:text-amber-300">turned off for this audit</span> : null}</p>
          <p className="text-xs text-muted">{text}</p>
        </div>
      </li>
    );
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_16rem]">
      <div className="min-w-0 space-y-5">
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-xl bg-fuchsia-50 text-fuchsia-700 ring-1 ring-fuchsia-200 dark:bg-fuchsia-950/40 dark:text-fuchsia-300 dark:ring-fuchsia-900"><PaletteIcon size={22} /></span>
          <div>
            <h1 className="text-lg font-semibold">UI design audit</h1>
            <p className="mt-1 text-sm text-muted">Pick a part of the interface. The agent finds what departs from the design system{app?.designSystem ? ` (${app.designSystem})` : ""} and fixes it on a branch of its own, then shows the proof. The branch you start from is never touched, and nothing is pushed until you approve it. In Jira: a task with the label <span className="font-mono">ui-audit</span>.</p>
          </div>
        </div>

        {!info ? <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading…</p> : info.applications.length === 0 ? <p className="rounded-xl border border-dashed border-line p-4 text-sm text-muted">No application has a ui_audit section in its policy.yaml, so there is nothing to audit.</p> : (
          <section className="card space-y-4 p-4">
            <div className="grid gap-3 sm:grid-cols-2">
              {info.applications.length > 1 ? <label className="block text-xs font-medium text-muted">Application<select className="input mt-1 w-full" value={appId} onChange={(event) => setAppId(event.target.value)}>{info.applications.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label> : null}
              <label className="block text-xs font-medium text-muted"><span className="inline-flex items-center gap-1"><BranchIcon size={12} /> Start from</span>
                <select className="input mt-1 w-full" value={base} onChange={(event) => setBase(event.target.value)} disabled={!bases?.length}>{bases === null ? <option>Loading…</option> : bases.length ? bases.map((name) => <option key={name} value={name}>{name}</option>) : <option>No branch to start from</option>}</select>
              </label>
            </div>
            {bases && !bases.length ? <p className="text-xs text-muted">None of {app?.baseBranches.join(", ")} exists in {app?.repository}.</p> : null}

            <div>
              <p className="mb-1 text-xs font-medium text-muted">What to audit</p>
              {app?.scopes.length ? <div className="mb-2 flex flex-wrap gap-2">{app.scopes.map((item) => <label key={item.name} className={cx("inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs", presets.has(item.name) ? "border-brand-500 bg-brand-50 text-ink" : "border-line text-muted hover:border-line-strong")}><input type="checkbox" className="size-3" checked={presets.has(item.name)} onChange={() => setPresets((value) => { const next = new Set(value); if (next.has(item.name)) next.delete(item.name); else next.add(item.name); return next; })} />{item.name}</label>)}</div> : null}
              <textarea className="input min-h-16 w-full font-mono text-xs" value={paths} onChange={(event) => setPaths(event.target.value)} placeholder={`or paths, separated by commas, for example ${app?.uiRoot ?? "ui"}/src/components/customer/Dashboard`} aria-label="Paths to audit" />
              {scope.length ? <p className="mt-1 text-xs text-faint">{scope.length} {scope.length === 1 ? "path" : "paths"}: {scope.join(", ")}</p> : null}
            </div>

            <div>
              <p className="mb-2 text-xs font-medium text-muted">Guardrails, checked on the diff</p>
              <ul className="grid gap-2 md:grid-cols-3">
                {guard("library", "No library changes", "package.json, lockfiles and configuration stay as they are, and no file starts or stops importing a package.")}
                {guard("functional", "No functional changes", "Same code, tags, text and attributes; nothing shown, hidden, positioned or clickable differently. Only how it looks.")}
                {guard("breaking", "No breaking changes", "No class, id, Sass variable, mixin or export is removed, and no file is deleted or renamed.")}
              </ul>
              <label className="mt-2 flex items-start gap-2 text-xs text-muted"><input type="checkbox" className="mt-0.5 size-3.5" checked={markup} onChange={(event) => setMarkup(event.target.checked)} /><span><span className="font-medium text-ink">Also allow component files</span> to change, for classes, styles and labels only. Off: stylesheets only, which is the safest.</span></label>
            </div>

            <div className="flex flex-wrap items-end gap-4">
              <fieldset>
                <legend className="mb-1 text-xs font-medium text-muted">What to do</legend>
                <div className="flex gap-2">{([["fix", "Fix and report"], ["report", "Report only"]] as const).map(([id, label]) => <label key={id} className={cx("cursor-pointer rounded-lg border px-3 py-1.5 text-sm", mode === id ? "border-brand-500 bg-brand-50 font-medium text-ink" : "border-line text-muted")}><input type="radio" className="sr-only" name="mode" checked={mode === id} onChange={() => setMode(id)} />{label}</label>)}</div>
              </fieldset>
              <label className="block text-xs font-medium text-muted">Jira key{mode === "fix" ? " (required)" : ""}: every commit starts with it<input className="input mt-1 w-40 font-mono" value={issueKey} onChange={(event) => setIssueKey(event.target.value.toUpperCase())} placeholder="PROJ-123" /></label>
              <button type="button" className="btn btn-primary ms-auto" disabled={busy || !base || scope.length === 0} onClick={() => void start()}>{busy ? <Spinner size={14} /> : <PaletteIcon size={14} />} {mode === "fix" ? "Audit and fix" : "Audit"}</button>
            </div>
            {app?.hasChecks.length ? <p className="text-xs text-faint">Run before and after to catch a worse result: {app.hasChecks.join(", ")}. At most {app.maxFiles} files may change.</p> : null}
            {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p> : null}
          </section>
        )}

        {current ? <AuditView token={token} record={current} onChanged={(record) => { setCurrent(record); void reload(); }} /> : null}
      </div>

      <aside>
        <p className="section-title mb-2">Recent audits</p>
        {info?.items.length ? (
          <ul className="card divide-y divide-line overflow-hidden">
            {info.items.map((item) => (
              <li key={item.id}><button type="button" className="block w-full px-3 py-2 text-left hover:bg-subtle" onClick={() => follow(item.id)}><span className="flex items-center gap-2"><Status status={item.status} /><span className="text-[11px] text-faint">{relativeTime(item.createdAt)}</span></span><span className="mt-1 block truncate text-xs">{item.scope.join(", ")}</span></button></li>
            ))}
          </ul>
        ) : <p className="text-xs text-faint">Nothing audited yet.</p>}
      </aside>
    </div>
  );
}
