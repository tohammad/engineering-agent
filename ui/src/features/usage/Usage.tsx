import { BillingBadge, BillingNote } from "../../shared/ui/Billing";
import { StageModels } from "./StageModels";
import { useCallback, useEffect, useState } from "react";

import { UsageAccount, UsageAlert, UsageBreakdown, UsageLevel, UsageReport, UsageSummary, loadUsage, loadUsageStatus } from "../../api";
import type { MessageKey } from "../../i18n/locales/en";
import { useT } from "../../shared/preferences";
import { cx } from "../../shared/lib";
import { ActivityIcon, AlertIcon, XIcon } from "../../shared/ui/Icons";

const tone: Record<UsageLevel, { bar: string; chip: string; word: MessageKey }> = {
  ok: { bar: "bg-emerald-500", chip: "bg-emerald-50 text-emerald-800 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900", word: "usage.level.ok" },
  warn: { bar: "bg-amber-500", chip: "bg-amber-50 text-amber-900 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-200 dark:ring-amber-900", word: "usage.level.warn" },
  critical: { bar: "bg-orange-600", chip: "bg-orange-50 text-orange-900 ring-orange-300 dark:bg-orange-950/40 dark:text-orange-200 dark:ring-orange-900", word: "usage.level.critical" },
  exhausted: { bar: "bg-red-600", chip: "bg-red-50 text-red-900 ring-red-200 dark:bg-red-950/40 dark:text-red-200 dark:ring-red-900", word: "usage.level.exhausted" },
};

const compact = (value: number) => (value >= 1e6 ? `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M` : value >= 1e4 ? `${Math.round(value / 1e3)}K` : value >= 1e3 ? `${(value / 1e3).toFixed(1)}K` : String(Math.round(value)));
const money = (value: number) => `$${value >= 100 ? Math.round(value) : value.toFixed(2)}`;
const metricText = (metric: "tokens" | "costUsd" | "runs", value: number) => (metric === "tokens" ? `${compact(value)} tokens` : metric === "costUsd" ? money(value) : `${Math.round(value)} run${Math.round(value) === 1 ? "" : "s"}`);
const metricName = { tokens: "Tokens", costUsd: "Cost", runs: "Runs" } as const;

/** Polls the worst level so a warning shows wherever the person is, a minute after it becomes true at the latest. */
export function useUsageStatus(token: string, enabled: boolean) {
  const [status, setStatus] = useState<UsageSummary | null>(null);
  const refresh = useCallback(() => {
    if (!enabled) return;
    loadUsageStatus(token).then(setStatus, () => undefined);
  }, [token, enabled]);
  useEffect(() => {
    refresh();
    if (!enabled) return;
    const timer = window.setInterval(refresh, 60_000);
    return () => window.clearInterval(timer);
  }, [refresh, enabled]);
  return { status, refresh };
}

/** A slim banner for the worst quota warning. Dismissing it hides that exact warning for this tab, not the next one. */
export function UsageBanner({ status, onOpen }: { status: UsageSummary | null; onOpen: () => void }) {
  const t = useT();
  const [hidden, setHidden] = useState<string>(() => {
    try {
      return sessionStorage.getItem("usage-banner") ?? "";
    } catch {
      return "";
    }
  });
  const top = status?.alerts[0];
  if (!status || !top) return null;
  const mark = `${top.level}:${top.title}`;
  if (hidden === mark) return null;
  const more = status.alerts.length - 1;
  const red = top.level === "exhausted" || top.level === "critical";
  return (
    <div role="alert" className={cx("flex items-start gap-2.5 border-b px-4 py-2 text-[13px]", red ? "border-red-200 bg-red-50 text-red-900 dark:border-red-900 dark:bg-red-950/50 dark:text-red-200" : "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200")}>
      <AlertIcon size={15} className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-semibold">{t("usage.banner")}: {top.title}.</span> {top.detail}{more > 0 ? ` +${more}` : ""}{" "}
        <button type="button" className="font-medium underline" onClick={onOpen}>{t("usage.seeUsage")}</button>
      </p>
      <button type="button" className="shrink-0 rounded p-0.5 hover:bg-black/5 dark:hover:bg-white/10" aria-label={t("common.dismiss")} onClick={() => { try { sessionStorage.setItem("usage-banner", mark); } catch { /* hidden for this page only */ } setHidden(mark); }}>
        <XIcon size={13} />
      </button>
    </div>
  );
}

