import { useEffect, useRef, useState } from "react";

import { AdhocRecord, AdhocStatus, Catalog, approveAdhoc, discardAdhoc, loadAdhoc, loadAdhocBranches, loadAdhocList, startAdhoc } from "../../api";
import { cx } from "../../shared/lib";
import { ConfirmDialog } from "../../shared/ui/ConfirmDialog";
import { BranchIcon, CheckIcon, Spinner } from "../../shared/ui/Icons";

const statusText: Record<AdhocStatus, string> = { running: "Making the change", ready: "Waiting for you", pushed: "Pushed", nothing: "No change made", failed: "Failed", discarded: "Discarded" };
const statusStyle: Record<AdhocStatus, string> = {
  running: "bg-sky-50 text-sky-800 ring-sky-200 dark:bg-sky-950/40 dark:text-sky-300 dark:ring-sky-900",
  ready: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900",
  pushed: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900",
  nothing: "bg-subtle text-muted ring-line",
  failed: "bg-rose-50 text-rose-800 ring-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:ring-rose-900",
  discarded: "bg-subtle text-muted ring-line",
};

function Status({ status }: { status: AdhocStatus }) {
  return <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset", statusStyle[status])}>{statusText[status]}</span>;
}

/** A diff, line by line, with additions and removals coloured. */
function Diff({ text }: { text: string }) {
  return (
    <pre className="max-h-[60vh] overflow-auto rounded-xl border border-line bg-surface p-3 font-mono text-[12px] leading-5">
      {text.split("\n").map((line, index) => (
        <div key={index} className={cx("whitespace-pre-wrap break-all", line.startsWith("+") && !line.startsWith("+++") && "bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200", line.startsWith("-") && !line.startsWith("---") && "bg-rose-50 text-rose-900 dark:bg-rose-950/40 dark:text-rose-200", (line.startsWith("@@") || line.startsWith("diff ")) && "text-sky-700 dark:text-sky-300")}>{line || " "}</div>
      ))}
    </pre>
  );
}

/**
 * Ad hoc change: pick a repository and a branch, say what to change ("add the Order Summary tab back in Sandbox"), and the agent makes it on that
 * branch in its own copy. Nothing reaches the branch until the person has read the diff and approves. See features/adhoc on the server.
 */
