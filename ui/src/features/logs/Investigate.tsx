import { useEffect, useMemo, useState } from "react";
import { Catalog, LogSearchResult, LogView, searchLogs } from "../../api";
import { cx } from "../../shared/lib";
import { ChevronIcon, InfoIcon, SearchIcon, Spinner, XIcon } from "../../shared/ui/Icons";
import { ScreenHelp } from "../guide/screens";
import type { OnLogBug } from "./BugActions";
import { LogResults } from "./Results";
import { commitCodes } from "./present";

const views: Array<{ id: LogView; label: string; summary: string }> = [
  { id: "all", label: "All", summary: "Every line in the window." },
  { id: "error", label: "Errors", summary: "Lines that report an error, including ERROR and level=error." },
  { id: "warn", label: "Warnings", summary: "Lines marked as a warning." },
  { id: "memory", label: "Memory", summary: "Out of memory, OOM kills, and heap failures." },
  { id: "gateway_timeout", label: "Gateway timeout", summary: "504s, gateway timeouts, and upstream timeouts." },
  { id: "security", label: "Security", summary: "Possible attacks: authorization denials, forged identity headers, injection and traversal probes, plus this application's own indicators." },
];

const windows = [
  { minutes: 5, label: "5 min" },
  { minutes: 15, label: "15 min" },
  { minutes: 60, label: "1 hour" },
  { minutes: 360, label: "6 hours" },
  { minutes: 1440, label: "24 hours" },
];

/** Enough to explain the box. The server parses the query and is the check that matters. */
function pastedQuery(text: string) {
  const raw = text.trim();
  const insights = /^\s*SOURCE\b/i.test(raw) || /^(?:fields|filter|stats|parse)\b/i.test(raw) || /\|\s*(?:fields|filter|sort|stats|parse)\b/i.test(raw);
  if (!insights) return null;
  const group = raw.match(/SOURCE\s+"([^"]+)"/i)?.[1] ?? raw.match(/SOURCE\s+(\/[^\s|]+)/i)?.[1] ?? "";
  const start = raw.match(/\bSTART\s*=\s*(-?\d+[smhdw])/i)?.[1] ?? "";
  const end = raw.match(/\bEND\s*=\s*(-?\d+[smhdw])/i)?.[1] ?? "";
  return { group, window: start ? `${start} → ${end || "0s"}` : "" };
}

