import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { loadServiceBranches, loadServiceLog, loadServices, runServiceAction, switchServiceBranch, type ServiceAction, type ServiceActionResult, type ServiceRow, type ServiceState } from "../../api";
import { cx } from "../../shared/lib";
import { BranchIcon, BugIcon, CopyIcon, PlayIcon, Spinner, StopIcon, TerminalIcon } from "../../shared/ui/Icons";

const look: Record<ServiceState, { dot: string; text: string; label: string }> = {
  running: { dot: "bg-emerald-500", text: "text-emerald-500", label: "Running" },
  starting: { dot: "bg-amber-400 animate-pulse", text: "text-amber-400", label: "Starting" },
  stopped: { dot: "bg-line-strong", text: "text-faint", label: "Stopped" },
  external: { dot: "bg-sky-400", text: "text-sky-400", label: "Running elsewhere" },
  failed: { dot: "bg-red-500", text: "text-red-400", label: "Failed" },
};

const groupTitle: Record<string, string> = { infra: "Docker containers", blockchain: "Blockchain (Hyperledger Fabric)", backend: "Backend services", integration: "Integration services", ui: "User interfaces" };
const copy = (text: string) => { try { void navigator.clipboard.writeText(text); } catch { /* the text is still on screen */ } };

/** The attach entry this application already writes to its own debug/launch.json. */
const attachConfig = (row: ServiceRow) => (row.attach ? JSON.stringify(row.attach, null, 2) : "");

function Log({ token, row }: { token: string; row: ServiceRow }) {
  const [text, setText] = useState("");
  const box = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let live = true;
    const read = () => loadServiceLog(token, row.id).then((value) => { if (live) setText(value.log); }, () => undefined);
    void read();
    const timer = window.setInterval(read, 2500);
    return () => { live = false; window.clearInterval(timer); };
  }, [token, row.id]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [text]);
  return <pre ref={box} className="mt-2 max-h-64 overflow-auto rounded-md border border-line bg-black/80 p-3 font-mono text-[11px] leading-relaxed text-emerald-100/90">{text || "Nothing logged yet."}</pre>;
}

/** The branch checked out in a service's repository, and a form to switch it. */
function Branch({ token, row, onSwitched }: { token: string; row: ServiceRow; onSwitched: (results: ServiceActionResult[] | string) => void }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [known, setKnown] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setName("");
    void loadServiceBranches(token, row.id).then((value) => setKnown(value.branches), () => setKnown([]));
  }, [open, token, row.id]);
  const submit = async () => {
    if (!name.trim() || name.trim() === row.branch) return;
    if (!window.confirm(`Check out ${name.trim()} in ${row.repo}? Every service started from ${row.repo} runs that code.`)) return;
    setBusy(true);
    try { onSwitched((await switchServiceBranch(token, row.id, name.trim())).results); setOpen(false); }
    catch (reason) { onSwitched(reason instanceof Error ? reason.message : "The branch could not be switched."); }
    finally { setBusy(false); }
  };
  return (
    <>
      <button type="button" aria-expanded={open} title={`Branch checked out in ${row.repo}. Click to switch.`} className="inline-flex max-w-xs items-center gap-1 rounded border border-line px-1.5 font-mono text-[11px] text-muted hover:text-ink" onClick={() => setOpen(!open)}>
        <BranchIcon size={11} /><span className="truncate">{row.branch === "HEAD" ? "detached" : row.branch}</span>
      </button>
      {open ? (
        <form className="flex basis-full items-center gap-1.5" onSubmit={(event) => { event.preventDefault(); void submit(); }}>
          <input aria-label={`Branch for ${row.repo}`} list={`branches-${row.id}`} className="input mt-0 w-72 py-1 font-mono text-xs" placeholder="Branch name" value={name} autoFocus onChange={(event) => setName(event.target.value)} />
          <datalist id={`branches-${row.id}`}>{known.map((item) => <option key={item} value={item} />)}</datalist>
          <button type="submit" className="btn btn-primary px-2.5 py-1 text-xs" disabled={busy || !name.trim()}>{busy ? <Spinner size={12} /> : null} Switch</button>
          <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setOpen(false)}>Cancel</button>
        </form>
      ) : null}
    </>
  );
}