export function Adhoc({ token, catalog }: { token: string; catalog: Catalog }) {
  const apps = catalog.applications;
  const [appId, setAppId] = useState(apps[0]?.id ?? "");
  const app = apps.find((item) => item.id === appId);
  const [repository, setRepository] = useState("");
  const [branches, setBranches] = useState<string[] | null>(null);
  const [allowed, setAllowed] = useState<string[]>([]);
  const [branch, setBranch] = useState("");
  const [text, setText] = useState("");
  const [items, setItems] = useState<AdhocRecord[]>([]);
  const [current, setCurrent] = useState<AdhocRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const reload = () => loadAdhocList(token).then((loaded) => setItems(loaded.items), () => undefined);
  useEffect(() => {
    void reload();
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  useEffect(() => {
    setRepository(app?.repositories[0] ?? "");
  }, [appId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!appId || !repository) return;
    let stop = false;
    setBranches(null);
    setBranch("");
    loadAdhocBranches(token, appId, repository).then(
      (result) => {
        if (stop) return;
        const ok = result.branches.filter((item) => item.pushAllowed).map((item) => item.name);
        setAllowed(result.pushBranches);
        setBranches(ok);
        setBranch(ok[0] ?? "");
      },
      (reason) => !stop && (setBranches([]), setError(reason instanceof Error ? reason.message : "The branches could not be listed."))
    );
    return () => {
      stop = true;
    };
  }, [token, appId, repository]);

  // A request that is still being made is read again until it settles.
  const follow = (id: string) => {
    window.clearTimeout(timer.current);
    loadAdhoc(token, id).then(
      (record) => {
        setCurrent(record);
        void reload();
        if (record.status === "running" || record.deployment?.state === "running") timer.current = window.setTimeout(() => follow(id), 3000);
      },
      (reason) => setError(reason instanceof Error ? reason.message : "That request could not be read.")
    );
  };

  async function start() {
    setBusy(true);
    setError("");
    try {
      const record = await startAdhoc(token, { application: appId, repository, branch, request: text });
      setCurrent(record);
      setText("");
      follow(record.id);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "The request could not be started.");
    } finally {
      setBusy(false);
    }
  }

  async function act(kind: "approve" | "discard") {
    if (!current) return;
    setBusy(true);
    setError("");
    try {
      setCurrent(await (kind === "approve" ? approveAdhoc(token, current.id) : discardAdhoc(token, current.id)));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
      follow(current.id);
    } finally {
      setBusy(false);
      setConfirming(false);
      void reload();
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-lg font-semibold">Ad hoc change</h1>
        <p className="mt-1 text-sm text-muted">Pick a repository and a branch, say what to change, and the agent makes it on that branch in its own copy. You read the change, and only your approval pushes it.</p>
      </div>

      <section className="card space-y-3 p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="block text-xs font-medium text-muted">Application
            <select className="input mt-1 w-full" value={appId} onChange={(event) => setAppId(event.target.value)}>{apps.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
          </label>
          <label className="block text-xs font-medium text-muted">Repository
            <select className="input mt-1 w-full" value={repository} onChange={(event) => setRepository(event.target.value)}>{(app?.repositories ?? []).map((name) => <option key={name} value={name}>{name}</option>)}</select>
          </label>
          <label className="block text-xs font-medium text-muted"><span className="inline-flex items-center gap-1"><BranchIcon size={12} /> Branch</span>
            <select className="input mt-1 w-full" value={branch} onChange={(event) => setBranch(event.target.value)} disabled={!branches?.length}>
              {branches === null ? <option>Loading…</option> : branches.length ? branches.map((name) => <option key={name} value={name}>{name}</option>) : <option>No branch to push to</option>}
            </select>
          </label>
        </div>
        {branches && !branches.length ? (
          <p className="text-xs text-muted">{allowed.length ? `None of ${allowed.join(", ")} exists in ${repository}.` : <>No branch is set up for direct changes. Add the branches under <span className="font-mono">adhoc.push_branches</span> in the application's <span className="font-mono">delivery.yaml</span>.</>}</p>
        ) : branches ? (
          <p className="text-xs text-faint">Only branches listed under <span className="font-mono">adhoc.push_branches</span> can be chosen.</p>
        ) : null}
        <label className="block text-xs font-medium text-muted">What to change
          <textarea className="input mt-1 min-h-28 w-full" value={text} maxLength={4000} onChange={(event) => setText(event.target.value)} placeholder="Add the Order Summary tab back in Sandbox" />
        </label>
        {error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{error}</p> : null}
        <button type="button" className="btn btn-primary" disabled={busy || !branch || !text.trim()} onClick={() => void start()}>{busy ? <Spinner size={14} /> : null} Make the change</button>
      </section>

      {current ? (
        <section className="card space-y-3 p-4" aria-live="polite">
          <div className="flex flex-wrap items-center gap-2">
            <Status status={current.status} />
            <span className="font-mono text-xs text-muted">{current.repository} · {current.branch}</span>
          </div>
          <p className="whitespace-pre-wrap text-sm">{current.request}</p>
          {current.status === "running" ? <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> {current.log.at(-1) ?? "Starting"}</p> : null}
          {current.error ? <p role="alert" className="text-sm text-rose-700 dark:text-rose-300">{current.error}</p> : null}
          {current.summary ? <p className="whitespace-pre-wrap rounded-xl bg-subtle p-3 text-sm">{current.summary}</p> : null}
          {current.diffStat ? <pre className="overflow-auto font-mono text-xs text-muted">{current.diffStat}</pre> : null}
          {current.diff ? <Diff text={current.diff} /> : null}
          {current.diffCut ? <p className="text-xs text-faint">The diff is cut here because it is very long. The whole change is still what gets pushed.</p> : null}
          {current.status === "pushed" ? <p className="flex items-center gap-2 text-sm text-emerald-700 dark:text-emerald-300"><CheckIcon size={14} /> Pushed to {current.branch} as <span className="font-mono">{current.commit?.slice(0, 10)}</span>.</p> : null}
          {current.issueKey ? <p className="text-xs text-faint">Asked for in Jira: <span className="font-mono">{current.issueKey}</span>. A comment starting with approve there does the same as the button.</p> : null}
          {current.deployment ? (
            <div className="rounded-xl bg-subtle p-3 text-sm">
              <p className="flex items-center gap-2 font-medium">{current.deployment.state === "running" ? <Spinner size={13} /> : null}{current.deployment.state === "running" ? `Deploying to ${current.deployment.environment}` : current.deployment.state === "done" ? `Deployed to ${current.deployment.environment}` : `Deploy to ${current.deployment.environment} failed`}</p>
              {current.deployment.lines.map((line) => <p key={line} className="mt-1 break-all font-mono text-xs text-muted">{line}</p>)}
              {current.deployment.error ? <p role="alert" className="mt-1 text-xs text-rose-700 dark:text-rose-300">{current.deployment.error}</p> : null}
            </div>
          ) : null}
          {error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">{error}</p> : null}
          {current.status === "ready" ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => setConfirming(true)}>Approve and push to {current.branch}</button>
              <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act("discard")}>Discard</button>
            </div>
          ) : null}
          {current.status === "nothing" || current.status === "failed" ? <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void act("discard")}>Clear it</button> : null}
        </section>
      ) : null}

      {confirming && current ? (
        <ConfirmDialog title={`Push to ${current.branch}?`} confirmLabel="Push to the branch" busy={busy} onConfirm={() => void act("approve")} onCancel={() => setConfirming(false)}>
          <p>This commits the change you read and pushes it straight onto <span className="font-mono text-ink">{current.branch}</span> of <span className="font-mono text-ink">{current.repository}</span>. It is not a pull request, and a push cannot be taken back from here.</p>
          {current.diffStat ? <pre className="max-h-32 overflow-auto rounded-lg bg-subtle p-2 font-mono text-[11px] text-muted">{current.diffStat}</pre> : null}
          <p>If the branch gets new commits first, nothing is pushed.</p>
        </ConfirmDialog>
      ) : null}

      {items.length ? (
        <section>
          <p className="section-title mb-2">Recent</p>
          <ul className="card divide-y divide-line overflow-hidden">
            {items.map((item) => (
              <li key={item.id}>
                <button type="button" className="flex w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-subtle" onClick={() => follow(item.id)}>
                  <Status status={item.status} />
                  <span className="min-w-0 flex-1 truncate text-sm">{item.request}</span>
                  <span className="shrink-0 font-mono text-[11px] text-faint">{item.repository} · {item.branch}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
