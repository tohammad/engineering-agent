import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { cancelCommandRun, loadCommandRun, loadCommands, runCommand, type CommandEnvironmentInfo, type CommandInfo, type CommandRun, type CommandRunStatus, type CommandServiceInfo } from "../../api";
import { cx } from "../../shared/lib";
import { InfoIcon, PlayIcon, Spinner, StopIcon, UploadIcon } from "../../shared/ui/Icons";

const statusLook: Record<CommandRunStatus, { dot: string; label: string }> = {
  running: { dot: "bg-amber-400 animate-pulse", label: "Running" },
  succeeded: { dot: "bg-emerald-500", label: "Done" },
  failed: { dot: "bg-red-500", label: "Failed" },
  "timed-out": { dot: "bg-red-500", label: "Timed out" },
  cancelled: { dot: "bg-line-strong", label: "Cancelled" },
};

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);

/** Repo names from a deploy log. Prefers the machine line, then the Failed list a person reads. */
function failedReposFromLog(text: string) {
  const line = text.match(/^FAILED_REPOS=(.*)$/m);
  if (line) return line[1].trim().split(/\s+/).filter(Boolean);
  const section = text.split("❌ Failed:")[1];
  if (!section) return [];
  const names: string[] = [];
  for (const row of section.split("\n")) {
    const found = row.match(/^\s+-\s+(\S+)\s*$/);
    if (found) names.push(found[1]);
    else if (row.trim() && names.length > 0) break;
  }
  return names;
}

/**
 * Deploy the services a person checks. The list and the environments come from the application's commands.yaml
 * (a command with menu: deploy). Nothing else is deployed.
 */