/** What is known about the account a person is about to start a run on, in the place they start it. */
export function UsageNotice({ status, accountId, onOpen }: { status: UsageSummary | null; accountId: string; onOpen: () => void }) {
  const t = useT();
  const account = status?.accounts.find((item) => item.id === accountId);
  if (!account || account.alerts.length === 0) return null;
  const bad = account.level === "exhausted" || account.level === "critical";
  const top = account.alerts[0];
  return (
    <div role="note" className={cx("flex items-center gap-2.5 rounded-xl px-3.5 py-2 text-[13px] ring-1 ring-inset", tone[account.level].chip)} title={account.alerts.map((alert) => alert.detail).join("\n")}>
      <AlertIcon size={15} className="shrink-0" />
      <p className="min-w-0 flex-1">
        <span className="font-medium">{account.id}: {t(tone[account.level].word)}.</span> {top.title.replace(`${account.id}: `, "")}{account.alerts.length > 1 ? `, and ${account.alerts.length - 1} more` : ""}.
        {status?.enforce === "block" && account.level === "exhausted" ? "" : ""}
      </p>
      <button type="button" className="shrink-0 font-medium underline" onClick={onOpen}>{t("usage.seeUsage")}</button>
    </div>
  );
}

/** Asked when the server will not start a run on an account whose limit is used up, unless the person says to go on. */
export function UsageDialog({ alerts, message, onCancel, onGoOn }: { alerts: UsageAlert[]; message: string; onCancel: () => void; onGoOn: () => void }) {
  const t = useT();
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onCancel();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div role="alertdialog" aria-modal="true" aria-labelledby="usage-stop-title" className="w-full max-w-md space-y-3 rounded-2xl bg-surface p-5 shadow-2xl">
        <h2 id="usage-stop-title" className="text-base font-semibold text-ink">{t("usage.stopTitle")}</h2>
        <p className="text-sm text-muted">{message}</p>
        <ul className="list-disc space-y-1 ps-5 text-[13px] text-ink">{alerts.filter((alert) => alert.level === "exhausted").map((alert) => <li key={alert.title}>{alert.title}</li>)}</ul>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className="btn btn-primary" onClick={onCancel} autoFocus>{t("usage.goBack")}</button>
          <button type="button" className="btn btn-ghost" onClick={onGoOn}>{t("usage.startAnyway")}</button>
        </div>
      </div>
    </div>
  );
}