export function Investigate({ catalog, token, initialText = "", applicationId: preferred = "", onOpenGuide, onBug }: { catalog: Catalog; token: string; initialText?: string; applicationId?: string; onOpenGuide: () => void; onBug: OnLogBug }) {
  const applications = catalog.applications;
  const [applicationId, setApplicationId] = useState(preferred || (applications.length === 1 ? applications[0].id : ""));
  useEffect(() => { if (preferred) setApplicationId(preferred); }, [preferred]);
  const [environment, setEnvironment] = useState<string>("");
  const [view, setView] = useState<LogView>("error");
  const [minutes, setMinutes] = useState(60);
  const [text, setText] = useState(initialText);
  const [selectedServices, setSelectedServices] = useState<string[]>([]);
  const [codes, setCodes] = useState<string[]>([]);
  const [codeDraft, setCodeDraft] = useState("");
  const [codeError, setCodeError] = useState("");
  const [selectedGroups, setSelectedGroups] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<LogSearchResult | null>(null);
  const [searchedAt, setSearchedAt] = useState(0);
  const [appliedKey, setAppliedKey] = useState("");
  const [resultApp, setResultApp] = useState("");
  const [searchId, setSearchId] = useState(0);

  const entry = applicationId ? catalog.logs?.[applicationId] : undefined;
  const services = entry?.services ?? [];
  // Environments are config-driven, so when the application changes, land on its first searchable slot.
  useEffect(() => {
    const list = entry?.environments ?? [];
    if (list.length > 0 && !list.some((item) => item.id === environment)) {
      setEnvironment((list.find((item) => item.ready) ?? list[0]).id);
      setSelectedGroups(null);
    }
  }, [entry, environment]);
  const env = entry?.environments.find((item) => item.id === environment);
  const groups = env?.groups ?? [];
  const activeGroups = selectedGroups ?? groups;
  const knownServices = selectedServices.filter((id) => services.some((item) => item.id === id));
  const query = pastedQuery(text);

  const draftKey = JSON.stringify({
    applicationId,
    environment,
    view,
    minutes,
    text: text.trim(),
    services: [...knownServices].sort(),
    codes: codes.map((code) => code.toLowerCase()),
    groups: selectedGroups ? [...selectedGroups].sort() : null,
  });
  const stale = Boolean(result) && appliedKey !== "" && appliedKey !== draftKey;

  const blocked = useMemo(() => {
    if (!applicationId) return "Choose an application.";
    if (!entry || entry.provider === "none") return "This application has no logs.yaml yet.";
    if (!env?.ready && entry.provider === "datadog") return `No Datadog query is set for ${env?.label ?? environment}. Add a query, such as env:${environment}, under environments.${environment} in applications/${applicationId}/logs.yaml, then restart the listener.`;
    const pasted = pastedQuery(text);
    if (!env?.ready && !(pasted && entry.provider === "cloudwatch" && entry.environments.some((item) => item.ready))) {
      return `No log groups are configured for ${env?.label ?? environment}. Add groups or a prefix under environments.${environment} in applications/${applicationId}/logs.yaml, then restart the listener.`;
    }
    return "";
  }, [applicationId, entry, env, environment, text]);

  function addCodes(draft: string) {
    const next = commitCodes(codes, draft);
    if (next.invalid) {
      setCodeError(`"${next.invalid}" is not a code. Use letters, numbers, and . _ : -`);
      return false;
    }
    setCodeError(next.overflow ? "Only the first 8 codes are kept." : "");
    setCodes(next.codes);
    setCodeDraft("");
    return true;
  }

  async function search() {
    if (blocked) return;
    const next = commitCodes(codes, codeDraft);
    if (next.invalid) {
      setCodeError(`"${next.invalid}" is not a code. Use letters, numbers, and . _ : -`);
      return;
    }
    setCodes(next.codes);
    setCodeDraft("");
    setCodeError(next.overflow ? "Only the first 8 codes are kept." : "");
    const key = JSON.stringify({
      applicationId,
      environment,
      view,
      minutes,
      text: text.trim(),
      services: [...knownServices].sort(),
      codes: next.codes.map((code) => code.toLowerCase()),
      groups: selectedGroups ? [...selectedGroups].sort() : null,
    });
    setBusy(true);
    setError("");
    try {
      const found = await searchLogs(token, {
        app: applicationId,
        env: environment,
        view,
        minutes,
        q: text.trim(),
        groups: activeGroups,
        services: knownServices,
        codes: next.codes,
      });
      setResult(found);
      setResultApp(applicationId);
      setSearchedAt(Date.now());
      setAppliedKey(key);
      setSearchId((current) => current + 1);
    } catch (reason) {
      setResult(null);
      setError(reason instanceof Error ? reason.message : "The log search failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card overflow-hidden">
      <div className="border-b border-line bg-subtle/60 px-5 py-4 sm:px-6">
        <h2 className="text-base font-semibold text-ink">Investigate logs</h2>
        <p className="mt-0.5 text-xs text-muted">
          Search {entry?.provider === "datadog" ? "Datadog" : "CloudWatch"} by phrase, service, or error code, or paste a CloudWatch query. The same failure is grouped. Credentials stay in backend/.env.
        </p>
        <ScreenHelp onOpen={onOpenGuide} className="mt-2" />
      </div>

      <form
        className="space-y-4 px-5 py-5 sm:px-6"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_9rem]">
          <div>
            <label htmlFor="log-app" className="field-label">Application</label>
            <div className="relative">
              <select
                id="log-app"
                className="input appearance-none pe-9"
                value={applicationId}
                onChange={(event) => {
                  setApplicationId(event.target.value);
                  setSelectedServices([]);
                  setSelectedGroups(null);
                  setError("");
                }}
              >
                <option value="">Choose an application</option>
                {applications.map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </select>
              <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
            </div>
          </div>
          <div>
            <p className="field-label mb-1.5">Environment</p>
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Environment">
              {(entry?.environments ?? []).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={environment === item.id}
                  title={item.ready ? undefined : "This environment has no query set in logs.yaml yet."}
                  onClick={() => {
                    setEnvironment(item.id);
                    setSelectedGroups(null);
                  }}
                  className={cx(
                    "rounded-lg border px-3 py-2 text-sm font-medium transition",
                    environment === item.id ? "border-brand-600 bg-brand-600 text-[var(--color-on-brand)] ring-2 ring-brand-500/40" : "border-line bg-surface text-ink hover:bg-subtle",
                    !item.ready && environment !== item.id && "opacity-55"
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="log-window" className="field-label">Look back</label>
            <div className="relative">
              <select id="log-window" className="input appearance-none pe-9" value={minutes} onChange={(event) => setMinutes(Number(event.target.value))}>
                {windows.map((item) => (
                  <option key={item.minutes} value={item.minutes}>{item.label}</option>
                ))}
              </select>
              <span className="pointer-events-none absolute inset-y-0 end-3 mt-1.5 flex items-center text-faint"><ChevronIcon size={15} /></span>
            </div>
          </div>
        </div>

        {services.length > 0 ? (
          <ServicePicker
            services={services}
            selected={knownServices}
            onChange={setSelectedServices}
            provider={entry?.provider === "datadog" ? "Datadog" : "CloudWatch"}
          />
        ) : null}

        <div>
          <p className="field-label mb-1.5">Show</p>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="What to show">
            {views.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={view === item.id}
                title={item.summary}
                onClick={() => setView(item.id)}
                className={cx("chip cursor-pointer px-3 py-1", view === item.id && "chip-on")}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="field-hint">{views.find((item) => item.id === view)?.summary}</p>
        </div>

        <div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <label htmlFor="log-text" className="field-label">Find in logs</label>
            {entry?.provider === "cloudwatch" && activeGroups[0] ? (
              <button
                type="button"
                className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300"
                onClick={() => setText(`SOURCE "${activeGroups[0]}" START=-5m END=0s |\nfields @timestamp, @message, kubernetes.pod_name\n| filter @message like /error/\n| sort @timestamp desc\n| limit 100`)}
              >
                Insert a 5 min query
              </button>
            ) : null}
          </div>
          <textarea
            id="log-text"
            className="input mt-1.5 min-h-24 resize-y font-mono text-[13px] leading-relaxed"
            value={text}
            maxLength={8000}
            spellCheck={false}
            onChange={(event) => setText(event.target.value)}
            placeholder={'A phrase, a request id, or a CloudWatch query:\nSOURCE "/aws/containerinsights/…/application" START=-5m END=0s |\nfields @timestamp, @message, kubernetes.pod_name\n| filter @message like /eicar-test/\n| sort @timestamp desc\n| limit 100'}
          />
          {query ? (
            <p className="field-hint">
              This runs as a CloudWatch Logs Insights query{query.group ? ` on ${query.group}` : ""}{query.window ? ` from ${query.window}` : ""}. Show, services, codes, and look back are not added on top.
            </p>
          ) : (
            <p className="field-hint">A phrase has to appear in the line. With Show set to Errors, the line also has to look like an error. Choose All to search every line. The search button runs it.</p>
          )}
        </div>

        <div>
          <label htmlFor="log-code" className="field-label">Error codes <span className="font-normal text-faint">(any of these)</span></label>
            <div className={cx("input flex min-h-10 flex-wrap items-center gap-1.5 py-1.5 focus-within:border-brand-500 focus-within:ring-3 focus-within:ring-brand-500/15", codeError && "input-invalid")}>
              {codes.map((code) => (
                <span key={code} className="inline-flex items-center gap-1 rounded-md bg-subtle px-1.5 py-0.5 font-mono text-xs text-ink">
                  {code}
                  <button type="button" className="text-faint hover:text-ink" aria-label={`Remove ${code}`} onClick={() => setCodes(codes.filter((item) => item !== code))}>
                    <XIcon size={12} />
                  </button>
                </span>
              ))}
              <input
                id="log-code"
                className="min-w-[8rem] flex-1 bg-transparent font-mono text-sm text-ink outline-none placeholder:font-sans placeholder:text-faint"
                value={codeDraft}
                onChange={(event) => {
                  setCodeDraft(event.target.value);
                  if (codeError) setCodeError("");
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && codeDraft.trim()) {
                    event.preventDefault();
                    addCodes(codeDraft);
                  } else if (event.key === ",") {
                    event.preventDefault();
                    addCodes(codeDraft);
                  } else if (event.key === "Backspace" && codeDraft === "" && codes.length > 0) {
                    setCodes(codes.slice(0, -1));
                  }
                }}
                onBlur={() => {
                  if (codeDraft.trim()) addCodes(codeDraft);
                }}
                placeholder={codes.length === 0 ? "504, ECONNRESET, NullPointerException" : "Add another"}
                autoComplete="off"
              />
            </div>
            <p className={cx("field-hint", codeError && "text-red-600 dark:text-red-300")}>{codeError || "Press Enter to add a code. A line is kept when it contains any of them. A pasted query ignores these."}</p>
        </div>

        {groups.length > 0 ? (
          <div>
            <p className="field-label mb-1.5">Log groups</p>
            <div className="flex flex-wrap gap-1.5">
              {groups.map((group) => {
                const on = activeGroups.includes(group);
                return (
                  <button
                    key={group}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSelectedGroups(on ? activeGroups.filter((item) => item !== group) : [...activeGroups, group])}
                    className={cx("chip cursor-pointer font-mono", on ? "chip-on" : "opacity-60")}
                  >
                    {group}
                  </button>
                );
              })}
            </div>
            {env?.prefix ? <p className="field-hint">Groups under {env.prefix} are included when you search.</p> : null}
          </div>
        ) : entry?.provider === "datadog" && env?.query ? (
          <p className="text-xs text-muted">Searches Datadog logs matching <span className="font-mono">{env.query}</span>.</p>
        ) : env?.prefix ? (
          <p className="text-xs text-muted">Groups under <span className="font-mono">{env.prefix}</span> are listed from CloudWatch when you search.</p>
        ) : null}

        {entry?.credentialHint ? <p className="text-xs text-muted">{entry.credentialHint}</p> : null}
        {blocked ? (
          <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200 ring-inset dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900">
            <InfoIcon size={15} className="mt-0.5 shrink-0" />
            {blocked} {entry?.provider === "none" && applicationId ? <span>Add <span className="font-mono text-xs">applications/{applicationId}/logs.yaml</span>, then restart the listener.</span> : null}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="flex items-start gap-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700 ring-1 ring-red-200 ring-inset dark:bg-red-950/50 dark:text-red-300 dark:ring-red-900">
            <InfoIcon size={15} className="mt-0.5 shrink-0" />
            {error}
          </p>
        ) : null}
        {stale ? (
          <p className="flex items-start gap-2 rounded-lg bg-brand-50 px-3 py-2 text-sm text-brand-900 ring-1 ring-brand-200 ring-inset dark:bg-brand-950/40 dark:text-brand-100 dark:ring-brand-900">
            <InfoIcon size={15} className="mt-0.5 shrink-0" />
            The lines below are from the previous search. Search again to use the services, codes, and window you just changed.
          </p>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted">
            {entry?.provider === "cloudwatch" ? "CloudWatch" : entry?.provider === "datadog" ? "Datadog" : "No provider"}
            {entry?.region ? ` · ${entry.region}` : ""}
            {knownServices.length > 0 ? ` · ${knownServices.length} ${knownServices.length === 1 ? "service" : "services"}` : services.length > 0 ? " · all services" : ""}
            {codes.length > 0 ? ` · ${codes.length} ${codes.length === 1 ? "code" : "codes"}` : ""}
          </p>
          <button type="submit" className="btn btn-primary" disabled={busy || Boolean(blocked)}>
            {busy ? <Spinner size={15} /> : <SearchIcon size={14} />}
            {busy ? "Searching…" : "Search logs"}
          </button>
        </div>
      </form>

      {result ? <LogResults key={searchId} applicationId={resultApp} result={result} trackerLabel={catalog.tracker.label} onBug={(bug, publish, branches) => onBug({ ...bug, application: resultApp }, publish, branches)} now={searchedAt || Date.now()} onPickService={(id) => setSelectedServices([id])} /> : null}
    </section>
  );
}

function ServicePicker({
  services,
  selected,
  onChange,
  provider,
}: {
  services: Array<{ id: string; label: string }>;
  selected: string[];
  onChange: (ids: string[]) => void;
  provider: string;
}) {
  const all = selected.length === 0;
  return (
    <div>
      <p className="field-label mb-1.5">Services</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Services">
        <button
          type="button"
          aria-pressed={all}
          onClick={() => onChange([])}
          className={cx("chip cursor-pointer px-2.5 py-1", all && "chip-on")}
        >
          All services
        </button>
        {services.map((item) => {
          const on = selected.includes(item.id);
          return (
            <button
              key={item.id}
              type="button"
              aria-pressed={on}
              onClick={() => {
                if (all) onChange([item.id]);
                else if (on) onChange(selected.filter((id) => id !== item.id));
                else onChange([...selected, item.id]);
              }}
              className={cx("chip cursor-pointer px-2.5 py-1", on && "chip-on")}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      <p className="field-hint">
        {all ? `Every service ${provider} returns.` : "A line is kept when it belongs to any selected service."}
      </p>
    </div>
  );
}