function Row({ row, busy, token, debugFile, onAction, onSwitched }: { row: ServiceRow; busy: boolean; token: string; debugFile?: string; onAction: (action: ServiceAction, target: string, debug?: boolean, stage?: string) => void; onSwitched: (results: ServiceActionResult[] | string) => void }) {
  // Which environment a UI service is pointed at. It follows what is running, and can be changed before starting or restarting.
  const [chosen, setChosen] = useState(row.stage ?? "");
  useEffect(() => setChosen(row.stage ?? ""), [row.stage]);
  const stages = row.stages ?? [];
  const picked = stages.find((item) => item.id === chosen);
  /** Starts or restarts against the chosen environment, after asking when it is one that is shared or live. */
  const go = (action: ServiceAction, debug?: boolean) => {
    if (picked?.confirm && !window.confirm(`This points ${row.label} at ${picked.label}. It will act on that environment's real data, as you. Continue?`)) return;
    onAction(action, row.id, debug, stages.length ? chosen : undefined);
  };
  const [logs, setLogs] = useState(false);
  const [howTo, setHowTo] = useState(false);
  const s = look[row.state];
  const up = row.state === "running" || row.state === "starting";
  const canStop = up;
  // A debugger that is always listening has no mode to switch on, so there is no Debug button for it, only how to attach.
  const canDebug = Boolean(row.debugPort) && !row.debugAlways;
  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className={cx("h-2.5 w-2.5 shrink-0 rounded-full", s.dot)} title={s.label} />
        <div className="min-w-0 flex-1 basis-56">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-ink">{row.label}</span>
            <span className="rounded border border-line px-1.5 text-[10px] uppercase tracking-wide text-faint">{row.kind === "process" ? "process" : "docker"}</span>
            {row.debug ? <span className="inline-flex items-center gap-1 rounded bg-amber-400/15 px-1.5 text-[10px] font-medium text-amber-400"><BugIcon size={11} />debug :{row.debugPort}{row.debugAlways ? " · always on" : ""}</span> : null}
            {row.stage ? <span className="rounded bg-brand-600/15 px-1.5 text-[10px] font-medium text-brand-700 dark:text-brand-300">{stages.find((item) => item.id === row.stage)?.label ?? row.stage}</span> : null}
            {row.branch ? <Branch token={token} row={row} onSwitched={onSwitched} /> : null}
          </div>
          <div className="mt-0.5 text-xs text-muted"><span className={s.text}>{s.label}</span>{row.port ? <span> · port {row.port}</span> : null}{row.detail ? <span> · {row.detail}</span> : null}</div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {busy ? <Spinner size={14} /> : null}
          {stages.length ? (
            <label className="flex items-center gap-1.5 text-xs text-muted">
              <span className="sr-only">Environment</span>
              <select aria-label={`Environment for ${row.label}`} className="input mt-0 w-auto py-1 text-xs" value={chosen} disabled={busy || row.state === "external"} onChange={(event) => setChosen(event.target.value)}>
                <option value="">Default (local)</option>
                {stages.map((item) => <option key={item.id} value={item.id}>{item.label}{item.confirm ? " ⚠" : ""}</option>)}
              </select>
            </label>
          ) : null}
          {!up && row.state !== "external" ? (
            <>
              <button type="button" className="btn btn-primary px-2.5 py-1 text-xs" disabled={busy} onClick={() => go("start", false)}><PlayIcon size={12} /> Start</button>
              {canDebug ? <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={busy} title="Start with the debugger listening, then attach from VS Code" onClick={() => onAction("start", row.id, true)}><BugIcon size={12} /> Debug</button> : null}
            </>
          ) : null}
          {canStop ? (
            <>
              <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={busy} onClick={() => go("restart")}>{stages.length && chosen !== (row.stage ?? "") ? "Restart in " + (picked?.label ?? "default") : "Restart"}</button>
              {canDebug ? <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={busy} title={row.debug ? "Restart without the debugger" : "Restart with the debugger listening"} onClick={() => onAction("restart", row.id, !row.debug)}><BugIcon size={12} /> {row.debug ? "Debug off" : "Debug on"}</button> : null}
              <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={busy} onClick={() => onAction("stop", row.id)}><StopIcon size={12} /> Stop</button>
            </>
          ) : null}
          {row.kind === "process" && row.port ? <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={busy} title={`End the process listening on port ${row.port}`} onClick={() => { if (window.confirm(`End whatever is listening on port ${row.port}? This stops that process so ${row.label} can start.`)) onAction("free", row.id); }}>Free port</button> : null}
          {row.kind === "process" ? <button type="button" aria-pressed={logs} className={cx("btn btn-ghost px-2 py-1 text-xs", logs && "bg-subtle")} onClick={() => setLogs(!logs)}><TerminalIcon size={12} /> Log</button> : null}
          {row.debug ? <button type="button" aria-pressed={howTo} className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setHowTo(!howTo)}>Attach</button> : null}
        </div>
      </div>
      {howTo && row.debug && row.attach ? (
        <div className="mt-2 rounded-md border border-line bg-subtle p-3 text-xs text-muted">
          <p>In VS Code or Cursor, open Run and Debug and choose <b className="text-ink">{row.attach.name}</b> (port {row.debugPort}).{debugFile ? <> This application's attach entries are in <span className="font-mono">{debugFile}</span>. Add that file's configurations to this workspace's <span className="font-mono">.vscode/launch.json</span>.</> : null} <b className="text-ink">Attach all</b> attaches to every service in the file.</p>
          {row.debugAdapter === "go" ? <p className="mt-1.5">The Debug button starts Delve 1.7.3 or later in headless mode, and this entry attaches to it with the Debug Adapter Protocol.</p> : null}
          {row.debugAdapter === "python" ? <p className="mt-1.5">Python's debugger takes one connection at a time. While VS Code is attached, Flow traces cannot attach to this service, and the other way round. Disconnect in VS Code before recording a flow.</p> : null}
          <pre className="mt-2 overflow-auto rounded border border-line bg-surface p-2 font-mono text-[11px] text-ink">{attachConfig(row)}</pre>
          <button type="button" className="btn btn-ghost mt-1 px-2 py-1 text-xs" onClick={() => copy(attachConfig(row))}><CopyIcon size={12} /> Copy</button>
        </div>
      ) : null}
      {logs ? <Log token={token} row={row} /> : null}
    </li>
  );
}

