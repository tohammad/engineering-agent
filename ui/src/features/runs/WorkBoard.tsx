import { useState } from "react";

import { WorkSnapshot } from "../../api";
import { cx } from "../../shared/lib";
import { Health, TaskRow, duration, etaText, healthBar, healthDot, healthTone, healthWord, kindLabel } from "../../shared/work";
import { Spinner } from "../../shared/ui/Icons";
import { flavorTone } from "../../shared/runType";

const order: Record<TaskRow["status"], number> = { failed: 0, waiting: 1, running: 2, queued: 3, done: 4 };

/** The board sorts what needs you first, then what is going, then what waits, then what finished. */
export function sortRows(rows: TaskRow[]) {
  return [...rows].sort((a, b) => order[a.status] - order[b.status] || (a.scheduledFor ? 1 : 0) - (b.scheduledFor ? 1 : 0) || (a.scheduledFor ?? "").localeCompare(b.scheduledFor ?? "") || (b.finishedAt ?? "").localeCompare(a.finishedAt ?? "") || (a.queuePosition ?? 0) - (b.queuePosition ?? 0));
}

function Bar({ percent, health, estimated }: { percent: number | undefined; health: Health; estimated: boolean }) {
  if (percent === undefined) return <div className="h-1.5 w-full overflow-hidden rounded-full bg-line"><div className={cx("h-full w-1/3 animate-pulse-soft rounded-full opacity-60", healthBar[health])} /></div>;
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} aria-label="Progress">
        <div className={cx("h-full rounded-full transition-[width] duration-700", healthBar[health])} style={{ width: `${Math.max(percent, 3)}%` }} />
      </div>
      <span className="w-12 shrink-0 text-right text-[11px] tabular-nums text-muted">{estimated ? "~" : ""}{percent}%</span>
    </div>
  );
}

function Card({ row, onOpen, onCancel }: { row: TaskRow; onOpen: (row: TaskRow) => void; onCancel: (row: TaskRow) => void }) {
  const eta = etaText(row);
  return (
    <li className="rounded-xl border border-line bg-surface p-3" title={row.why}>
      <div className="flex items-start gap-3">
        <span className={cx("mt-1.5 size-2.5 shrink-0 rounded-full", healthDot[row.health], row.status === "running" && "animate-pulse-soft")} aria-hidden />
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className={cx("rounded-md px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ring-1", row.flavor ? flavorTone[row.flavor] : "bg-subtle text-muted ring-line")}>{row.typeLabel ?? kindLabel[row.kind]}</span>
            <span className="min-w-0 truncate text-sm font-medium" title={row.title}>{row.kind === "run" ? `${row.label}${row.title !== row.label ? `: ${row.title}` : ""}` : row.title}</span>
            <span className={cx("rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset", healthTone[row.health])}>{row.scheduledFor ? "Scheduled" : row.status === "queued" ? `Queued #${row.queuePosition ?? 1}` : row.status === "done" ? "Done" : healthWord[row.health]}</span>
          </div>
          <p className="truncate text-xs text-muted" title={row.stage}>{row.stage}</p>
          {row.status === "running" || row.status === "waiting" ? <Bar percent={row.percent} health={row.health} estimated={row.estimated} /> : null}
          <p className="flex flex-wrap gap-x-3 text-[11px] text-faint">
            {eta ? <span className="text-ink">{eta}</span> : null}
            {row.elapsedSeconds !== undefined && row.status === "running" ? <span>running {duration(row.elapsedSeconds)}</span> : null}
            {row.estimated && row.percent !== undefined && row.status === "running" ? <span>estimate from similar work</span> : null}
            {row.health !== "green" && row.status === "running" ? <span className={row.health === "red" ? "text-red-700 dark:text-red-300" : "text-amber-800 dark:text-amber-300"}>{row.why}</span> : null}
          </p>
        </div>
        <div className="flex shrink-0 gap-1.5">
          {row.status === "queued" && !row.scheduledFor ? <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => onCancel(row)}>Remove</button> : null}
          <button type="button" className="btn btn-ghost px-2 py-1 text-xs" onClick={() => onOpen(row)}>Open</button>
        </div>
      </div>
    </li>
  );
}

/**
 * Everything the agent is doing for you in one live list: stories, bugs, PR reviews, refines, story plans and ad hoc changes. Each has a colour
 * (green on track or done, amber needs you or slow, red failed or probably stuck, grey waiting its turn), a progress bar and an estimate of the time
 * left. At most `limit` run at once; the rest wait here in order and start by themselves.
 */
export function WorkBoard({ rows, work, now, onOpen, onCancel }: { rows: TaskRow[]; work: WorkSnapshot | null; now: number; onOpen: (row: TaskRow) => void; onCancel: (row: TaskRow) => void }) {
  const [all, setAll] = useState(false);
  void now;
  const sorted = sortRows(rows);
  const live = sorted.filter((row) => row.status !== "done");
  const finished = sorted.filter((row) => row.status === "done");
  const shown = all ? sorted : [...live, ...finished.slice(0, 3)];
  const count = (status: TaskRow["status"]) => rows.filter((row) => row.status === status).length;
  const limit = work?.queue.limit;
  if (!rows.length) return <section aria-label="Live queue"><h2 className="section-title">Live queue</h2><p className="mt-1 text-sm text-muted">Nothing is running or waiting. Tasks you start, review or schedule show up here with their progress.</p></section>;
  return (
    <section className="space-y-2" aria-label="Live queue">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 className="section-title">Live queue</h2>
        <p className="text-xs text-muted">
          {count("running")} running{limit ? ` of ${limit} at a time` : ""} · {rows.filter((row) => row.status === "queued" && !row.scheduledFor).length} waiting for a slot{rows.some((row) => row.scheduledFor) ? ` · ${rows.filter((row) => row.scheduledFor).length} scheduled` : ""} · <span className={count("waiting") ? "font-medium text-amber-800 dark:text-amber-300" : ""}>{count("waiting")} need you</span>{count("failed") ? <> · <span className="font-medium text-red-700 dark:text-red-300">{count("failed")} failed</span></> : null}
        </p>
        {work && work.queue.running.length + work.queue.queued.length > 0 ? <Spinner size={12} /> : null}
      </div>
      <ul className="space-y-2">{shown.map((row) => <Card key={`${row.kind}:${row.id}`} row={row} onOpen={onOpen} onCancel={onCancel} />)}</ul>
      {finished.length > 3 || (!all && shown.length < sorted.length) ? <button type="button" className="text-xs font-medium text-faint hover:text-ink" onClick={() => setAll(!all)}>{all ? "Show less" : `Show ${sorted.length - shown.length} finished`}</button> : null}
    </section>
  );
}