export function Deploy({ token, applicationId, applicationName }: { token: string; applicationId: string; applicationName: string }) {
  const [environments, setEnvironments] = useState<CommandEnvironmentInfo[]>([]);
  const [command, setCommand] = useState<CommandInfo | null>(null);
  const [runs, setRuns] = useState<CommandRun[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [environmentId, setEnvironmentId] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [checks, setChecks] = useState<Record<string, boolean>>({});
  const [confirm, setConfirm] = useState("");
  const [starting, setStarting] = useState(false);
  const [failedRepos, setFailedRepos] = useState<string[]>([]);
  const [active, setActive] = useState<CommandRun | null>(null);
  const [output, setOutput] = useState("");
  const position = useRef(0);
  const box = useRef<HTMLPreElement>(null);

  const refresh = useCallback(async () => {
    try {
      const data = await loadCommands(token);
      const deploy = data.commands.find((item) => item.menu === "deploy" && (item.services?.length ?? 0) > 0) ?? null;
      setEnvironments(data.environments);
      setCommand(deploy);
      setRuns(deploy ? data.runs.filter((item) => item.commandId === deploy.id) : []);
      setError("");
    } catch (reason) {
      setError(message(reason, "Deploy could not be loaded."));
    } finally {
      setLoaded(true);
    }
  }, [token, applicationId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const services = command?.services ?? [];
  const servicesRef = useRef(services);
  servicesRef.current = services;
  const allowed = useMemo(() => environments.filter((item) => !command?.environments || command.environments.includes(item.id)), [environments, command]);
  const environment = allowed.find((item) => item.id === environmentId) ?? allowed[0];

  // A newly loaded command starts from the boxes its config checks. Switching application does the same.
  useEffect(() => {
    setSelected(servicesRef.current.filter((item) => item.checked).map((item) => item.id));
    setChecks({});
    setConfirm("");
  }, [command?.id, applicationId]);
  useEffect(() => { setConfirm(""); setChecks({}); }, [environment?.id]);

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

  const chosen = services.filter((item) => selected.includes(item.id));
  const latestFailed = runs.find((item) => item.environmentId === environment?.id && item.status === "failed");
  const failedLog = active?.id === latestFailed?.id ? output : "";
  useEffect(() => {
    if (!latestFailed || environment?.id === "dev") { setFailedRepos([]); return; }
    if (active?.id === latestFailed.id) { setFailedRepos(failedReposFromLog(failedLog)); return; }
    let live = true;
    loadCommandRun(token, latestFailed.id, 0).then((data) => { if (live) setFailedRepos(failedReposFromLog(data.text)); }, () => { if (live) setFailedRepos([]); });
    return () => { live = false; };
  }, [latestFailed, environment?.id, token, active?.id, failedLog]);
  const failedServices = failedRepos.flatMap((repo) => {
    const service = services.find((item) => item.repo === repo);
    return service ? [service] : [];
  });
  const groups = [...new Set(services.map((item) => item.group))];
  const boxes = (command?.variables ?? []).filter((item) => item.control === "checkbox" && (!item.environments || (environment && item.environments.includes(environment.id))));
  const confirmed = !environment?.confirm || confirm.trim() === environment.id;
  const canRun = Boolean(command && environment?.ready && confirmed && chosen.length > 0 && !starting && active?.status !== "running");

  function toggle(id: string) {
    setSelected((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  function setGroup(group: string, on: boolean) {
    const ids = services.filter((item) => item.group === group).map((item) => item.id);
    setSelected((current) => on ? [...new Set([...current, ...ids])] : current.filter((item) => !ids.includes(item)));
  }

  async function run(override?: { repos: string[]; recreate?: boolean }) {
    if (!command || !environment || !command.servicesVariable) return;
    const repos = override?.repos ?? chosen.map((item) => item.repo);
    if (repos.length === 0) return;
    setStarting(true);
    setError("");
    try {
      const values: Record<string, string> = { [command.servicesVariable]: repos.join(",") };
      for (const box of boxes) if (checks[box.name]) values[box.name] = "1";
      if (override?.recreate) values.DEPLOY_RECREATE = "1";
      const started = await runCommand(token, { command: command.id, environment: environment.id, values, ...(environment.confirm ? { confirm: confirm.trim() } : {}) });
      show(started.run);
      setConfirm("");
      void refresh();
    } catch (reason) {
      setError(message(reason, "The deploy did not start."));
    } finally {
      setStarting(false);
    }
  }

  async function cancel() {
    if (!active) return;
    try { await cancelCommandRun(token, active.id); } catch (reason) { setError(message(reason, "It could not be cancelled.")); }
  }

  if (!loaded) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading deploy…</p>;
  if (!command) {
    return (
      <div className="card px-5 py-5 text-sm text-muted">
        {error || `${applicationName || "This application"} has no deploy list. Add a command with menu: deploy to its commands.yaml.`}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><UploadIcon size={18} />Deploy</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">Choose the environment and the services to deploy{applicationName ? ` for ${applicationName}` : ""}. Only the checked services are deployed.</p>
      </div>

      {error ? <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      {environment && environment.id !== "dev" && failedServices.length > 0 && active?.status !== "running" ? (
        <section className="card space-y-3 border-red-200 px-5 py-4 dark:border-red-900">
          <p className="text-sm text-ink">These services failed on {environment.label}. A merge into the environment branch did not finish. Recreate deletes that remote branch for each of them and creates it again from the source branch, then the pipeline runs.</p>
          <ul className="space-y-1 text-sm">
            {failedServices.map((item) => <li key={item.id} className="font-mono text-[13px] text-ink">{item.repo}</li>)}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!confirmed || starting}
              onClick={() => {
                setSelected(failedServices.map((item) => item.id));
                setChecks((current) => ({ ...current, DEPLOY_RECREATE: true }));
                void run({ repos: failedServices.map((item) => item.repo), recreate: true });
              }}
            >
              {starting ? <Spinner size={14} /> : <PlayIcon size={14} />}Recreate failed and deploy
            </button>
            {!confirmed ? <p className="text-xs text-muted">Type {environment.id} below to confirm. This rewrites the remote {environment.id === "prod" ? "main" : "uat"} branch.</p> : null}
          </div>
        </section>
      ) : null}

      <section className="card space-y-4 px-5 py-5">
        <div>
          <label htmlFor="deploy-environment" className="field-label">Environment</label>
          <select id="deploy-environment" className="input max-w-xs" value={environment?.id ?? ""} onChange={(event) => setEnvironmentId(event.target.value)}>
            {allowed.map((item) => <option key={item.id} value={item.id}>{item.label}{item.ready ? "" : " (not set up)"}</option>)}
          </select>
          {environment?.description ? <p className="field-hint">{environment.description}</p> : null}
        </div>

        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="field-label mb-0">Services</span>
            <span className="text-xs text-muted">{chosen.length} of {services.length} selected</span>
            <button type="button" className="btn btn-ghost ms-auto px-2 py-1 text-xs" onClick={() => setSelected(services.map((item) => item.id))}>All</button>
            <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setSelected(services.filter((item) => item.checked).map((item) => item.id))}>Defaults</button>
            <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => setSelected([])}>None</button>
          </div>
          <div className="mt-2 space-y-3">
            {groups.map((group) => {
              const rows = services.filter((item) => item.group === group);
              const allOn = rows.every((item) => selected.includes(item.id));
              return (
                <fieldset key={group} className="rounded-lg border border-line">
                  <legend className="ms-3 flex items-center gap-2 px-1 text-[11px] font-semibold uppercase tracking-wide text-faint">
                    {group}
                    <button type="button" className="font-medium normal-case tracking-normal text-muted hover:text-ink" onClick={() => setGroup(group, !allOn)}>{allOn ? "Clear" : "Select"}</button>
                  </legend>
                  <ul className="grid gap-1 px-3 pb-3 sm:grid-cols-2">
                    {rows.map((item) => (
                      <ServiceBox key={item.id} item={item} on={selected.includes(item.id)} onToggle={() => toggle(item.id)} />
                    ))}
                  </ul>
                </fieldset>
              );
            })}
          </div>
          {chosen.length === 0 ? <p className="field-hint">Choose at least one service. An empty list does not deploy everything.</p> : null}
        </div>

        {boxes.length ? (
          <div className="space-y-2">
            {boxes.map((box) => (
              <label key={box.name} className="flex items-start gap-2 text-sm text-ink">
                <input type="checkbox" className="mt-0.5" checked={checks[box.name] === true} onChange={(event) => setChecks((current) => ({ ...current, [box.name]: event.target.checked }))} />
                <span>
                  {box.label}
                  {box.help ? <span className="mt-0.5 block text-xs text-muted">{box.help}</span> : null}
                </span>
              </label>
            ))}
          </div>
        ) : null}

        {environment?.confirm ? (
          <div>
            <label htmlFor="deploy-confirm" className="field-label">Type <span className="font-mono">{environment.id}</span> to confirm</label>
            <input id="deploy-confirm" className="input max-w-xs font-mono" autoComplete="off" value={confirm} onChange={(event) => setConfirm(event.target.value)} placeholder={environment.id} />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-xs text-muted">{chosen.length === 0 ? "Nothing selected." : `${chosen.length} service${chosen.length === 1 ? "" : "s"} will be deployed.`}</p>
          <button type="button" className="btn btn-primary" disabled={!canRun} onClick={() => void run()}>
            {starting ? <Spinner size={14} /> : <PlayIcon size={14} />}Deploy{environment ? ` to ${environment.label}` : ""}
          </button>
        </div>
      </section>

      {active ? (
        <section className="card overflow-hidden" aria-live="polite">
          <div className="flex flex-wrap items-center gap-3 border-b border-line bg-subtle/60 px-4 py-3">
            <span className={cx("size-2.5 shrink-0 rounded-full", statusLook[active.status].dot)} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-ink">Deploy <span className="font-normal text-muted">on {active.environmentLabel}</span></p>
              <p className="text-xs text-muted">{statusLook[active.status].label}{active.exitCode !== undefined ? ` (exit code ${active.exitCode})` : ""} · {when(active.startedAt)}{active.detail && active.status !== "running" ? ` · ${active.detail}` : ""}</p>
            </div>
            {active.status === "running" ? <button type="button" className="btn btn-ghost text-xs" onClick={() => void cancel()}><StopIcon size={13} />Cancel</button> : null}
          </div>
          <pre ref={box} className="max-h-96 overflow-auto bg-black/80 p-4 font-mono text-[11px] leading-relaxed text-emerald-100/90">{output || (active.status === "running" ? "Waiting for output…" : "No output.")}</pre>
        </section>
      ) : null}

      {runs.length ? (
        <section className="card overflow-hidden">
          <h2 className="border-b border-line bg-subtle/60 px-4 py-3 text-sm font-semibold text-ink">Recent deploys</h2>
          <ul className="divide-y divide-line">
            {runs.map((item) => (
              <li key={item.id}>
                <button type="button" onClick={() => show(item)} aria-current={item.id === active?.id ? "true" : undefined} className={cx("flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-subtle/60", item.id === active?.id && "bg-brand-50/50 dark:bg-brand-950/20")}>
                  <span className={cx("size-2.5 shrink-0 rounded-full", statusLook[item.status].dot)} />
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">{item.environmentLabel}</span>
                  <span className="shrink-0 text-xs text-muted">{when(item.startedAt)}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function ServiceBox({ item, on, onToggle }: { item: CommandServiceInfo; on: boolean; onToggle: () => void }) {
  return (
    <li>
      <label className={cx("flex cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-subtle/70", on && "bg-brand-50/40 dark:bg-brand-950/20")}>
        <input type="checkbox" className="mt-0.5" checked={on} onChange={onToggle} />
        <span className="min-w-0">
          <span className="font-medium text-ink">{item.label}</span>
          <span className="mt-0.5 block truncate font-mono text-[11px] text-faint">{item.repo}</span>
        </span>
      </label>
    </li>
  );
}
