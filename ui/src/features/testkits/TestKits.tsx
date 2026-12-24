import { useCallback, useEffect, useState } from "react";

import { clearTestKitResults, loadTestKit, loadTestKitReport, loadTestKits, markTestKitStep, runTestKitStep, type TestKit, type TestKitEnvironment, type TestKitResults, type TestKitStep, type TestKitStepStatus, type TestKitSummary } from "../../api";
import { cx } from "../../shared/lib";
import { CheckIcon, CopyIcon, ExternalIcon, InfoIcon, ListChecksIcon, PlayIcon, Spinner, XIcon } from "../../shared/ui/Icons";

const statusLook: Record<TestKitStepStatus, { tone: string; label: string }> = {
  passed: { tone: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900", label: "Passed" },
  "manual-pass": { tone: "bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900", label: "Passed by hand" },
  failed: { tone: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900", label: "Failed" },
  "manual-fail": { tone: "bg-red-50 text-red-700 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900", label: "Failed by hand" },
};

const message = (reason: unknown, fallback: string) => (reason instanceof Error ? reason.message : fallback);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const keyFromHash = (hash: string) => decodeURIComponent(/^#testkits\/(.+)$/.exec(hash)?.[1] ?? "");
const valuesKey = (key: string) => `engineering-agent-test-kit-values:${key}`;
const runnable = (step: TestKitStep) => Boolean(step.send) || step.expect.length > 0;

function readValues(key: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(valuesKey(key)) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * The test kits of an application: for a story or a bug, the steps to test it, the messages to send and the log lines that prove each step.
 * Locally a step sends its message and watches the services' logs; in an environment the lines are searched in its logs. Results are kept
 * per environment and copied as a table for the pull request or the ticket.
 */
export function TestKits({ token, applicationId, applicationName }: { token: string; applicationId: string; applicationName: string }) {
  const [kits, setKits] = useState<TestKitSummary[]>([]);
  const [environments, setEnvironments] = useState<TestKitEnvironment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState(() => keyFromHash(window.location.hash));
  const [environmentId, setEnvironmentId] = useState("");
  const [kit, setKit] = useState<TestKit | null>(null);
  const [results, setResults] = useState<TestKitResults | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string[]>([]);
  const [runningAll, setRunningAll] = useState(false);
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await loadTestKits(token);
      setKits(data.kits);
      setEnvironments(data.environments);
      setError("");
    } catch (reason) {
      setError(message(reason, "The test kits could not be loaded."));
    } finally {
      setLoaded(true);
    }
  }, [token, applicationId]);
  useEffect(() => { void refresh(); }, [refresh]);

  const current = kits.find((item) => item.key === selected && !item.error) ?? kits.find((item) => !item.error);
  const environment = environments.find((item) => item.id === environmentId) ?? environments.find((item) => item.ready) ?? environments[0];

  useEffect(() => {
    if (!current) return;
    const next = `#testkits/${encodeURIComponent(current.key)}`;
    if (window.location.hash !== next) window.history.replaceState(null, "", next);
    setValues(readValues(current.key));
    let live = true;
    loadTestKit(token, current.key)
      .then((data) => { if (live) { setKit(data.kit); setResults(data.results); } })
      .catch((reason) => { if (live) setError(message(reason, "The kit could not be read.")); });
    return () => { live = false; };
  }, [token, current?.key]);

  function setValue(name: string, value: string) {
    if (!kit) return;
    const next = { ...values, [name]: value };
    setValues(next);
    try { localStorage.setItem(valuesKey(kit.key), JSON.stringify(next)); } catch { /* kept for this page only */ }
  }

  const session = environment ? results?.environments[environment.id] : undefined;

  async function after(work: () => Promise<unknown>, step: string) {
    if (!kit || !environment) return;
    setBusy((items) => [...items, step]);
    setError("");
    try {
      await work();
      const data = await loadTestKit(token, kit.key);
      setResults(data.results);
      void refresh();
    } catch (reason) {
      setError(message(reason, "The step did not run."));
    } finally {
      setBusy((items) => items.filter((item) => item !== step));
    }
  }

  const run = (step: TestKitStep) => after(() => runTestKitStep(token, { key: kit!.key, step: step.id, environment: environment!.id, values }), step.id);
  const mark = (step: TestKitStep, passed: boolean) => after(() => markTestKitStep(token, { key: kit!.key, step: step.id, environment: environment!.id, passed }), step.id);

  async function runAll() {
    if (!kit) return;
    setRunningAll(true);
    for (const step of kit.steps.filter(runnable)) await run(step);
    setRunningAll(false);
  }

  async function copy() {
    if (!kit || !environment) return;
    try {
      const { markdown } = await loadTestKitReport(token, kit.key, environment.id);
      await navigator.clipboard.writeText(markdown);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch (reason) {
      setError(message(reason, "The results could not be copied."));
    }
  }

  async function clear() {
    if (!kit || !environment || !window.confirm(`Clear the ${environment.label} results of ${kit.key}? The next step starts a new session.`)) return;
    await after(() => clearTestKitResults(token, { key: kit.key, environment: environment.id }), "clear");
  }

  if (!loaded) return <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Loading the test kits…</p>;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight"><ListChecksIcon size={18} />Test kits</h1>
        <p className="mt-1 max-w-3xl text-sm text-muted">The steps to test a story or a bug{applicationName ? ` in ${applicationName}` : ""}: what to send, and the log lines that prove each step. Locally a step sends its message and watches the services' logs; in an environment its lines are searched in the logs. Copy the results into the pull request.</p>
      </div>

      {error ? <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900"><InfoIcon size={15} className="mt-0.5 shrink-0" />{error}</p> : null}

      {kits.length === 0 ? (
        <div className="card px-5 py-5 text-sm text-muted">No test kits yet. Add test-kits/&lt;ticket key&gt;.yaml to the application's folder in agent-config. starter-config/examples/test-kits has an example.</div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-[minmax(0,15rem)_minmax(0,1fr)]">
          <nav aria-label="Test kits" className="card self-start overflow-hidden">
            <ul className="divide-y divide-line">
              {kits.map((item) => {
                const counts = environment ? item.results[environment.id] : undefined;
                return (
                  <li key={item.key}>
                    <button type="button" disabled={Boolean(item.error)} title={item.error} aria-current={item.key === current?.key ? "true" : undefined} onClick={() => setSelected(item.key)} className={cx("w-full px-4 py-2.5 text-start hover:bg-subtle/60 disabled:opacity-60", item.key === current?.key && "bg-brand-50/50 dark:bg-brand-950/20")}>
                      <span className="block font-mono text-xs text-faint">{item.key}</span>
                      <span className="block text-sm text-ink">{item.error ? "Does not read: hover for why" : item.title}</span>
                      {counts ? <span className="mt-0.5 block text-xs text-muted">{counts.passed} of {item.steps} passed{counts.failed ? `, ${counts.failed} failed` : ""}</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </nav>

          {kit && kit.key === current?.key ? (
            <div className="space-y-4">
              <section className="card space-y-4 px-5 py-5">
                <div>
                  <h2 className="text-base font-semibold text-ink"><span className="me-2 font-mono text-sm text-faint">{kit.key}</span>{kit.title}</h2>
                  {kit.summary ? <p className="mt-1 whitespace-pre-line text-sm leading-relaxed text-muted">{kit.summary}</p> : null}
                  {kit.links.length ? (
                    <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                      {kit.links.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-300">{link.label}<ExternalIcon size={12} /></a>)}
                    </p>
                  ) : null}
                </div>

                {kit.setup.length ? (
                  <div>
                    <h3 className="field-label">Before you start</h3>
                    <ol className="list-decimal space-y-1 ps-5 text-sm text-ink">{kit.setup.map((line) => <li key={line}>{line}</li>)}</ol>
                  </div>
                ) : null}

                <div className="grid gap-3 sm:grid-cols-2">
                  <div>
                    <label htmlFor="kit-environment" className="field-label">Environment</label>
                    <select id="kit-environment" className="input" value={environment?.id ?? ""} onChange={(event) => setEnvironmentId(event.target.value)}>
                      {environments.map((item) => <option key={item.id} value={item.id}>{item.label}{item.ready ? "" : " (not set up)"}</option>)}
                    </select>
                    {environment?.detail ? <p className="field-hint text-amber-700 dark:text-amber-300">{environment.detail}</p> : null}
                    {environment?.kind === "logs" ? <p className="field-hint">Messages are not sent here: do the step in {environment.label}, then check its lines.</p> : null}
                  </div>
                  {kit.variables.map((variable) => (
                    <div key={variable.name}>
                      <label htmlFor={`kit-var-${variable.name}`} className="field-label">{variable.label} <span className="font-mono text-[11px] font-normal text-faint">{`{${variable.name}}`}</span></label>
                      <input id={`kit-var-${variable.name}`} className="input font-mono text-[13px]" autoComplete="off" spellCheck={false} value={values[variable.name] ?? ""} placeholder={variable.default !== undefined ? `Default: ${variable.default}` : ""} onChange={(event) => setValue(variable.name, event.target.value)} />
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className="btn btn-primary" disabled={!environment?.ready || runningAll || busy.length > 0} onClick={() => void runAll()}>{runningAll ? <Spinner size={14} /> : <PlayIcon size={14} />}Run every step</button>
                  <button type="button" className="btn btn-ghost" disabled={!session} onClick={() => void copy()}>{copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}{copied ? "Copied" : "Copy results for the PR"}</button>
                  <button type="button" className="btn btn-ghost ms-auto text-xs" disabled={!session || busy.length > 0} onClick={() => void clear()}>Clear results</button>
                </div>
                {session ? <p className="text-xs text-muted">Session in {environment?.label} started {when(session.startedAt)}. Log lines are read from then on.</p> : null}
              </section>

              <ol className="space-y-3">
                {kit.steps.map((step, index) => {
                  const result = session?.steps[step.id];
                  const working = busy.includes(step.id);
                  return (
                    <li key={step.id} className="card space-y-3 px-5 py-4">
                      <div className="flex flex-wrap items-start gap-3">
                        <span className="mt-0.5 font-mono text-xs text-faint">{index + 1}</span>
                        <h3 className="min-w-0 flex-1 text-sm font-semibold text-ink">{step.title}</h3>
                        {result ? <span className={cx("rounded-full px-2 py-0.5 text-xs ring-1 ring-inset", statusLook[result.status].tone)}>{statusLook[result.status].label}</span> : <span className="text-xs text-faint">Not run</span>}
                      </div>
                      {step.before ? <p className="whitespace-pre-line text-sm text-muted">{step.before}</p> : null}
                      {step.send ? (
                        <div>
                          <p className="text-xs text-muted">Sends to <span className="font-mono text-ink">{step.send.kafka.topic}</span>{step.send.kafka.key ? <> with key <span className="font-mono text-ink">{step.send.kafka.key}</span></> : null}</p>
                          <pre className="mt-1 max-h-48 overflow-auto rounded-md bg-subtle px-3 py-2 font-mono text-[11px] text-ink">{typeof step.send.kafka.value === "string" ? step.send.kafka.value : JSON.stringify(step.send.kafka.value, null, 2)}</pre>
                        </div>
                      ) : null}
                      {step.expect.length ? (
                        <ul className="space-y-1 text-xs">
                          {step.expect.map((check) => (
                            <li key={check.contains} className="flex flex-wrap gap-x-2">
                              <span className="text-muted">Log has</span>
                              <span className="font-mono text-ink">{check.contains}</span>
                              <span className="text-faint">{[check.service ? `local: ${check.service}` : "", check.logService ? `logs: ${check.logService}` : ""].filter(Boolean).join(" · ")}</span>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                      {step.note ? <p className="text-xs text-muted">{step.note}</p> : null}
                      {result ? (
                        <div className="rounded-md bg-subtle/60 px-3 py-2 text-xs">
                          <p className="text-ink">{result.detail}</p>
                          {result.evidence.map((line) => <p key={line} className="mt-1 break-all font-mono text-[11px] text-muted">{line}</p>)}
                          <p className="mt-1 text-faint">{result.by} · {when(result.at)}</p>
                        </div>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2">
                        {runnable(step) ? <button type="button" className="btn btn-ghost text-xs" disabled={!environment?.ready || working || runningAll} onClick={() => void run(step)}>{working ? <Spinner size={12} /> : <PlayIcon size={12} />}{working ? `Waiting up to ${step.waitSeconds}s…` : "Run"}</button> : null}
                        <button type="button" className="btn btn-ghost text-xs" disabled={!environment?.ready || working} onClick={() => void mark(step, true)}><CheckIcon size={12} />Passed</button>
                        <button type="button" className="btn btn-ghost text-xs" disabled={!environment?.ready || working} onClick={() => void mark(step, false)}><XIcon size={12} />Failed</button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          ) : (
            <p className="flex items-center gap-2 text-sm text-muted"><Spinner size={14} /> Reading the kit…</p>
          )}
        </div>
      )}
    </div>
  );
}
