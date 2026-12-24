import { useEffect, useState } from "react";

import { PrReviewSummary, UsageReport, loadPrReviews, loadUsage } from "../../api";
import type { MessageKey } from "../../i18n/locales/en";
import { usePreferences, useT } from "../../shared/preferences";
import { RunView, cx, relativeTime, statusMeta } from "../../shared/lib";
import { dashboardFigures } from "./dashboard";

const compact = (value: number) => (value >= 1e6 ? `${(value / 1e6).toFixed(1)}M` : value >= 1e3 ? `${Math.round(value / 1e3)}K` : String(Math.round(value)));
const money = (value: number) => `$${value >= 100 ? Math.round(value) : value.toFixed(2)}`;

function Stat({ value, label, hint }: { value: string | number; label: string; hint?: string }) {
  return (
    <div className="card px-4 py-3.5">
      <dd className="text-2xl font-semibold tracking-tight tabular-nums">{value}</dd>
      <dt className="mt-0.5 text-xs text-muted">{label}</dt>
      {hint ? <p className="mt-1 text-[11px] text-faint">{hint}</p> : null}
    </div>
  );
}

function Row({ task, action, onOpen }: { task: RunView; action?: string; onOpen: () => void }) {
  const { t, tag } = usePreferences();
  return (
    <li>
      <button type="button" onClick={onOpen} className="group flex w-full min-w-0 items-center gap-3 rounded-xl px-3 py-2.5 text-start transition hover:bg-subtle">
        <span className={cx("size-2.5 shrink-0 rounded-full", statusMeta[task.status].dot)} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm"><span className="font-mono font-semibold">{task.run.storyKeys.join(", ")}</span>{task.run.summary ? <span className="text-muted"> · {task.run.summary}</span> : null}</span>
          <span className="block truncate text-xs text-muted">{t(`status.${task.status}` as MessageKey)}{task.current ? ` · ${task.current}` : ""} · {relativeTime(task.run.updatedAt, Date.now(), tag)}</span>
        </span>
        {task.status === "running" ? (
          <span className="hidden w-24 shrink-0 sm:block" aria-label={`${task.percent}% done`}>
            <span className="block h-1.5 overflow-hidden rounded-full bg-subtle ring-1 ring-line"><span className="block h-full rounded-full bg-brand-500" style={{ width: `${task.percent}%` }} /></span>
          </span>
        ) : null}
        {action ? <span className="shrink-0 rounded-full bg-brand-600 px-3 py-1 text-xs font-medium text-[var(--color-on-brand)] opacity-90 group-hover:opacity-100">{action}</span> : null}
      </button>
    </li>
  );
}

function Panel({ title, count, tone, children }: { title: string; count?: number; tone?: "attention"; children: React.ReactNode }) {
  return (
    <section className={cx("card overflow-hidden", tone === "attention" && "border-amber-300 ring-1 ring-amber-200 dark:border-amber-800 dark:ring-amber-900")} aria-label={title}>
      <h2 className="flex items-center gap-2 border-b border-line px-4 py-2.5 text-sm font-semibold">{title}{count !== undefined ? <span className="rounded-full bg-subtle px-2 py-px text-xs font-medium text-muted ring-1 ring-line">{count}</span> : null}</h2>
      <ul className="p-1.5">{children}</ul>
    </section>
  );
}