function Meter({ label, used, limit, level, valueText }: { label: string; used: number; limit: number; level: UsageLevel; valueText: string }) {
  const t = useT();
  const percent = limit > 0 ? Math.min(100, (used / limit) * 100) : 0;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2 text-[13px]">
        <span className="text-ink">{label}</span>
        <span className="text-muted">{valueText} <span className={cx("ms-1 rounded-full px-1.5 py-px text-[11px] ring-1 ring-inset", tone[level].chip)}>{Math.floor((used / limit) * 100)}% · {t(tone[level].word)}</span></span>
      </div>
      <div className="mt-1 h-2 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(percent)}>
        <div className={cx("h-full rounded-full", tone[level].bar)} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

const clock = (iso: string, timeZone: string) => new Intl.DateTimeFormat(undefined, { timeZone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

function AccountCard({ account, zone }: { account: UsageAccount; zone: string }) {
  const t = useT();
  const days = (iso: string) => new Intl.DateTimeFormat(undefined, { timeZone: zone, day: "numeric", month: "short" }).format(new Date(iso));
  return (
    <section className="space-y-3 rounded-xl border border-line px-4 py-4" aria-labelledby={`usage-${account.accountId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <h3 id={`usage-${account.accountId}`} className="text-sm font-semibold text-ink">{account.accountId}</h3>
        <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">{account.engine}</span>
        <BillingBadge billing={account.billing} />
        {account.plan ? <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">{account.plan}</span> : null}
        {account.subscription ? <span className="rounded-full bg-subtle px-2 py-0.5 text-[11px] text-muted">subscription: {account.subscription}</span> : null}
        <span className={cx("ms-auto rounded-full px-2 py-0.5 text-[11px] ring-1 ring-inset", tone[account.level].chip)}>{account.alerts.length ? t(tone[account.level].word) : t("usage.noWarningsShort")}</span>
      </div>

      <BillingNote billing={account.billing} />
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-[13px] sm:grid-cols-4">
        {[[t("usage.today"), account.day.tally], [t("usage.thisMonth"), account.month.tally]].map(([label, tally]) => {
          const figures = tally as UsageAccount["day"]["tally"];
          return (
            <div key={String(label)} className="col-span-2">
              <dt className="text-xs text-muted">{String(label)}{label === t("usage.thisMonth") ? ` (from ${days(account.month.start)})` : ""}</dt>
              <dd className="text-ink">{account.metered ? `${compact(figures.tokens)} tokens · ${money(figures.costUsd)} · ` : ""}{figures.runs} run{figures.runs === 1 ? "" : "s"}{account.metered && figures.cacheReadTokens ? <span className="text-muted"> · {compact(figures.cacheReadTokens)} cached reads</span> : null}</dd>
            </div>
          );
        })}
      </dl>

      {account.limits.length ? (
        <div className="space-y-2.5">
          {account.limits.map((limit) => <Meter key={`${limit.window}-${limit.metric}`} label={`${limit.window === "day" ? t("usage.today") : t("usage.thisMonth")}, ${metricName[limit.metric].toLowerCase()}`} used={limit.used} limit={limit.limit} level={limit.level} valueText={`${metricText(limit.metric, limit.used)} of ${metricText(limit.metric, limit.limit)}`} />)}
          {account.limits.filter((limit) => limit.level !== "ok").map((limit) => <p key={`m-${limit.window}-${limit.metric}`} className="text-xs text-muted">{limit.message}</p>)}
        </div>
      ) : (
        <p className="text-xs text-muted">{t("usage.noLimit")}</p>
      )}

      {account.planWindows.length ? (
        <div className="space-y-2.5 border-t border-line pt-3">
          <p className="text-xs font-medium text-ink">{t("usage.planWindows")}{account.planCheckedAt ? <span className="font-normal text-muted"> ({clock(account.planCheckedAt, zone)})</span> : null}</p>
          {account.planWindows.map((window) => window.utilization === undefined ? (
            <p key={window.type} className="text-[13px] text-muted">{window.label}: {window.status === "rejected" ? "full" : window.status === "allowed_warning" ? "close to its limit" : "allowed"}{window.resetsAt ? `, resets ${clock(window.resetsAt, zone)}` : ""}</p>
          ) : (
            <Meter key={window.type} label={window.label + (window.stale ? " (reading is old)" : "")} used={window.utilization} limit={100} level={window.level} valueText={window.resetsAt ? t("usage.resets", { when: clock(window.resetsAt, zone) }) : ""} />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function Table({ title, rows, metered }: { title: string; rows: UsageBreakdown[]; metered: boolean }) {
  if (rows.length === 0) return null;
  return (
    <div>
      <h4 className="mb-1 text-xs font-medium text-ink">{title}</h4>
      <table className="w-full text-[13px]">
        <thead className="text-start text-xs text-muted"><tr><th className="py-0.5 pe-2 font-normal">Name</th>{metered ? <th className="py-0.5 pe-2 text-end font-normal">Tokens</th> : null}<th className="py-0.5 pe-2 text-end font-normal">Cost</th><th className="py-0.5 text-end font-normal">Calls</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.key} className="border-t border-line"><td className="max-w-[14rem] truncate py-1 pe-2 text-ink" title={row.key}>{row.key}</td>{metered ? <td className="py-1 pe-2 text-end tabular-nums">{compact(row.tokens)}</td> : null}<td className="py-1 pe-2 text-end tabular-nums">{money(row.costUsd)}</td><td className="py-1 text-end tabular-nums">{row.runs}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

function Chart({ series, zone }: { series: UsageReport["series"]; zone: string }) {
  const max = Math.max(1, ...series.map((item) => item.tokens));
  const day = (iso: string) => new Intl.DateTimeFormat(undefined, { timeZone: zone, day: "numeric", month: "short" }).format(new Date(iso));
  return (
    <div>
      <h4 className="mb-1 text-xs font-medium text-ink">Tokens a day, last {series.length} days</h4>
      <div className="flex h-24 items-end gap-1" role="img" aria-label={`Tokens used each day for the last ${series.length} days. The highest was ${compact(max)}.`}>
        {series.map((item) => <div key={item.day} className="flex-1 rounded-t bg-blue-500/80" style={{ height: `${Math.max(2, (item.tokens / max) * 100)}%` }} title={`${day(item.day)}: ${compact(item.tokens)} tokens, ${money(item.costUsd)}, ${item.runs} run${item.runs === 1 ? "" : "s"}`} />)}
      </div>
      <div className="mt-0.5 flex justify-between text-[11px] text-muted"><span>{day(series[0].day)}</span><span>{day(series[series.length - 1].day)}</span></div>
    </div>
  );
}

/** What the agent has used, against the limits declared for each account, and what is coming. */
export function Usage({ token }: { token: string }) {
  const t = useT();
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState("");
  const load = useCallback((fresh = false) => { loadUsage(token, fresh).then((loaded) => { setReport(loaded); setError(""); }, (reason) => setError(reason instanceof Error ? reason.message : "Usage could not be loaded.")); }, [token]);
  useEffect(() => {
    load(true);
    const timer = window.setInterval(() => load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const metered = report?.accounts.some((item) => item.metered) ?? false;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-semibold text-ink"><ActivityIcon size={18} />{t("usage.title")}</h2>
          <p className="text-sm text-muted">{t("usage.subtitle", { warn: report?.thresholds.warnAt ?? 80, critical: report?.thresholds.criticalAt ?? 95 })}</p>
        </div>
        <button type="button" className="btn btn-ghost" onClick={() => load(true)}>{t("common.refresh")}</button>
      </div>
      {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-400">{error}</p> : null}
      {!report && !error ? <p className="text-sm text-muted">{t("common.loading")}</p> : null}
      {report ? (
        <>
          {report.alerts.length ? (
            <ul className="space-y-1.5" aria-label={t("usage.warnings")}>
              {report.alerts.map((alert) => <li key={alert.title} className={cx("rounded-lg px-3 py-2 text-[13px] ring-1 ring-inset", tone[alert.level].chip)}><span className="font-medium">{alert.title}.</span> {alert.detail}</li>)}
            </ul>
          ) : <p className="rounded-lg bg-subtle px-3 py-2 text-sm text-muted">{t("usage.noWarnings")}</p>}
          <div className="space-y-3">{report.accounts.map((account) => <AccountCard key={account.accountId} account={account} zone={report.timeZone} />)}</div>
          <section className="space-y-4 rounded-xl border border-line px-4 py-4" aria-label="Where it went">
            <p className="text-sm font-semibold text-ink">{t("usage.whereMonth")}</p>
            <div className="grid gap-5 sm:grid-cols-2">
              <Table title={t("usage.byPhase")} rows={report.breakdown.phase} metered={metered} />
              <Table title={t("usage.byModel")} rows={report.breakdown.model} metered={metered} />
              <Table title={t("usage.byStory")} rows={report.breakdown.story} metered={metered} />
              <Table title={t("usage.byApplication")} rows={report.breakdown.application} metered={metered} />
            </div>
            <Chart series={report.series} zone={report.timeZone} />
          </section>
          <StageModels token={token} />
          <section className="space-y-1 text-xs text-muted" aria-label={t("usage.howMeasured")}>
            <p className="font-medium text-ink">{t("usage.howMeasured")}</p>
            <ul className="list-disc space-y-1 ps-4">{report.notes.map((note) => <li key={note}>{note}</li>)}</ul>
            <p>{report.enforce === "block" ? "A run on an account that has used up a limit asks you to confirm first." : "Warnings never stop a run. Set usage.enforce to block in agent.yaml to be asked first."}</p>
          </section>
        </>
      ) : null}
    </div>
  );
}
