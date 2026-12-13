import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cancelCommandRun, clearCommandHistory, loadCommandRun, loadCommands, runCommand, type CommandEnvironmentInfo, type CommandInfo, type CommandRun, type CommandRunStatus } from "../../api";
import { cx } from "../../shared/lib";
import { InfoIcon, PlayIcon, Spinner, StopIcon, TerminalIcon } from "../../shared/ui/Icons";

const statusLook: Record<CommandRunStatus, { dot: string; label: string }> = {
  running: { dot: "bg-amber-400 animate-pulse", label: "Running" },
  succeeded: { dot: "bg-emerald-500", label: "Done" },
  failed: { dot: "bg-red-500", label: "Failed" },
  "timed-out": { dot: "bg-red-500", label: "Timed out" },
  cancelled: { dot: "bg-line-strong", label: "Cancelled" },
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);

/**
 * Run the commands an application lists (for example seeding the agent prompts into a database) in its repository, against an environment.
 * Only listed commands run. An environment's secret values stay on the server; for any environment the person can type values for the
 * variables the command takes, which are used for that run only: they are not saved and are masked in the output.
 */
export function Commands({ token, applicationId, applicationName }: { token: string; applicationId: string; applicationName: string }) {
  const [environments, setEnvironments] = useState<CommandEnvironmentInfo[]>([]);
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [runs, setRuns] = useState<CommandRun[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");

  const [commandId, setCommandId] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState("");
  const [starting, setStarting] = useState(false);

  const [active, setActive] = useState<CommandRun | null>(null);
  const [output, setOutput] = useState("");
  const position = useRef(0);
  const box = useRef<HTMLPreElement>(null);

  const [clearing, setClearing] = useState(false);

  /** Removes the finished runs you started, and their output. A run that is still going stays. */
  async function clear() {
    if (!window.confirm("Clear your finished runs from the history? Their output is deleted too. A run that is still going stays.")) return;
    setClearing(true);
    try {
      await clearCommandHistory(token);
      setActive((current) => (current && current.status !== "running" ? null : current));
      setOutput("");
      await refresh();
    } catch (reason) {
      setError(message(reason, "The history could not be cleared."));
    } finally {
      setClearing(false);
    }
  }

  const refresh = useCallback(async () => {
    try {
      const data = await loadCommands(token);
      setEnvironments(data.environments);
      setCommands(data.commands);
      setRuns(data.runs);
      setError("");
    } catch (reason) {
      setError(message(reason, "The commands could not be loaded."));
    } finally {
      setLoaded(true);
    }
  }, [token, applicationId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const listed = useMemo(() => commands.filter((item) => item.menu !== "deploy"), [commands]);
  const command = listed.find((item) => item.id === commandId) ?? listed[0];
  const allowed = useMemo(() => environments.filter((item) => !command?.environments || command.environments.includes(item.id)), [environments, command]);
  const environment = allowed.find((item) => item.id === environmentId) ?? allowed.find((item) => item.ready) ?? allowed[0];

  // A different command or environment starts with empty values and no confirmation, so nothing typed for one reaches another.
  useEffect(() => { setValues({}); setConfirm(""); }, [command?.id, environment?.id]);

  // Follow the run that is shown: only what is new is fetched.
  const activeId = active?.id;
  const activeStatus = active?.status;
  useEffect(() => {
    if (!activeId) return;
    let live = true;
    const read = async () => {
      try {
        const data = await loadCommandRun(token, activeId, position.current);
        if (!live) return;
        position.current = data.next;
        if (data.text) setOutput((current) => current + data.text);
        setActive(data.run);
        if (data.run.status !== "running") void refresh();
      } catch { /* tried again on the next tick */ }
    };
    void read();
    if (activeStatus && activeStatus !== "running") return;
    const timer = window.setInterval(read, 1000);
    return () => { live = false; window.clearInterval(timer); };
  }, [token, activeId, activeStatus, refresh]);
  useEffect(() => { box.current?.scrollTo({ top: box.current.scrollHeight }); }, [output]);

  function show(run: CommandRun) {
    position.current = 0;
    setOutput("");
    setActive(run);
  }

  const asked = new Set(environment?.ask ?? []);
  const missingAsked = command?.variables.filter((item) => asked.has(item.name) && !values[item.name]?.trim()) ?? [];
  const missingRequired = command?.variables.filter((item) => item.required && !values[item.name]?.trim() && !(environment?.sets ?? []).includes(item.name) && item.default === undefined) ?? [];
  const confirmed = !environment?.confirm || confirm.trim() === environment.id;
  const canRun = Boolean(command && environment?.ready && confirmed && missingAsked.length === 0 && missingRequired.length === 0 && !starting && active?.status !== "running");

  async function run() {
    if (!command || !environment) return;
    setStarting(true);
    setError("");
    try {
      const typed = Object.fromEntries(Object.entries(values).filter(([, value]) => value.trim() !== ""));
      const started = await runCommand(token, { command: command.id, environment: environment.id, values: typed, ...(environment.confirm ? { confirm: confirm.trim() } : {}) });
      show(started.run);
      setValues({});
      setConfirm("");
      void refresh();
    } catch (reason) {
      setError(message(reason, "The command did not start."));
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    if (!active) return;
    try { await cancelCommandRun(token, active.id); } catch (reason) { setError(message(reason, "It could not be cancelled.")); }
  }

  if (!loaded) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading the commands…</p>;
  if (listed.length === 0) {
    return (
      <div className="card px-5 py-5 text-sm text-muted">
        {error || "No commands are set up. Add a commands.yaml to the application's folder in agent-config."}
      </div>
    );
  }

  const groups = [...new Set(listed.map((item) => item.group))];
  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><TerminalIcon size={18} />Run commands</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">Run a command in a repository{applicationName ? ` for ${applicationName}` : ""} against an environment, for example to seed prompts into a database. Only commands listed for that application run. Values you type are used for this run only: they are not saved, and they are hidden in the output.</p>
      </div>

      {error ? <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <nav aria-label="Commands" className="card self-start overflow-hidden">
          {groups.map((group) => (
            <div key={group}>
              <h2 className="border-b border-line bg-subtle/60 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-faint">{group}</h2>
              <ul className="divide-y divide-line">
                {listed.filter((item) => item.group === group).map((item) => (
                  <li key={item.id}>
                    <button type="button" aria-current={item.id === command?.id ? "true" : undefined} onClick={() => setCommandId(item.id)} className={cx("w-full px-4 py-2.5 text-start text-sm hover:bg-subtle/60", item.id === command?.id && "bg-brand-50/50 font-medium text-ink dark:bg-brand-950/20")}>{item.label}</button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </nav>

        {command ? (
          <section className="card space-y-4 px-5 py-5">
            <div>
              <h2 className="text-base font-semibold text-ink">{command.label}</h2>
              {command.description ? <p className="mt-1 text-sm leading-relaxed text-muted">{command.description}</p> : null}
              <p className="mt-2 break-all rounded-md bg-subtle px-3 py-2 font-mono text-[12px] text-ink"><span className="text-faint">in {command.cwd} › </span>{command.command}</p>
            </div>

            <div>
              <label htmlFor="command-environment" className="field-label">Environment</label>
              <select id="command-environment" className="input" value={environment?.id ?? ""} onChange={(event) => setEnvironmentId(event.target.value)}>
                {allowed.map((item) => <option key={item.id} value={item.id}>{item.label}{item.ready ? "" : " (not set up)"}</option>)}
              </select>
              {environment?.description ? <p className="field-hint">{environment.description}</p> : null}
              {environment && !environment.ready ? <p className="field-hint text-amber-700 dark:text-amber-300">Not set up on this machine: add {environment.missing.join(", ")} to the engine's environment (backend/.env), or choose "Other" and type the values.</p> : null}
              {environment && environment.sets.length ? <p className="field-hint">This environment sets {environment.sets.join(", ")}. The values stay on the server.</p> : null}
            </div>

            {command.variables.length ? (
              <div className="space-y-3">
                {command.variables.map((variable) => {
                  const fromEnvironment = (environment?.sets ?? []).includes(variable.name);
                  const required = asked.has(variable.name) || (variable.required && !fromEnvironment && variable.default === undefined);
                  return (
                    <div key={variable.name}>
                      <label htmlFor={`command-var-${variable.name}`} className="field-label">{variable.label} <span className="font-mono text-[11px] font-normal text-faint">{variable.name}</span>{required ? <span className="ms-1 text-red-600">*</span> : null}</label>
                      <input
                        id={`command-var-${variable.name}`}
                        className="input font-mono text-[13px]"
                        type={variable.secret ? "password" : "text"}
                        autoComplete="off"
                        spellCheck={false}
                        value={values[variable.name] ?? ""}
                        onChange={(event) => setValues((current) => ({ ...current, [variable.name]: event.target.value }))}
                        placeholder={fromEnvironment ? `Set by ${environment?.label} (hidden). Type to use another for this run.` : variable.default !== undefined ? `Default: ${variable.default}` : ""}
                      />
                      {variable.help ? <p className="field-hint">{variable.help}</p> : null}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {environment?.confirm ? (
              <div>
                <label htmlFor="command-confirm" className="field-label">Type <span className="font-mono">{environment.id}</span> to confirm</label>
                <input id="command-confirm" className="input max-w-xs font-mono" autoComplete="off" value={confirm} onChange={(event) => setConfirm(event.target.value)} placeholder={environment.id} />
                <p className="field-hint">{environment.label} may be shared with other people, so this asks you to confirm.</p>
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-muted">Stops after {command.timeoutSeconds} seconds.</p>
              <button type="button" className="btn btn-primary" disabled={!canRun} onClick={() => void run()}>
                {starting ? <Spinner size={14} /> : <PlayIcon size={14} />}Run on {environment?.label ?? "…"}
              </button>
            </div>
          </section>
        ) : null}
      </div>

      {active ? (
        <section className="card overflow-hidden" aria-live="polite">
          <div className="flex flex-wrap items-center gap-3 border-b border-line bg-subtle/60 px-4 py-3">
            <span className={cx("size-2.5 shrink-0 rounded-full", statusLook[active.status].dot)} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink">{active.commandLabel} <span className="font-normal text-muted">on {active.environmentLabel}</span></p>
              <p className="text-xs text-muted">{statusLook[active.status].label}{active.exitCode !== undefined ? ` (exit code ${active.exitCode})` : ""} · {active.startedBy} · {when(active.startedAt)}{active.detail && active.status !== "running" ? ` · ${active.detail}` : ""}{active.typed.length ? ` · typed: ${active.typed.join(", ")}` : ""}</p>
            </div>
            {active.status === "running" ? <button type="button" className="btn btn-ghost text-xs" onClick={() => void cancel()}><StopIcon size={13} />Cancel</button> : null}
          </div>
          <pre ref={box} className="max-h-96 overflow-auto bg-black/80 p-4 font-mono text-[11px] leading-relaxed text-emerald-100/90">{output || (active.status === "running" ? "Waiting for output…" : "No output.")}</pre>
        </section>
      ) : null}

      {runs.length ? (
        <section className="card overflow-hidden">
          <div className="flex items-center gap-3 border-b border-line bg-subtle/60 px-4 py-3">
            <h2 className="text-sm font-semibold text-ink">Recent runs</h2>
            <button type="button" className="btn btn-ghost ms-auto px-2 py-1 text-xs" disabled={clearing || !runs.some((item) => item.status !== "running")} onClick={() => void clear()}>{clearing ? <Spinner size={12} /> : null}Clear history</button>
          </div>
          <ul className="divide-y divide-line">
            {runs.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => show(item)} aria-current={item.id === active?.id ? "true" : undefined} className={cx("flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-subtle/60", item.id === active?.id && "bg-brand-50/50 dark:bg-brand-950/20")}>
                  <span className={cx("size-2.5 shrink-0 rounded-full", statusLook[item.status].dot)} title={statusLook[item.status].label} />
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">{item.commandLabel} <span className="text-muted">on {item.environmentLabel}</span></span>
                  <span className="hidden shrink-0 text-xs text-muted sm:inline">{item.startedBy} · {when(item.startedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