/** The home page below the start box: what needs a person, what is running, what got done today, and how much quota is left. */
export function Dashboard({ token, tasks, onOpenTask, onUsage }: { token: string; tasks: RunView[]; onOpenTask: (key: string) => void; onUsage: () => void }) {
  const t = useT();
  const [reviews, setReviews] = useState<PrReviewSummary[]>([]);
  const [usage, setUsage] = useState<UsageReport | null>(null);
  useEffect(() => {
    loadPrReviews(token).then((loaded) => setReviews(loaded.reviews), () => undefined);
    loadUsage(token).then(setUsage, () => undefined);
  }, [token]);
  const figures = dashboardFigures(tasks, reviews);
  const metered = usage?.accounts.some((item) => item.metered);
  const meters = (usage?.accounts ?? []).flatMap((account) => account.limits.filter((limit) => limit.window === "day").slice(0, 1).map((limit) => ({ account: account.accountId, ...limit })));

  if (tasks.length === 0 && reviews.length === 0) return null;
  return (
    <div className="mt-10 space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" aria-label={t("dash.today")}>
        <Stat value={figures.today.stories} label={t("dash.storiesToday")} />
        <Stat value={figures.today.pullRequests} label={t("dash.prsToday")} />
        <Stat value={figures.today.reviews} label={t("dash.reviewsToday")} />
        <Stat value={usage ? (metered ? compact(usage.total.day.tokens) : usage.total.day.runs) : "–"} label={metered ? t("dash.tokensToday") : t("dash.runsToday")} hint={usage && metered ? t("dash.estimated", { cost: money(usage.total.day.costUsd) }) : undefined} />
      </dl>

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title={t("dash.inProgress")} count={figures.running.length}>
          {figures.running.length ? figures.running.slice(0, 5).map((task) => <Row key={task.run.storyKey} task={task} onOpen={() => onOpenTask(task.run.storyKey)} />) : <li className="px-3 py-4 text-sm text-muted">{t("dash.nothingRunning")}</li>}
        </Panel>
        <Panel title={t("dash.recentlyFinished")} count={figures.finished.length}>
          {figures.finished.length ? figures.finished.slice(0, 5).map((task) => <Row key={task.run.storyKey} task={task} onOpen={() => onOpenTask(task.run.storyKey)} />) : <li className="px-3 py-4 text-sm text-muted">{t("dash.finishedEmpty")}</li>}
        </Panel>
      </div>

      {meters.length ? (
        <section className="card px-4 py-3.5" aria-label={t("dash.quotaToday")}>
          <div className="flex items-baseline justify-between">
            <h2 className="text-sm font-semibold">{t("dash.quotaToday")}</h2>
            <button type="button" className="text-xs font-medium text-brand-700 hover:underline dark:text-brand-300" onClick={onUsage}>{t("dash.seeUsage")}</button>
          </div>
          <div className="mt-2.5 grid gap-3 sm:grid-cols-2">
            {meters.map((meter) => (
              <div key={`${meter.account}-${meter.metric}`}>
                <div className="flex justify-between text-xs text-muted"><span>{meter.account}, {meter.metric === "tokens" ? "tokens" : meter.metric === "costUsd" ? "cost" : "runs"}</span><span>{Math.floor(meter.percent)}%</span></div>
                <div className="mt-1 h-2 overflow-hidden rounded-full bg-subtle ring-1 ring-line" role="progressbar" aria-label={`${meter.account} quota today`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.floor(meter.percent))}>
                  <div className={cx("h-full rounded-full", meter.level === "ok" ? "bg-emerald-500" : meter.level === "warn" ? "bg-amber-500" : meter.level === "critical" ? "bg-orange-600" : "bg-red-600")} style={{ width: `${Math.min(100, meter.percent)}%` }} />
                </div>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

/** What waits for a person, shown at the top of the home page so it is never below the fold. */
export function NeedsYou({ tasks, onOpenTask }: { tasks: RunView[]; onOpenTask: (key: string) => void }) {
  const t = useT();
  const { needYou } = dashboardFigures(tasks, []);
  if (needYou.length === 0) return null;
  return (
    <div className="mb-6">
      <Panel title={t("dash.needsYou")} count={needYou.length} tone="attention">
        {needYou.slice(0, 4).map((task) => <Row key={task.run.storyKey} task={task} action={task.status === "awaiting" ? t("dash.approve") : t("dash.seeWhy")} onOpen={() => onOpenTask(task.run.storyKey)} />)}
      </Panel>
    </div>
  );
}