/** Start, stop and restart the local services and docker containers, optionally with the debugger listening. */
export function Services({ token, applicationId, applicationName }: { token: string; applicationId: string; applicationName: string }) {
  const [rows, setRows] = useState<ServiceRow[] | null>(null);
  const [groups, setGroups] = useState<string[]>([]);
  const [debugFile, setDebugFile] = useState<string | undefined>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string>("");
  const [results, setResults] = useState<ServiceActionResult[]>([]);
  const [debugAll, setDebugAll] = useState(false);

  const refresh = useCallback(() => loadServices(token).then(
    (value) => { setRows(value.services); setGroups(value.groups); setDebugFile(value.debugFile); setError(""); },
    (reason) => setError(reason instanceof Error ? reason.message : "The services could not be read.")
  ), [token, applicationId]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => { if (!document.hidden) void refresh(); }, 4000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const act = useCallback(async (action: ServiceAction, target: string, debug?: boolean, stage?: string) => {
    setBusy(target);
    setResults([]);
    setError("");
    try {
      const done = await runServiceAction(token, action, target === "all" ? undefined : target, debug, stage);
      setResults(done.results);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "That did not work.");
    } finally {
      setBusy("");
      void refresh();
    }
  }, [token, refresh]);

  const switched = useCallback((done: ServiceActionResult[] | string) => {
    if (typeof done === "string") { setResults([]); setError(done); } else { setError(""); setResults(done); }
    void refresh();
  }, [refresh]);

  const byGroup = useMemo(() => groups.map((group) => ({ group, items: (rows ?? []).filter((row) => row.group === group) })), [groups, rows]);
  const running = (rows ?? []).filter((row) => row.state === "running").length;
  const starting = (rows ?? []).filter((row) => row.state === "starting").length;
  const dockerDown = (rows ?? []).some((row) => row.kind !== "process" && /Docker is not reachable/.test(row.detail ?? ""));
  const failed = results.filter((item) => item.action === "failed");

  if (!rows) return <p className="flex items-center gap-2 text-sm text-muted">{error ? <span role="alert" className="text-red-300">{error}</span> : <><Spinner size={14} />Reading the services…</>}</p>;

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-ink">Local services</h1>
          <p className="mt-1 text-sm text-muted">Start, stop and restart services{applicationName ? ` for ${applicationName}` : ""} and docker containers on this machine. Start what you need and what it depends on comes up first.</p>
          {debugFile ? <p className="mt-1 text-xs text-muted">Attach configurations for this application are in <span className="font-mono">{debugFile}</span>. Each application keeps its own file.</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-3 rounded-lg border border-line px-3 py-1.5 text-sm"><span><b className="text-emerald-500">{running}</b> <span className="text-muted">running</span></span>{starting ? <span><b className="text-amber-400">{starting}</b> <span className="text-muted">starting</span></span> : null}<span><b className="text-ink">{rows.length}</b> <span className="text-muted">total</span></span></div>
        </div>
      </header>

      {dockerDown ? <p role="alert" className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm text-amber-300">Docker is not reachable, so containers show as stopped and cannot be started. Start the docker service first (for example <span className="font-mono">sudo service docker start</span>).</p> : null}
      {error ? <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm text-red-300">{error}</p> : null}
      {results.length ? (
        <div role="status" className={cx("rounded-lg border p-3 text-sm", failed.length ? "border-red-500/40 bg-red-500/10" : "border-emerald-500/30 bg-emerald-500/10")}>
          <ul className="space-y-1">{results.map((item) => <li key={item.id} className="whitespace-pre-wrap"><span className={item.action === "failed" ? "text-red-300" : item.action === "skipped" ? "text-amber-300" : "text-emerald-400"}>{item.action === "failed" ? "✗" : item.action === "skipped" ? "–" : "✓"}</span> <b className="text-ink">{item.id}</b> <span className="text-muted">{item.message}</span></li>)}</ul>
        </div>
      ) : null}

      {byGroup.map(({ group, items }) => {
        const groupBusy = busy === group || busy === "all";
        const debuggable = items.some((item) => item.debugPort);
        return (
          <section key={group} className="card overflow-hidden" aria-label={groupTitle[group] ?? group}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-subtle px-4 py-2.5">
              <div>
                <h2 className="text-sm font-semibold text-ink">{groupTitle[group] ?? group}</h2>
                <p className="text-xs text-muted">{items.filter((item) => item.state === "running").length} of {items.length} running</p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {groupBusy ? <Spinner size={14} /> : null}
                <button type="button" className="btn btn-primary px-2.5 py-1 text-xs" disabled={Boolean(busy)} onClick={() => void act("start", group, debuggable ? debugAll : undefined)}><PlayIcon size={12} /> Start all</button>
                <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={Boolean(busy)} onClick={() => void act("restart", group)}>Restart all</button>
                <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={Boolean(busy)} onClick={() => void act("stop", group)}><StopIcon size={12} /> Stop all</button>
                {items.some((item) => item.kind === "process" && item.port) ? <button type="button" className="btn btn-secondary px-2.5 py-1 text-xs" disabled={Boolean(busy)} onClick={() => { if (window.confirm("End whatever is listening on the ports in this group?")) void act("free", group); }}>Free ports</button> : null}
              </div>
            </div>
            <ul className="divide-y divide-line">
              {items.map((row) => <Row key={row.id} row={row} token={token} debugFile={debugFile} busy={busy === row.id || groupBusy} onAction={(action, target, debug, stage) => void act(action, target, debug, stage)} onSwitched={switched} />)}
            </ul>
          </section>
        );
      })}

      <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={debugAll} onChange={(event) => setDebugAll(event.target.checked)} /> Start whole groups in debug mode (Go, Node and Python services listen for the debugger)</label>
      <p className="text-xs text-faint">Stop ends a process this page started. Free port ends whatever is listening on that service's port, including one started from a terminal. It only applies to ports named for these services. Containers are stopped, never removed.</p>
    </div>
  );
}
